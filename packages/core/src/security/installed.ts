import type { SecurityFinding, SecurityReport } from "@harness-kit/shared";
import type { FsProvider } from "../fs-provider.js";
import { ArchiveFs } from "../index-records/archive-fs.js";
import { normalizeResource } from "../observe/normalize.js";
import type { ObservedResource, SurfaceObservation } from "../observe/observe-surface.js";
import type { SkillStoreValue } from "../observe/read-store.js";
import { OFF_SKILL_FILE } from "../surfaces/off-switch.js";
import { SURFACES } from "../surfaces/registry.js";
import type { PlatformPathOverrides, SurfaceDescriptor, SurfaceId, SurfaceScope } from "../surfaces/types.js";
import { storeAppliesOn } from "../surfaces/types.js";
import { isRecord } from "../utils/is-record.js";
import { findingId } from "./rules.js";
import { scanDirectory } from "./scanner.js";

/**
 * Scans what is installed on this machine: each skill folder, each plugin
 * folder and each MCP server entry that observation found.
 *
 * Reading a folder is the caller's job, because the desktop reads through one
 * Rust command: the webview's fs scope never matches dot-folders, so a
 * plugin's `.claude-plugin/` and `.mcp.json` would be missed without a word.
 */

export type ScannedKind = "skill" | "plugin" | "mcp-server";

export type InstalledItemSource =
  | { type: "folder"; dir: string }
  /** The server as configured. Unsanitized: pass it only to `scanInstalledServer`. */
  | { type: "server"; resource: ObservedResource }
  /** Nothing on disk to read, and why. Shown as not scanned, never as clean. */
  | { type: "none"; reason: string };

/** One installed copy. A grid row has one per surface and scope it is on. */
export interface InstalledItem {
  /** The grid row's key. */
  row: string;
  kind: ScannedKind;
  surface: SurfaceId;
  scope: SurfaceScope;
  /** The file it was observed in. */
  file: string;
  source: InstalledItemSource;
  /** Its folder is a symbolic link to one elsewhere. */
  linked?: true;
}

const CLAUDE_PLUGIN_CACHE = ".claude/plugins/cache";
const CODEX_PLUGIN_CACHE = ".codex/plugins/cache";

const isScanned = (kind: string): kind is ScannedKind =>
  kind === "skill" || kind === "plugin" || kind === "mcp-server";

/** List what to scan. Reads directory names only, and only for Codex plugins. */
export async function installedItems(
  fs: FsProvider,
  observations: readonly SurfaceObservation[],
  homeRoot: string,
): Promise<InstalledItem[]> {
  const items: InstalledItem[] = [];
  for (const observation of observations) {
    for (const resource of observation.resources) {
      if (!isScanned(resource.kind)) continue;
      items.push({
        row: normalizeResource(resource).identityKey,
        kind: resource.kind,
        surface: resource.surface,
        scope: resource.scope,
        file: resource.provenance.file,
        source: await sourceOf(fs, resource, homeRoot),
        ...(resource.linked ? { linked: true as const } : {}),
      });
    }
  }
  return items;
}

async function sourceOf(fs: FsProvider, resource: ObservedResource, homeRoot: string): Promise<InstalledItemSource> {
  if (resource.kind === "mcp-server") return { type: "server", resource };
  if (resource.kind === "skill") {
    return { type: "folder", dir: fs.dirname((resource.value as SkillStoreValue).skillPath) };
  }
  switch (resource.provenance.formatId) {
    case "json-claude-plugins":
      return resource.installPath !== undefined
        ? { type: "folder", dir: resource.installPath }
        : { type: "none", reason: "Claude Code did not record where it installed this plugin." };
    case "dir-copilot-plugins":
      return { type: "folder", dir: resource.provenance.file };
    case "toml-codex-plugins":
      return codexPluginFolder(fs, resource, homeRoot);
    default:
      return { type: "none", reason: "This tool does not say where it installed this plugin." };
  }
}

/**
 * Codex records no install path; it copies a plugin to
 * `~/.codex/plugins/cache/<marketplace>/<plugin>/<version>/`. One version
 * there is the installed one. With several, nothing says which is in use, and
 * a guess could report on files that never run.
 */
