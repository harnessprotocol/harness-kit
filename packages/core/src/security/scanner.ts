import type { FsProvider } from "../fs-provider.js";
import type {
  SecurityReport,
  SecurityFinding,
  SecurityPermissionsSummary,
  SecurityScanStatus,
} from "@harness-kit/shared";
import { findingId } from "./rules.js";
import { runSecurityRules, isTestFile } from "./rules.js";
import { detectAbuse, detectInstallTokenUse, detectLockedArchive } from "./abuse-rules.js";
import { detectBinary } from "./binaries.js";
import { analyzeConfig } from "./config-rules.js";
import { detectHiddenText } from "./hidden-text.js";
import { withStandards } from "./standards.js";

// ── Plugin manifest types ───────────────────────────────────────

/**
 * The manifest fields the scanner uses, after type checks. plugin.json is untrusted input:
 * a field of the wrong type is dropped and recorded in `problems`, never trusted.
 */
interface PluginManifest {
  name: string;
  version: string;
  writable: string[];
  readonly: string[];
  /** `requires.permissions.network` is present. */
  network: boolean;
  /** `requires.permissions.network["allowed-hosts"]` is present. */
  allowedHosts: boolean;
  env: Array<{ name: string; sensitive: boolean }>;
  problems: string[];
}

// ── Scanner options ─────────────────────────────────────────────

export interface ScanOptions {
  /** Plugin directory to scan */
  pluginDir: string;
  /** Filesystem provider */
  fs: FsProvider;
  /** Include info-level findings in the report (default: true) */
  includeInfo?: boolean;
}

export interface ScanDirectoryOptions {
  /** Folder to scan */
  dir: string;
  fs: FsProvider;
  /** "plugin" requires `.claude-plugin/plugin.json`; "skill" has no manifest. */
  kind: "plugin" | "skill";
  /** Include info-level findings in the report (default: true) */
  includeInfo?: boolean;
  /**
   * When given, a static check not in this set reports `info` and keeps the severity it
   * assigned in `assigned_severity`. The index passes MEASURED_RULES for listed items.
   */
  measuredRules?: ReadonlySet<string>;
  /**
   * Largest file the text rules read. A larger one counts as not scanned and, unless it is binary,
   * gets a finding that says so: a warning for a script or instructions, else info.
   */
  maxTextBytes?: number;
  /** Most findings kept per severity; one more says that others were left out. */
  maxFindings?: number;
  /** Awaited before each file. Throwing ends the scan, so a caller can bound its time. */
  beforeFile?: () => Promise<void>;
}

const MANIFEST_PATH = ".claude-plugin/plugin.json";
const MAX_DEPTH = 15;
const SNIFF_BYTES = 8192;

// ── Scanner implementation ──────────────────────────────────────

export async function scanPlugin(options: ScanOptions): Promise<SecurityReport> {
  const { pluginDir, ...rest } = options;
  return scanDirectory({ ...rest, dir: pluginDir, kind: "plugin" });
}

/**
 * Scans every file under `dir`. Files the rules cannot read as text (binary, invalid
 * UTF-8, unreadable, symlinks) still count toward `total_files`, so a report never
 * claims more coverage than it had. Markdown, plugin.json and executable text (scripts,
 * hooks, shebang files) are always read as text, NULs removed.
 * A malformed manifest is a warning finding, never a throw; only a missing manifest
 * for kind "plugin" throws. Fetched content is only read, never executed.
 */
