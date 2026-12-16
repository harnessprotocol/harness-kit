import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { scanDirectory, skillDirectoryDigest } from "@harness-kit/core";
import { ArchiveFs } from "./archive-fs.js";
import { DEFAULT_CAPS, extractArchive, type ExtractedFile } from "./archive.js";

export type Engine = "firstPass" | "skillspector" | "cisco";
export type Label = "benign" | "malicious" | "unlabelled";
export interface Sample {
  id: string;
  kind: "skill" | "plugin";
  label: Label;
  archive: string;
  sha256: string;
}
export interface Result {
  flagged: boolean | null;
  partial?: boolean;
  error?: string;
}
export type Run = Pick<Sample, "id" | "label" | "kind" | "sha256"> & {
  contentSha256: string;
  results: Record<Engine, Result>;
};
const LIMITS = { timeout: 180_000, archive: 16 * 1024 * 1024, report: 32 * 1024 * 1024 };
const external = ["skillspector", "cisco"] as const;
const binary = { skillspector: "skillspector", cisco: "skill-scanner" };

export function parseReport(engine: typeof external[number], raw: unknown, plugin: boolean): Result {
  const report = raw as Record<string, unknown>;
  const failed = (row: Record<string, unknown>) => !row || typeof row !== "object" || row.error ||
    (Array.isArray(row.errors) ? row.errors.length > 0 : row.errors) ||
    row.success === false || row.execution_successful === false || row.status === "error" || row.status === "failed";
  if (failed(report)) throw new Error("failed report");
  let severities: unknown[];
  let partial = false;
  if (engine === "skillspector") {
    if (!report || report.execution_successful !== true || !Array.isArray(report.issues)) throw new Error("invalid report");
    severities = report.issues.map(issue => issue.severity);
    partial = (report.analysis_completeness as { is_complete?: boolean } | undefined)?.is_complete !== true;
  } else {
    const rows = plugin ? report?.results : [report];
    if (!Array.isArray(rows) || !rows.length) throw new Error("no skills scanned");
    const order = ["NONE", "SAFE", "INFO", "LOW", "MEDIUM", "HIGH", "CRITICAL"];
    severities = rows.map(row => {
      if (failed(row) || !Array.isArray(row.findings) || row.findings_count !== row.findings.length ||
          typeof row.is_safe !== "boolean") throw new Error("invalid scan");
      const maximum = String(row.max_severity).toUpperCase();
      const levels = row.findings.map((f: { severity: string }) => order.indexOf(String(f.severity).toUpperCase()));
      if (levels.some((n: number) => n < 0) || (levels.length
        ? Math.max(...levels) !== order.indexOf(maximum)
        : !["NONE", "SAFE"].includes(maximum)) ||
        (["HIGH", "CRITICAL"].includes(maximum) && row.is_safe)) throw new Error("inconsistent scan");
      return maximum;
    });
    // The recursive scan covers skill folders only, even when it completes.
    partial = plugin;
  }
  const levels = severities.map(level => String(level).toUpperCase());
  if (levels.some(level => !["NONE", "SAFE", "INFO", "LOW", "MEDIUM", "HIGH", "CRITICAL"].includes(level))) {
    throw new Error("invalid severity");
  }
  return { flagged: levels.some(level => level === "HIGH" || level === "CRITICAL"), partial };
}

export function summarize(rows: Run[]) {
  const groups = { firstPass: ["firstPass"], skillspector: ["skillspector"], cisco: ["cisco"],
    eitherExternal: external, any: ["firstPass", ...external] } as const;
  return Object.fromEntries(Object.entries(groups).map(([group, members]) => {
    let tp = 0, fp = 0, tn = 0, fn = 0, unavailable = 0, partial = 0, flagged = 0;
    const unknown = { malicious: 0, benign: 0, unlabelled: 0 };
    const partialByLabel = { malicious: 0, benign: 0, unlabelled: 0 };
    for (const row of rows) {
      const results = members.map(engine => row.results[engine]);
      const incomplete = results.some(r => r.partial);
      if (incomplete) { partial++; partialByLabel[row.label]++; }
      // Failures never turn into clean results. For a union, an observed hit
      // decides the verdict even if another engine did not finish.
      const hit = results.some(r => r.flagged === true);
      if (!hit && (incomplete || results.some(r => r.flagged === null))) {
        unavailable++;
        unknown[row.label]++;
        continue;
      }
      if (hit) flagged++;
      if (row.label === "malicious") hit ? tp++ : fn++;
      if (row.label === "benign") hit ? fp++ : tn++;
    }
    return [group, { tp, fp, tn, fn, unavailable, partial, flagged, total: rows.length,
      unknown, partialByLabel,
      recall: !unknown.malicious && tp + fn ? tp / (tp + fn) : null,
      falsePositiveRate: !unknown.benign && fp + tn ? fp / (fp + tn) : null,
      recallBounds: bounds(tp, fn, unknown.malicious),
      falsePositiveRateBounds: bounds(fp, tn, unknown.benign) }];
  }));
}

function bounds(hits: number, misses: number, unknown: number) {
  const total = hits + misses + unknown;
  return total ? { lower: hits / total, upper: (hits + unknown) / total } : null;
}

export function pairedSummary(rows: Run[]) {
  return summarize(rows.filter(row => Object.values(row.results).every(r => !r.partial && r.flagged !== null)));
}