async function codexPluginFolder(fs: FsProvider, resource: ObservedResource, homeRoot: string): Promise<InstalledItemSource> {
  const { marketplace, name } = isRecord(resource.value) ? resource.value : {};
  const safe = (part: unknown): part is string =>
    typeof part === "string" && part !== "" && part !== "." && part !== ".." && !/[\\/]/.test(part);
  const missing: InstalledItemSource = { type: "none", reason: "This plugin's files were not found in Codex's plugin folder." };
  if (!safe(marketplace) || !safe(name)) return missing;
  const parent = fs.joinPath(homeRoot, CODEX_PLUGIN_CACHE, marketplace, name);
  const versions: string[] = [];
  try {
    for (const entry of await fs.readDir(parent)) {
      if (!entry.startsWith(".") && (await fs.isDirectory(fs.joinPath(parent, entry)))) versions.push(entry);
    }
  } catch {
    return missing;
  }
  if (versions.length === 0) return missing;
  if (versions.length > 1) {
    return { type: "none", reason: `Codex keeps ${versions.length} versions of this plugin and does not say which is in use.` };
  }
  return { type: "folder", dir: fs.joinPath(parent, versions[0]!) };
}

/**
 * The folders under home (and under a project) whose contents the desktop may
 * read for a scan: every skills directory the registry declares, and where
 * plugins are installed. Emitted to src-tauri/generated/scan-roots.json.
 */
export function installedContentRoots(
  platform: keyof PlatformPathOverrides,
  registry: readonly SurfaceDescriptor[] = SURFACES,
): string[] {
  const roots = new Set([CLAUDE_PLUGIN_CACHE, CODEX_PLUGIN_CACHE]);
  for (const surface of registry) {
    for (const store of surface.stores) {
      if (store.scope !== "user" || !storeAppliesOn(store, platform)) continue;
      if (store.formatId !== "skills-dir" && store.formatId !== "dir-copilot-plugins") continue;
      roots.add(store.pathByPlatform?.[platform] ?? store.path);
    }
  }
  return [...roots].sort();
}

// ── folders ─────────────────────────────────────────────────────

/** One file as `read_installed_item` returns it. */
export interface InstalledFile {
  /** Relative to the folder, `/`-separated. */
  path: string;
  size: number;
  /** The first bytes, to recognise a program or an archive. */
  head: number[];
  /** Absent when the file was too large, unreadable, or past the folder's read limit. */
  text?: string;
  symlink?: boolean;
}

export interface InstalledFolder {
  files: InstalledFile[];
  /** Files beyond the listing limit: counted, not listed. */
  unlisted: number;
}

const SCAN_ROOT = "/archive";
const MANIFEST = ".claude-plugin/plugin.json";
const MAX_FINDINGS_PER_SEVERITY = 100;

/** Read-only FsProvider over an `InstalledFolder`. */
export class InstalledFolderFs extends ArchiveFs {
  private readonly byPath: Map<string, InstalledFile>;

  constructor(folder: InstalledFolder) {
    super(folder.files.map((file) => ({ path: file.path, bytes: new Uint8Array() })));
    this.byPath = new Map(folder.files.map((file) => [`${SCAN_ROOT}/${file.path}`, file]));
  }

  private file(path: string): InstalledFile {
    const file = this.byPath.get(path);
    if (!file) throw new Error(`ENOENT: ${path}`);
    return file;
  }

  override async readFile(path: string): Promise<string> {
    const { text } = this.file(path);
    if (text === undefined) throw new Error(`not read: ${path}`);
    return text;
  }

  async readHead(path: string): Promise<{ head: Uint8Array; size: number }> {
    const { head, size } = this.file(path);
    return { head: Uint8Array.from(head), size };
  }

  override async isSymlink(path: string): Promise<boolean> {
    return this.byPath.get(path)?.symlink === true;
  }
}

/** The folder with a switched-off skill's text under the SKILL.md name it turns back into. */
export function asSwitchedOn(folder: InstalledFolder): InstalledFolder {
  if (folder.files.some((file) => file.path === "SKILL.md")) return folder;
  return { ...folder, files: folder.files.map((file) => (file.path === OFF_SKILL_FILE ? { ...file, path: "SKILL.md" } : file)) };
}

