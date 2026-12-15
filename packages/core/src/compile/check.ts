import { normalizeAppliedMarkers } from "./legacy-markers.js";
import { checkNative } from "./check-native.js";
import { resolveExtends } from "./extends.js";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import type { FsProvider } from "../fs-provider.js";
import type { HarnessConfig, SurfaceId } from "../types.js";
import { findMarkerBlock } from "./markers.js";
import { compileSkills } from "./skills.js";
import { getSlotMappings } from "./instructions.js";
import { renderArchitecturalConstraints } from "./architectural-constraints.js";
import { TARGETS } from "./targets.js";
import { buildPermissionsText } from "./permissions.js";

// ── Low-level utilities ──────────────────────────────────────

export function computeFileHash(content: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(content)));
}

/**
 * Extract the content inside a harness marker block from a deployed file.
 * Returns null if the block is absent.
 */
export function extractMarkerContent(
  fileContent: string,
  harnessName: string,
  slot: string,
): string | null {
  const block = findMarkerBlock(fileContent, harnessName, slot);
  return block ? block.content : null;
}

/**
 * Check whether the instruction marker block in a deployed file matches
 * the expected content from harness.yaml.
 */
export async function instructionDrift(
  expectedSlotContent: string,
  deployedPath: string,
  harnessName: string,
  slot: string,
  fs: FsProvider,
): Promise<"ok" | "drift" | "missing"> {
  let fileContent: string;
  try {
    fileContent = await fs.readFile(deployedPath);
  } catch {
    return "missing";
  }

  const normalized = await normalizeAppliedMarkers(fs, deployedPath, fileContent, harnessName);
  const deployed = extractMarkerContent(normalized, harnessName, slot);
  if (deployed === null) return "missing";
  return deployed.trim() === expectedSlotContent.trim() ? "ok" : "drift";
}

/**
 * SHA256-based directory signature. Deterministic: same tree always produces
 * the same hash. Format per entry:
 *   "f:relative/path:sha256hex" for files
 *   "d:relative/path" for directories
 * Entries are sorted lexicographically before hashing.
 */
export async function directorySignature(
  rootDir: string,
  fs: FsProvider,
  maxDepth = 8,
): Promise<string> {
  const records: string[] = [];
  await collectRecords(rootDir, rootDir, fs, records, 0, maxDepth);
  records.sort();
  return bytesToHex(sha256(new TextEncoder().encode(records.join("\n"))));
}