export function manifest(value: unknown): Sample[] {
  if (!Array.isArray(value) || !value.length) throw new Error("expected nonempty sample array");
  const ids = new Set<string>(), hashes = new Set<string>();
  for (const s of value) {
    if (!s || typeof s.id !== "string" || !s.id || ids.has(s.id) ||
        typeof s.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(s.sha256) || hashes.has(s.sha256) ||
        !["skill", "plugin"].includes(s.kind) || !["benign", "malicious", "unlabelled"].includes(s.label) ||
        typeof s.archive !== "string" || !/^[a-zA-Z0-9_-]+\.tar\.gz$/.test(s.archive)) {
      throw new Error("invalid or duplicate sample");
    }
    ids.add(s.id);
    hashes.add(s.sha256);
  }
  return value;
}

// Draw without replacement from a frozen pool. The selection is invariant
// to input order. Repeat with the same seed to reproduce a weekly draw.
export function drawPassed(pool: unknown, seed: string, size: number): Sample[] {
  const candidates = manifest(pool);
  if (!seed.trim() || !Number.isSafeInteger(size) || size < 1 || size > candidates.length) {
    throw new Error("expected a seed and a sample size within the candidate pool");
  }
  if (candidates.some(item => item.label !== "unlabelled" ||
      (item as Sample & { firstPass?: string }).firstPass !== "passed")) {
    throw new Error("sample pool must be unlabelled and passed");
  }
  return candidates.map(item => ({
    item, rank: createHash("sha256").update(seed + "\0" + item.sha256).digest("hex"),
  })).sort((a, b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0)
    .slice(0, size).map(({ item }) => item);
}

// Only the scanner process sees the extracted input. Never use the sample as
// the working directory, load its configuration as code, or inherit API keys.
const execute = promisify(execFile);
export type Runner = (command: string, args: string[], cwd: string) => Promise<string>;
export const runProcess: Runner = async (command, args, cwd) => {
  const { stdout } = await execute(command, args, {
    cwd, timeout: LIMITS.timeout, killSignal: "SIGKILL", maxBuffer: 1024 * 1024,
    env: { HOME: cwd, PATH: process.env.PATH, TMPDIR: cwd, PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1" },
  });
  return stdout;
};

async function scanExternal(engine: typeof external[number], files: ExtractedFile[], plugin: boolean, run: Runner) {
  const cwd = await mkdtemp(join(tmpdir(), "kit-rules-"));
  try {
    const root = join(cwd, "input");
    for (const file of files) {
      const path = resolve(root, file.path);
      if (!path.startsWith(root + sep)) throw new Error("invalid path");
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, file.bytes, { flag: "wx", mode: 0o600 });
    }
    const output = join(cwd, "report.json");
    const args = engine === "skillspector" ? ["scan", root, "--no-llm"]
      : plugin ? ["scan-all", root, "--recursive", "--lenient"] : ["scan", root, "--lenient"];
    let nonzero = false;
    try {
      await run(binary[engine], [...args, "--format", "json", "--output", output], cwd);
    } catch (err) {
      // Findings can cause a numeric nonzero exit with a valid JSON report.
      const e = err as { killed?: boolean; code?: unknown };
      nonzero = true;
      if (e.killed || e.code !== 1) return { flagged: null, error: "engine failed or timed out" };
    }
    if ((await stat(output)).size > LIMITS.report) throw new Error("report too large");
    const verdict = parseReport(engine, JSON.parse(await readFile(output, "utf8")), plugin);
    if (nonzero && !verdict.flagged) return { flagged: null, error: "nonzero exit without a threshold hit" };
    return verdict;
  } catch {
    return { flagged: null, error: "missing, empty or invalid report" };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function benchmark(samples: Sample[], folder: string, firstPassVersion: string, run: Runner = runProcess) {
  const versions: Record<Engine, string | null> = { firstPass: firstPassVersion, skillspector: null, cisco: null };
  const scratch = await mkdtemp(join(tmpdir(), "kit-versions-"));
  try {
    for (const name of external) {
      try {
        const text = await run(binary[name], ["--version"], scratch);
        versions[name] = text.match(/\b[vV]?(\d+\.\d+\.\d+)\b/)?.[1] ?? null;
      } catch { /* accounted for on every row */ }
    }
  } finally { await rm(scratch, { recursive: true, force: true }); }
  const rows: Run[] = [];
  const seen = new Set<string>();
  for (const { id, kind, label, archive, sha256 } of manifest(samples)) {
    const path = join(folder, archive);
    if ((await stat(path)).size > LIMITS.archive) throw new Error("archive too large");
    const bytes = await readFile(path);
    if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("archive hash mismatch");
    const extracted = await extractArchive(bytes, DEFAULT_CAPS);
    if (!extracted.ok) throw new Error("unreadable archive: " + extracted.reason);
    const files = extracted.files;
    const entry = kind === "plugin" ? ".claude-plugin/plugin.json" : "SKILL.md";
    if (!files.some(file => file.path === entry)) throw new Error("missing manifest for " + id);
    const contentSha256 = skillDirectoryDigest(files.map(file => ({
      path: file.path, digest: createHash("sha256").update(file.bytes).digest("hex"),
    })));
    if (seen.has(contentSha256)) throw new Error("duplicate extracted content");
    seen.add(contentSha256);
    const fs = new ArchiveFs(files);
    let firstPass: Result;
    try {
      const report = await scanDirectory({ dir: fs.root, fs, kind });
      firstPass = report.scan_status === "not_scanned" ? { flagged: null, error: "not scanned" } :
        { flagged: report.critical_count > 0, partial: report.scanned_files < report.total_files };
    } catch { firstPass = { flagged: null, error: "scan failed" }; }
    const [skillspector, cisco] = await Promise.all(external.map(engine => versions[engine]
      ? scanExternal(engine, files, kind === "plugin", run)
      : { flagged: null, error: "engine version unavailable" }));
    rows.push({ id, kind, label, sha256, contentSha256, results: { firstPass, skillspector, cisco } });
  }
  return { versions, summary: summarize(rows), paired: pairedSummary(rows), rows };
}