/**
 * Run the scanner over one installed folder. A folder without Claude Code's
 * plugin manifest (a skill, or a plugin in another tool's format) is scanned
 * as plain files, so it is never skipped for lacking one.
 */
export async function scanInstalledFolder(
  installed: InstalledFolder,
  options: { maxTextBytes: number; beforeFile?: () => Promise<void> },
): Promise<SecurityReport> {
  const folder = asSwitchedOn(installed);
  const fs = new InstalledFolderFs(folder);
  const report = await scanDirectory({
    dir: fs.root,
    fs,
    kind: folder.files.some((file) => file.path === MANIFEST && !file.symlink) ? "plugin" : "skill",
    maxFindings: MAX_FINDINGS_PER_SEVERITY,
    ...options,
  });
  // Files left out by a limit could hold anything, so a folder padded past it must not look clean.
  const overLimit = folder.files.filter((file) => file.text === undefined && !file.symlink && file.size <= options.maxTextBytes).length;
  const unread = overLimit + folder.unlisted;
  if (unread === 0) return report;
  return withFindings({ ...report, total_files: report.total_files + folder.unlisted }, [
    ...report.findings,
    {
      id: findingId(),
      rule: "partial-scan",
      severity: "warning",
      category: "binary_content",
      message: `${unread} ${unread === 1 ? "file was" : "files were"} not read: unreadable, or past the limit for one item`,
      recommendation: "Look at these files yourself before you rely on the scan.",
    },
  ]);
}

// ── MCP servers ─────────────────────────────────────────────────

/** Run the scanner over one server entry, as the `.mcp.json` a plugin would ship. */
async function scanServerValue(name: string, value: unknown): Promise<SecurityReport> {
  const text = JSON.stringify({ mcpServers: { [name]: value } }, null, 2);
  const fs = new ArchiveFs([{ path: ".mcp.json", bytes: new TextEncoder().encode(text) }]);
  return scanDirectory({ dir: fs.root, fs, kind: "skill" });
}

const checkOf = (finding: SecurityFinding) => `${finding.rule ?? ""}|${finding.category}|${finding.severity}`;

/**
 * Scan one configured MCP server: its start command, arguments, environment
 * and URL. The server's own code is not read.
 *
 * Findings quote what they matched, and a server entry holds live credentials.
 * So the text comes from a scan of the sanitized entry. The raw entry is
 * scanned too, since a hostile argument can look like a secret and be hidden
 * by sanitizing; what only that scan finds is reported without its text.
 */
export async function scanInstalledServer(resource: ObservedResource): Promise<SecurityReport> {
  const shown = await scanServerValue(resource.name, normalizeResource(resource).canonicalForm);
  const raw = await scanServerValue(resource.name, resource.value);
  const seen = new Set(shown.findings.map(checkOf));
  const findings: SecurityFinding[] = [...shown.findings];
  for (const finding of raw.findings) {
    if (finding.severity === "info" || seen.has(checkOf(finding))) continue;
    seen.add(checkOf(finding));
    findings.push({
      id: finding.id,
      ...(finding.rule !== undefined ? { rule: finding.rule } : {}),
      ...(finding.standards !== undefined ? { standards: finding.standards } : {}),
      severity: finding.severity,
      category: finding.category,
      message: "Found in a value Harness Kit hides because it looks like a secret",
      recommendation: "Open the config file and read this server's command, arguments and environment.",
    });
  }
  return withFindings(
    { ...shown, plugin_name: resource.name },
    findings.map(({ file_path: _file, line_number: _line, code_snippet: _snippet, ...finding }) =>
      // Giving a server its key through a variable is how servers are set up, not a warning.
      finding.category === "env_var_exfiltration" && finding.severity === "warning"
        ? { ...finding, severity: "info" as const }
        : finding,
    ),
  );
}

function withFindings(report: SecurityReport, findings: SecurityFinding[]): SecurityReport {
  const count = (severity: SecurityFinding["severity"]) => findings.filter((f) => f.severity === severity).length;
  const critical = count("critical");
  const warning = count("warning");
  return {
    ...report,
    findings,
    critical_count: critical,
    warning_count: warning,
    info_count: count("info"),
    scan_status:
      report.scanned_files === 0 ? "not_scanned" : critical > 0 ? "failed" : warning > 0 ? "warnings" : "passed",
  };
}