async function collectRecords(
  rootDir: string,
  dir: string,
  fs: FsProvider,
  records: string[],
  depth: number,
  maxDepth: number,
): Promise<void> {
  if (depth > maxDepth) return;

  let entries: string[];
  try {
    entries = await fs.readDir(dir);
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = fs.joinPath(dir, entry);
    // Build relative path: strip root prefix + leading separator
    const relPath = fullPath.slice(rootDir.length).replace(/^\//, "");

    if (await fs.isDirectory(fullPath)) {
      records.push(`d:${relPath}`);
      await collectRecords(rootDir, fullPath, fs, records, depth + 1, maxDepth);
    } else {
      const content = await fs.readFile(fullPath);
      const hash = computeFileHash(content);
      records.push(`f:${relPath}:${hash}`);
    }
  }
}

export async function directoriesEqual(
  source: string,
  deployed: string,
  fs: FsProvider,
): Promise<boolean> {
  const [sigA, sigB] = await Promise.all([
    directorySignature(source, fs),
    directorySignature(deployed, fs),
  ]);
  return sigA === sigB;
}

// ── Check result types ───────────────────────────────────────

export interface CheckEntry {
  kind: "skill" | "instruction" | "mcp-server" | "permissions";
  name: string;          // plugin name for skills; slot name for instructions
  target: SurfaceId;
  path: string;
  status: "ok" | "drift" | "missing" | "unsupported" | "skipped";
}

export interface CheckResult {
  entries: CheckEntry[];
  hasDrift: boolean;
}

// ── High-level check ─────────────────────────────────────────

/**
 * Compare compiled output against what's currently on disk.
 * Read-only — never writes files.
 */
export async function checkCompiled(
  config: HarnessConfig,
  targets: SurfaceId[],
  fs: FsProvider,
  platform?: "darwin" | "linux" | "win32",
): Promise<CheckResult> {
  config = await resolveExtends(config, fs, fs.cwd());
  const entries = await checkNative(config, targets, fs, platform);
  const cwd = fs.cwd();
  const harnessName = config.metadata?.name ?? "default";

  // ── Skill checks ─────────────────────────────────────────
  const { files: skillFiles } = await compileSkills(config, targets, fs);

  for (const file of skillFiles) {
    const deployedPath = fs.joinPath(cwd, file.path);
    let deployedContent: string;
    try {
      deployedContent = await fs.readFile(deployedPath);
    } catch {
      entries.push({
        kind: "skill",
        name: file.path.split("/").at(-2) ?? file.path,
        target: file.platform,
        path: file.path,
        status: "missing",
      });
      continue;
    }

    const status =
      computeFileHash(deployedContent) === computeFileHash(file.content)
        ? "ok"
        : "drift";

    entries.push({
      kind: "skill",
      name: file.path.split("/").at(-2) ?? file.path,
      target: file.platform,
      path: file.path,
      status,
    });
  }

  // ── Architectural constraints check ──────────────────────
  // Compiled into its own marker block in the operational FILE (see
  // compile/architectural-constraints.ts), so it needs its own drift pass —
  // the loop below reads slot content out of `instructions`, where a
  // constraints block has no entry and would be skipped silently.
  const constraintsContent = renderArchitecturalConstraints(
    config["architectural-constraints"],
  );
  if (constraintsContent && config.instructions?.["import-mode"] !== "skip") {
    const operationalFiles = getSlotMappings().find((m) => m.slot === "operational")!.file;
    const seenPaths = new Set<string>();

    for (const target of targets) {
      const filePath = operationalFiles[target];
      if (!filePath) continue;
      if (seenPaths.has(filePath)) continue;
      seenPaths.add(filePath);

      const status = await instructionDrift(
        constraintsContent,
        fs.joinPath(cwd, filePath),
        harnessName,
        "constraints",
        fs,
      );

      entries.push({
        kind: "instruction",
        name: "constraints",
        target,
        path: filePath,
        status,
      });
    }
  }

  // ── Instruction checks ───────────────────────────────────
  const instructions = config.instructions;
  if (instructions?.["import-mode"] === "skip") {
    for (const target of targets) {
      entries.push({ kind: "instruction", name: "import-mode: skip", path: "", target, status: "skipped" });
    }
  } else if (instructions) {
    const permText = config.permissions ? buildPermissionsText(config.permissions) : null;
    // Derive file mapping from getSlotMappings() (single source of truth in instructions.ts)
    // rather than duplicating the slot→file map here.
    for (const mapping of getSlotMappings()) {
      const slotContent = instructions[mapping.slot as keyof typeof instructions];
      if (!slotContent) continue;

      const seenPaths = new Set<string>();

      for (const target of targets) {
        const filePath = mapping.file[target];
        if (!filePath) continue;
        if (seenPaths.has(filePath)) continue;
        seenPaths.add(filePath);

        const deployedPath = fs.joinPath(cwd, filePath);
        // Compile appends the non-enforceable permissions text to the
        // operational block on every target except claude-code (which gets
        // .claude/settings.json instead). Expect the same text here.
        const expected =
          mapping.slot === "operational" && target !== "claude-code" && permText
            ? slotContent + "\n\n" + permText
            : slotContent;
        const status = await instructionDrift(
          expected,
          deployedPath,
          harnessName,
          mapping.slot,
          fs,
        );

        entries.push({
          kind: "instruction",
          name: mapping.slot,
          target,
          path: filePath,
          status,
        });
      }
    }
  }

  const hasDrift = entries.some(
    (e) => e.status === "drift" || e.status === "missing",
  );

  const order = ["instruction", "skill", "mcp-server", "permissions"];
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return order.indexOf(a.kind) - order.indexOf(b.kind);
    if (a.target !== b.target) return a.target.localeCompare(b.target);
    return a.name.localeCompare(b.name);
  });

  return { entries, hasDrift };
}

/** All targets that have at least one instruction or skill dir to check. */
export function getCheckableTargets(): SurfaceId[] {
  return TARGETS.map((t) => t.id);
}