export async function scanDirectory(options: ScanDirectoryOptions): Promise<SecurityReport> {
  const { dir, fs, kind, includeInfo = true } = options;

  let manifest: PluginManifest;
  if (kind === "plugin") {
    const manifestPath = fs.joinPath(dir, MANIFEST_PATH);
    let raw: string;
    try {
      raw = await fs.readFile(manifestPath);
    } catch {
      throw new Error(`Plugin manifest not found: ${manifestPath}`);
    }
    manifest = parseManifest(raw);
  } else {
    manifest = { ...emptyManifest(), name: await skillName(dir, fs) };
  }

  const findings: SecurityFinding[] = [];
  const maxFindings = options.maxFindings ?? Infinity;
  const kept = new Map<string, number>();
  let omitted = 0;
  /** Adds one file's findings, repeats dropped first so they cannot use up the limit. */
  const keep = (list: SecurityFinding[], found: SecurityFinding[]) => {
    for (const f of maxFindings === Infinity ? found : dedupeFindings(found)) {
      const n = kept.get(f.severity) ?? 0;
      if (n >= maxFindings) omitted++;
      else {
        kept.set(f.severity, n + 1);
        list.push(f);
      }
    }
  };
  const { files, symlinks, unreadable } = await collectFiles(dir, fs);
  let scannedFiles = 0;
  const installTargets = new Set<string>();
  const runTargets = new Set<string>();
  const tooLarge = new Set<string>();
  const staticFindings: SecurityFinding[] = [];
  const add = (_filePath: string, found: SecurityFinding[]) => {
    keep(staticFindings, found);
  };

  for (const filePath of files) {
    // A symlink may point outside the folder; count it, never read through it.
    if (symlinks.has(filePath) || unreadable.has(filePath)) continue;
    await options.beforeFile?.();
    if (fs.readHead || fs.readBytes) {
      try {
        const path = fs.joinPath(dir, filePath);
        let bytes: Uint8Array;
        let size: number;
        if (fs.readHead) ({ head: bytes, size } = await fs.readHead(path));
        else {
          bytes = await fs.readBytes!(path);
          size = bytes.byteLength;
        }
        add(filePath, detectBinary(filePath, bytes, size));
        if (options.maxTextBytes !== undefined && size > options.maxTextBytes) {
          tooLarge.add(filePath);
          const unread = unreadFinding(filePath, bytes, options.maxTextBytes);
          if (unread) keep(findings, [unread]);
          continue;
        }
      } catch {
        // The text read below counts an unreadable file.
      }
    }
    const content = await readText(fs, fs.joinPath(dir, filePath), alwaysText(filePath));
    if (content === null) continue;
    scannedFiles++;

    // Hidden text and config run on every text file, the manifest included.
    add(filePath, detectHiddenText(filePath, content));
    const config = analyzeConfig(filePath, content);
    add(filePath, config.findings);
    for (const target of config.installTargets) installTargets.add(target);
    for (const target of config.runTargets) runTargets.add(target);
    add(filePath, detectAbuse(filePath, content));
    add(filePath, detectLockedArchive(filePath, content));

    // The manifest is analyzed for declared permissions below; running the content
    // rules over it would double-report the env vars it declares.
    if (kind === "plugin" && filePath === MANIFEST_PATH) continue;

    keep(findings, runSecurityRules({ pluginName: manifest.name, filePath, content }));
  }

  // Files an install script names, checked once all the config has been read.
  for (const target of installTargets) {
    if (!files.includes(target) || symlinks.has(target) || unreadable.has(target) || tooLarge.has(target)) continue;
    const content = await readText(fs, fs.joinPath(dir, target), true);
    if (content !== null) add(target, detectInstallTokenUse(target, content));
  }

  if (omitted > 0) {
    findings.push({ id: findingId(), severity: "info", category: "binary_content", message: `${omitted} more findings are not listed` });
  }

  // Code under test is shown as information, unless a command runs it by itself. A binary
  // is what it is wherever it sits.
  for (const f of staticFindings) {
    const path = f.file_path ?? "";
    const underTest = f.rule !== "binary-file" && isTestFile(path) && !runTargets.has(path);
    findings.push(underTest ? { ...f, severity: "info" } : f);
  }

  // Analyze manifest for permission requests. Use the plugin-relative manifest path so
  // findings never leak the absolute build/CI path (e.g. /home/runner/work/...) into the
  // published report — file-content findings are already relative to the plugin dir.
  if (kind === "plugin") {
    findings.push(...analyzeManifestPermissions(manifest, MANIFEST_PATH));
  }
  // Manifest analysis never throws: the content rules above always ran, so a malformed
  // manifest cannot turn a critical finding elsewhere into a not-scanned report.

  // Collapse repeats of the same issue in the same file. A single pattern (e.g. a glob)
  // matched on many lines of one file is one finding, not many — repeated identical
  // findings are noise that drowns out genuine signal and inflates severity counts.
  const gated = findings.map((f) => {
    const { measuredRules } = options;
    if (!measuredRules || !f.rule || measuredRules.has(f.rule) || f.severity === "info") return withStandards(f);
    return withStandards({ ...f, severity: "info" as const, assigned_severity: f.severity });
  });
  const dedupedFindings = dedupeFindings(gated);

  // Build permissions summary
  const permissions = buildPermissionsSummary(manifest, dedupedFindings);

  // Filter findings by severity if needed
  const filteredFindings = includeInfo
    ? dedupedFindings
    : dedupedFindings.filter((f) => f.severity !== "info");

  // Calculate severity counts
  const criticalCount = filteredFindings.filter((f) => f.severity === "critical").length;
  const warningCount = filteredFindings.filter((f) => f.severity === "warning").length;
  const infoCount = filteredFindings.filter((f) => f.severity === "info").length;

  // Determine scan status. Nothing readable means nothing was scanned.
  const scanStatus: SecurityScanStatus =
    scannedFiles === 0
      ? "not_scanned"
      : criticalCount > 0
        ? "failed"
        : warningCount > 0
          ? "warnings"
          : "passed";

  return {
    plugin_name: manifest.name,
    plugin_version: manifest.version,
    scan_date: new Date().toISOString(),
    scan_status: scanStatus,
    findings: filteredFindings,
    permissions,
    critical_count: criticalCount,
    warning_count: warningCount,
    info_count: infoCount,
    scanned_files: scannedFiles,
    total_files: files.length,
    permissions_known: kind === "plugin",
  };
}

