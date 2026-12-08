import type { FsProvider } from "../fs-provider.js";
import type {
  SecurityReport,
  SecurityFinding,
  SecurityPermissionsSummary,
  SecurityScanStatus,
} from "@harness-kit/shared";
import { readJsonOrDefault } from "../utils/read-json.js";
import { findingId } from "./rules.js";
import { runSecurityRules } from "./rules.js";

// ── Plugin manifest types ───────────────────────────────────────

interface PluginManifest {
  name: string;
  version: string;
  description?: string;
  requires?: {
    env?: Array<{
      name: string;
      description: string;
      required?: boolean;
      sensitive?: boolean;
    }>;
    permissions?: {
      tools?: string[];
      paths?: {
        writable?: string[];
        readonly?: string[];
      };
      network?: {
        "allowed-hosts"?: string[];
      };
    };
  };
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
 * claims more coverage than it had. Fetched content is only read, never executed.
 */
export async function scanDirectory(options: ScanDirectoryOptions): Promise<SecurityReport> {
  const { dir, fs, kind, includeInfo = true } = options;

  let manifest: PluginManifest;
  if (kind === "plugin") {
    const manifestPath = fs.joinPath(dir, MANIFEST_PATH);
    const { data, existed } = await readJsonOrDefault<PluginManifest>(fs, manifestPath, {
      name: "unknown",
      version: "0.0.0",
    });
    if (!existed) {
      throw new Error(`Plugin manifest not found: ${manifestPath}`);
    }
    manifest = data;
  } else {
    manifest = { name: await skillName(dir, fs), version: "0.0.0" };
  }

  const findings: SecurityFinding[] = [];
  const { files, symlinks, unreadable } = await collectFiles(dir, fs);
  let scannedFiles = 0;

  for (const filePath of files) {
    // A symlink may point outside the folder; count it, never read through it.
    if (symlinks.has(filePath) || unreadable.has(filePath)) continue;
    const content = await readText(fs, fs.joinPath(dir, filePath));
    if (content === null) continue;
    scannedFiles++;

    // The manifest is analyzed for declared permissions below; running the content
    // rules over it would double-report the env vars it declares.
    if (kind === "plugin" && filePath === MANIFEST_PATH) continue;

    for (const f of runSecurityRules({ pluginName: manifest.name, filePath, content })) {
      findings.push(f);
    }
  }

  // Analyze manifest for permission requests. Use the plugin-relative manifest path so
  // findings never leak the absolute build/CI path (e.g. /home/runner/work/...) into the
  // published report — file-content findings are already relative to the plugin dir.
  if (kind === "plugin") {
    findings.push(...analyzeManifestPermissions(manifest, MANIFEST_PATH));
  }

  // Collapse repeats of the same issue in the same file. A single pattern (e.g. a glob)
  // matched on many lines of one file is one finding, not many — repeated identical
  // findings are noise that drowns out genuine signal and inflates severity counts.
  const dedupedFindings = dedupeFindings(findings);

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

/** File content when it is text (valid UTF-8, no NUL in the first 8 KiB); else null. */
async function readText(fs: FsProvider, path: string): Promise<string | null> {
  try {
    const content = await fs.readFile(path);
    // Judge text vs binary from the first window only (NUL = binary); a text file runs
    // the rules over all of its content. U+FFFD is valid text and cannot be told from
    // a decoder's replacement for bad bytes, so it does not mark a file binary.
    if (content.slice(0, SNIFF_BYTES).includes("\u0000")) return null;
    return content;
  } catch {
    return null;
  }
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
    const key = `${finding.severity}|${finding.category}|${finding.message}|${finding.file_path ?? ""}`;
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

  // Check for excessive permission requests
  const permissions = manifest.requires?.permissions;

  if (permissions?.paths?.writable) {
    for (const path of permissions.paths.writable) {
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
  }

  // Check for network permissions with no host restrictions
  if (permissions?.network && !permissions.network["allowed-hosts"]) {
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
  const envVars = manifest.requires?.env || [];
  for (const envVar of envVars) {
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
  const hasNetworkPermission = !!manifest.requires?.permissions?.network;

  // Check for network access from findings
  const hasNetworkFindings = findings.some((f) => f.category === "network_access");
  const hasExternalUrls = findings.some((f) => f.category === "external_url");

  const networkAccess = hasNetworkPermission || hasNetworkFindings || hasExternalUrls;

  // Check for file writes from manifest
  const hasFileWritePermission =
    !!manifest.requires?.permissions?.paths?.writable &&
    manifest.requires.permissions.paths.writable.length > 0;

  const fileWrites = hasFileWritePermission;

  // Collect environment variable reads
  const envVarReads = Array.from(
    new Set([
      ...(manifest.requires?.env?.map((e) => e.name) || []),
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
    ...(manifest.requires?.permissions?.paths?.writable || []),
    ...(manifest.requires?.permissions?.paths?.readonly || []),
  ];

  return {
    network_access: networkAccess,
    file_writes: fileWrites,
    env_var_reads: envVarReads,
    external_urls: externalUrls,
    filesystem_patterns: filesystemPatterns,
  };
}