// ── Helper functions ────────────────────────────────────────────

/** Skill name from SKILL.md frontmatter `name`, else the folder name. */
async function skillName(dir: string, fs: FsProvider): Promise<string> {
  const fallback = dir.split("/").filter(Boolean).pop() ?? "unknown";
  try {
    const text = await fs.readFile(fs.joinPath(dir, "SKILL.md"));
    const front = /^---\r?\n([\s\S]{0,4096}?)\r?\n---/.exec(text);
    const name = front && /^name:\s*(.+?)\s*$/m.exec(front[1]);
    const value = name?.[1].replace(/^["']|["']$/g, "");
    return value || fallback;
  } catch {
    return fallback;
  }
}

/**
 * Markdown and the plugin manifest are instructions to an agent or to the installer. They
 * are always read as text, so a NUL byte cannot make the scanner skip them.
 */
function isInstructionFile(relPath: string): boolean {
  return relPath === MANIFEST_PATH || relPath.toLowerCase().endsWith(".md");
}

/** Extensions of files a shell or script engine runs as text even with a NUL inside. */
const SCRIPT_EXTENSIONS = [".sh", ".bash", ".zsh", ".js", ".mjs", ".cjs", ".ts", ".py"];
/** True binaries: skipped as binary even inside hooks/ or scripts/. */
const BINARY_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip", ".gz", ".tgz", ".tar", ".woff", ".woff2", ".ttf", ".otf"];

/**
 * Executable text: a script by extension, or any file in a hooks/ or scripts/ folder that
 * is not a known binary type. bash runs a file whose NUL comes after the first newline and
 * JS engines accept NULs in places, so a NUL must not hide these from the rules.
 */
function isExecutableText(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  if (SCRIPT_EXTENSIONS.some((ext) => lower.endsWith(ext))) return true;
  const inScriptDir = lower.split("/").slice(0, -1).some((part) => part === "hooks" || part === "scripts");
  return inScriptDir && !BINARY_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** Files read as text whatever bytes they hold: instructions and executable text. */
function alwaysText(relPath: string): boolean {
  return isInstructionFile(relPath) || isExecutableText(relPath);
}

/**
 * File content when it is text, with NULs removed; else null. A file is text when
 * `forceText` is set, when it starts with a `#!` shebang (the kernel runs it as a script),
 * or when no NUL appears in its first 8 KiB. Removing NULs lets the rules see what a
 * shell, an engine or an agent would read.
 */
async function readText(fs: FsProvider, path: string, forceText: boolean): Promise<string | null> {
  try {
    const content = await fs.readFile(path);
    if (forceText || content.startsWith("#!")) return content.replaceAll("\u0000", "");
    // Judge text vs binary from the first window only (NUL = binary); a text file runs
    // the rules over all of its content. U+FFFD is valid text and cannot be told from
    // a decoder's replacement for bad bytes, so it does not mark a file binary.
    if (content.slice(0, SNIFF_BYTES).includes("\u0000")) return null;
    return content;
  } catch {
    return null;
  }
}

/** Why a file over the read limit was not scanned; undefined for a binary, which the rules never read. */
function unreadFinding(filePath: string, bytes: Uint8Array, limit: number): SecurityFinding | undefined {
  const runs = alwaysText(filePath) || (bytes[0] === 0x23 && bytes[1] === 0x21);
  if (!runs && (BINARY_EXTENSIONS.some((ext) => filePath.toLowerCase().endsWith(ext)) || bytes.subarray(0, SNIFF_BYTES).includes(0))) return undefined;
  return {
    id: findingId(),
    severity: runs ? "warning" : "info",
    category: "binary_content",
    message: `File not scanned: it is over ${Math.round(limit / 1024)} KiB`,
    file_path: filePath,
    recommendation: "Read this file yourself before you rely on the scan.",
  };
}

function emptyManifest(): PluginManifest {
  return { name: "unknown", version: "0.0.0", writable: [], readonly: [], network: false, allowedHosts: false, env: [], problems: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses plugin.json without trusting any field's type. Never throws. */
function parseManifest(raw: string): PluginManifest {
  const m = emptyManifest();
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    m.problems.push("not valid JSON");
    return m;
  }
  if (!isRecord(data)) {
    m.problems.push("not a JSON object");
    return m;
  }
  if (typeof data.name === "string") m.name = data.name;
  else if (data.name !== undefined) m.problems.push("name is not a string");
  if (typeof data.version === "string") m.version = data.version;
  else if (data.version !== undefined) m.problems.push("version is not a string");

  const strings = (value: unknown, field: string): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      m.problems.push(`${field} is not an array`);
      return [];
    }
    const out = value.filter((v): v is string => typeof v === "string");
    if (out.length !== value.length) m.problems.push(`${field} has entries that are not strings`);
    return out;
  };

  const requires = data.requires;
  if (requires === undefined) return m;
  if (!isRecord(requires)) {
    m.problems.push("requires is not an object");
    return m;
  }

  const permissions = requires.permissions;
  if (isRecord(permissions)) {
    const paths = permissions.paths;
    if (isRecord(paths)) {
      m.writable = strings(paths.writable, "requires.permissions.paths.writable");
      m.readonly = strings(paths.readonly, "requires.permissions.paths.readonly");
    } else if (paths !== undefined) {
      m.problems.push("requires.permissions.paths is not an object");
    }
    const network = permissions.network;
    if (network !== undefined) {
      m.network = true;
      if (isRecord(network)) {
        const hosts = network["allowed-hosts"];
        if (hosts !== undefined) {
          strings(hosts, 'requires.permissions.network["allowed-hosts"]');
          m.allowedHosts = Array.isArray(hosts);
        }
      } else {
        m.problems.push("requires.permissions.network is not an object");
      }
    }
    if (permissions.tools !== undefined) strings(permissions.tools, "requires.permissions.tools");
  } else if (permissions !== undefined) {
    m.problems.push("requires.permissions is not an object");
  }

  const env = requires.env;
  if (Array.isArray(env)) {
    for (const entry of env) {
      if (isRecord(entry) && typeof entry.name === "string") {
        m.env.push({ name: entry.name, sensitive: entry.sensitive === true });
      } else {
        m.problems.push("requires.env has an entry without a string name");
      }
    }
  } else if (env !== undefined) {
    m.problems.push("requires.env is not an array");
  }
  m.problems = Array.from(new Set(m.problems));
  return m;
}

/**
 * De-duplicates findings that describe the same issue in the same file. Two findings
 * are considered duplicates when their severity, category, message, and file path all
 * match — i.e. the same pattern matched on several lines of one file. The first
 * occurrence (with its line number and snippet) is kept; the rest are dropped.
 * Findings in different files, or with different messages, are always preserved.
 */
export function dedupeFindings(findings: SecurityFinding[]): SecurityFinding[] {
  const seen = new Set<string>();
  const deduped: SecurityFinding[] = [];

  for (const finding of findings) {
    const key = `${finding.severity}|${finding.assigned_severity ?? ""}|${finding.category}|${finding.message}|${finding.file_path ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(finding);
  }

  return deduped;
}

/** Every regular file under `dir`, relative to it. Symlinks are listed but never followed. */
async function collectFiles(
  dir: string,
  fs: FsProvider,
): Promise<{ files: string[]; symlinks: Set<string>; unreadable: Set<string> }> {
  const files: string[] = [];
  const symlinks = new Set<string>();
  // Subtrees we could not list or chose not to descend into. Each stands in for at
  // least one file we did not see, so the totals never claim full coverage.
  const unreadable = new Set<string>();

  async function walk(rel: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH) {
      files.push(rel);
      unreadable.add(rel);
      return;
    }
    let entries: string[];
    try {
      entries = await fs.readDir(rel === "" ? dir : fs.joinPath(dir, rel));
    } catch {
      files.push(rel === "" ? "." : rel);
      unreadable.add(rel === "" ? "." : rel);
      return;
    }

    for (const entry of entries) {
      if (rel === "" && entry === ".git") continue;
      const entryRel = rel === "" ? entry : fs.joinPath(rel, entry);
      const full = fs.joinPath(dir, entryRel);
      if (fs.isSymlink && (await fs.isSymlink(full))) {
        files.push(entryRel);
        symlinks.add(entryRel);
      } else if (await fs.isDirectory(full)) {
        await walk(entryRel, depth + 1);
      } else {
        files.push(entryRel);
      }
    }
  }

  await walk("", 0);
  return { files, symlinks, unreadable };
}

function analyzeManifestPermissions(
  manifest: PluginManifest,
  manifestPath: string,
): SecurityFinding[] {
  const findings: SecurityFinding[] = [];

  if (manifest.problems.length > 0) {
    findings.push({
      id: findingId(),
      severity: "warning",
      category: "permission_request",
      message: `Plugin manifest is malformed: ${manifest.problems.slice(0, 5).join("; ")}`,
      file_path: manifestPath,
      recommendation:
        "Fix plugin.json so every field has the documented type. Declared permissions that could not be read are not shown.",
    });
  }

  // Check for excessive permission requests
  for (const path of manifest.writable) {
    // Flag root or home directory write access as critical.
    // startsWith("~") covers "~", "~/", and named expansions like "~root".
    if (path === "/" || path.startsWith("~")) {
      findings.push({
        id: findingId(),
        severity: "critical",
        category: "permission_request",
        message: `Plugin requests write access to sensitive path: ${path}`,
        file_path: manifestPath,
        recommendation:
          "Limit write access to specific subdirectories needed by the plugin. Requesting write access to / or ~ is dangerous.",
      });
    } else if (path.includes("**")) {
      findings.push({
        id: findingId(),
        severity: "warning",
        category: "permission_request",
        message: `Plugin requests broad recursive write access: ${path}`,
        file_path: manifestPath,
        recommendation:
          "Consider limiting the scope of file system access to specific directories.",
      });
    }
  }

  // Check for network permissions with no host restrictions
  if (manifest.network && !manifest.allowedHosts) {
    findings.push({
      id: findingId(),
      severity: "info",
      category: "permission_request",
      message: "Plugin requests network access without host restrictions",
      file_path: manifestPath,
      recommendation:
        "Consider specifying allowed-hosts to limit network access to trusted domains.",
    });
  }

  // Check for sensitive environment variables
  for (const envVar of manifest.env) {
    if (envVar.sensitive) {
      findings.push({
        id: findingId(),
        severity: "info",
        category: "env_var_exfiltration",
        message: `Plugin declares access to sensitive environment variable: ${envVar.name}`,
        file_path: manifestPath,
        recommendation: `Ensure ${envVar.name} is only used for its intended purpose and never sent to untrusted external services.`,
      });
    }
  }

  return findings;
}

function buildPermissionsSummary(
  manifest: PluginManifest,
  findings: SecurityFinding[],
): SecurityPermissionsSummary {
  // Check for network access from manifest
  const hasNetworkPermission = manifest.network;

  // Check for network access from findings
  const hasNetworkFindings = findings.some((f) => f.category === "network_access");
  const hasExternalUrls = findings.some((f) => f.category === "external_url");

  const networkAccess = hasNetworkPermission || hasNetworkFindings || hasExternalUrls;

  // Check for file writes from manifest
  const hasFileWritePermission = manifest.writable.length > 0;

  const fileWrites = hasFileWritePermission;

  // Collect environment variable reads
  const envVarReads = Array.from(
    new Set([
      ...manifest.env.map((e) => e.name),
      ...findings
        .filter((f) => f.category === "env_var_exfiltration")
        .map((f) => {
          // Extract env var name from message like "Sensitive environment variable access detected: TOKEN"
          const match = f.message.match(/variable\s+(?:access\s+detected|declared):\s+(\S+)/i);
          return match ? match[1] : null;
        })
        .filter((name): name is string => name !== null),
    ]),
  );

  // Collect external URLs from findings
  const externalUrls = Array.from(
    new Set(
      findings
        .filter((f) => f.category === "external_url")
        .map((f) => {
          // Extract URL from message like "External URL detected: https://example.com"
          const match = f.message.match(/URL detected:\s+(\S+)/);
          return match ? match[1] : null;
        })
        .filter((url): url is string => url !== null),
    ),
  );

  // Collect filesystem patterns from manifest
  const filesystemPatterns = [
    ...manifest.writable,
    ...manifest.readonly,
  ];

  return {
    network_access: networkAccess,
    file_writes: fileWrites,
    env_var_reads: envVarReads,
    external_urls: externalUrls,
    filesystem_patterns: filesystemPatterns,
  };
}
