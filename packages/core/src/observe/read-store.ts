import { parseErrorMessage } from "../portability/redact.js";
import { parse as parseJsonc, printParseErrorCode } from "jsonc-parser";
import type { ParseError } from "jsonc-parser";
import type { FsProvider } from "../fs-provider.js";
import type {
  ConfigStore,
  MarketplaceFormatId,
  MarketplaceStore,
  StoreFormatId,
  SurfaceScope,
} from "../surfaces/types.js";
import type { HarnessResourceKind } from "../portability/types.js";
import { isRecord } from "../utils/is-record.js";
import { migrateLegacyMcpRoot } from "../compile/mcp-servers.js";
import { reverseTranslateServer, type McpJsonEntry } from "../import/read-mcp.js";
import { readMcpMap } from "../codecs/mcp-file.js";
import { fromDialect as fromMcpDialect, isNonServerEntry } from "../surfaces/mcp-dialects.js";
import { frontmatterName, frontmatterDescription } from "../import/read-skills.js";
import { readCodexMarketplaces, readCodexMcp, readCodexPlugins } from "../codecs/toml-codex.js";
import { readCopilotPlugins } from "../codecs/dir-copilot-plugins.js";
import { readJsonHooks, readTomlHooks } from "../codecs/hooks.js";
import { readCodexSubagent, readMarkdownSubagent } from "../codecs/subagents.js";
import { readOpenCodeMcpConfig } from "../codecs/json-opencode.js";
import {
  readClaudeEnabledPlugins,
  readClaudeMarketplaces,
  readClaudePlugins,
} from "../codecs/json-claude-plugins.js";
import type { ClaudeEnablement } from "../codecs/json-claude-plugins.js";
import type { MarketplaceValue } from "../codecs/plugin-shapes.js";
import { sanitizeUrl } from "../portability/secrets.js";

/**
 * Read side of surface observation (design.md §3): given a ConfigStore from
 * the Surface registry and a resolved absolute path, produce the store's raw
 * contents in a normalized intermediate shape. Per-surface orchestration is
 * Task 8; normalization/digests are Task 9 — this module only reads.
 *
 * Contract:
 * - Absence is "not configured": a missing file or directory yields
 *   `{entries: [], skipped: []}`, NEVER an error.
 * - A file that exists but cannot be read (e.g. a macOS TCC-blocked Library
 *   path) is NOT absence — it degrades to a skipped diagnostic.
 * - Degraded, never crashed: malformed content and unknown formatIds become
 *   skipped[] diagnostics with human-readable reasons.
 * - All IO goes through FsProvider — no direct node:fs.
 */

/** One raw resource read out of a config store. */
export interface StoreEntry {
  kind: HarnessResourceKind;
  name: string;
  /**
   * Shape per kind: mcp-server → McpServer-ish (CodexMcpValue /
   * OpenCodeMcpValue for the codec formats); skill → SkillStoreValue;
   * instructions → InstructionsStoreValue; json-generic stores → the parsed
   * JSON object as-is.
   */
  value: unknown;
  provenance: { file: string; formatId: StoreFormatId };
  /**
   * Overrides the store's declared scope for THIS entry. Set only by stores
   * whose single file records entries of both scopes — Claude Code's
   * user-scoped `installed_plugins.json` holds project-local installs too.
   * Absent means the entry takes the store's scope, as every other format
   * does.
   */
  scope?: SurfaceScope;
  /**
   * The scope value the SURFACE recorded, when richer than HarnessKit's two
   * (Claude Code's user/project/local). Carried so a copy can reproduce it
   * instead of collapsing a private install into a shared one.
   */
  nativeScope?: string;
  /** Where the surface installed this resource, when it records one. */
  installPath?: string;
  /** The entry is a symbolic link to a folder elsewhere. */
  linked?: true;
  /** The file itself turns this entry off. */
  off?: true;
}

/** Something the executor looked at but could not observe, with why. */
export interface SkippedEntry {
  file: string;
  reason: string;
}

export interface StoreReadResult {
  entries: StoreEntry[];
  skipped: SkippedEntry[];
}

/** Value shape for `kind: "skill"` entries. */
export interface SkillStoreValue {
  name: string;
  /** Absolute path of the SKILL.md this entry was read from. */
  skillPath: string;
  description?: string;
  /**
   * Full SKILL.md text, verbatim (frontmatter included) — Task 9 normalizes
   * on the body + frontmatter without re-doing IO.
   */
  content: string;
}

/** Value shape for `kind: "instructions"` entries. */
export interface InstructionsStoreValue {
  content: string;
}

function empty(): StoreReadResult {
  return { entries: [], skipped: [] };
}

function errorMessage(error: unknown): string {
  return parseErrorMessage(error);
}

/** Human-readable JSON value description for skipped[] reasons. */
function describeValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return `a ${typeof value}`;
}

/** Last path segment, tolerating both posix and win32 separators. */
function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

const UNREADABLE = "exists but could not be read";

/**
 * DoS hardening: cap on how large a config file readText will accept. A
 * config store is JSON/TOML/markdown measured in KB; anything past this cap
 * is not a config file we should slurp into memory and hash — it degrades
 * to a skipped "file too large" diagnostic instead.
 */
export const MAX_STORE_FILE_BYTES = 5 * 1024 * 1024;

type ReadTextResult =
  | { status: "ok"; content: string }
  | { status: "missing" }
  | { status: "unreadable"; reason: string };

/**
 * Read a file's text, distinguishing absence (not configured) from
 * exists-but-unreadable (a diagnostic — e.g. macOS TCC denying access to a
 * Library path).
 */
async function readText(fs: FsProvider, path: string): Promise<ReadTextResult> {
  if (!(await fs.exists(path))) return { status: "missing" };
  let content: string;
  try {
    content = await fs.readFile(path);
  } catch (error) {
    return { status: "unreadable", reason: `${UNREADABLE}: ${errorMessage(error)}` };
  }
  if (content.length > MAX_STORE_FILE_BYTES) {
    return {
      status: "unreadable",
      reason: `file too large (${content.length} bytes > ${MAX_STORE_FILE_BYTES} byte cap) — skipped.`,
    };
  }
  return { status: "ok", content };
}

/**
 * Runtime context a few formats need beyond their own file contents.
 * Deliberately NOT part of `ConfigStore`: a descriptor is pure data compiled
 * into the definitions bundle, while this is per-run machine state.
 */
export interface StoreReadContext {
  /**
   * Project root, for formats whose user-scoped file records project-scoped
   * entries keyed by project path. `null` = machine-only observation with no
   * project.
   *
   * The key may also be OMITTED, which such a format reports as a diagnostic
   * rather than as "none". No caller inside this repo omits it — both
   * `observeSurface` and `planCellAction` always spread it from
   * `ObserveOptions`, where it is required. The optionality guards
   * `readStore` as an EXPORTED api: an outside caller passing `{}` should get
   * a stated reason, not a confident zero. Treat the branch as API
   * hardening, not as a path production takes.
   */
  projectRoot?: string | null;
  /** Home directory, used to strip the machine owner's username from
   * absolute paths a surface records (see `relativizeHome`). */
  homeRoot?: string;
}

type StoreExecutor = (
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
  context: StoreReadContext,
) => Promise<StoreReadResult>;

/**
 * Exhaustive executor table: adding a StoreFormatId member without an
 * executor fails to compile. readStore looks the formatId up as a raw
 * string, so an unknown id from a newer definitions bundle still degrades
 * to a skipped diagnostic at runtime.
 */
const EXECUTORS: Record<StoreFormatId, StoreExecutor> = {
  "json-mcpservers": readJsonMcpServersStore,
  "mcp-config": readMcpConfigStore,
  "json-generic": readJsonGenericStore,
  "skills-dir": readSkillsDirStore,
  "markdown-instructions": readMarkdownInstructionsStore,
  "toml-codex": readTomlCodexStore,
  "json-opencode": readJsonOpencodeStore,
  "json-claude-plugins": readClaudePluginsStore,
  "toml-codex-plugins": readCodexPluginsStore,
  "dir-copilot-plugins": readCopilotPluginsStore,
  "json-hooks": readHooksStore,
  "toml-hooks": readHooksStore,
  "subagents-dir": readSubagentsDirStore,
};

/**
 * Read one config store at its resolved absolute path into raw entries.
 * Dispatches on the store's formatId; an unknown formatId (a definitions
 * bundle newer than this build) degrades to a skipped diagnostic.
 */
export async function readStore(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
  context: StoreReadContext = {},
): Promise<StoreReadResult> {
  const executor = (EXECUTORS as Partial<Record<string, StoreExecutor>>)[store.formatId];
  if (!executor) {
    return {
      entries: [],
      skipped: [
        {
          file: absolutePath,
          reason: `no executor for formatId '${store.formatId}' — this store needs a newer app version to observe.`,
        },
      ],
    };
  }
  return executor(fs, store, absolutePath, context);
}

// ── json-mcpservers ─────────────────────────────────────────────

/** Root keys server maps are known to live under across surfaces. */
const KNOWN_SERVER_ROOT_KEYS = ["mcpServers", "servers"] as const;

/** Whether a value plausibly is one MCP server config. */
function looksMcpShaped(value: unknown): boolean {
  return isRecord(value) && ("command" in value || "url" in value || "type" in value);
}

/**
 * Parse JSON that may carry comments and trailing commas (VS Code's mcp.json
 * does). Throws on anything still malformed, so the caller's "invalid JSON"
 * diagnostic is unchanged for genuinely broken files.
 */
function parseJsoncStrict(text: string): unknown {
  const errors: ParseError[] = [];
  const value = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    throw new Error(`${printParseErrorCode(errors[0]!.error)} at offset ${errors[0]!.offset}`);
  }
  return value;
}

async function readJsonMcpServersStore(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
): Promise<StoreReadResult> {
  const read = await readText(fs, absolutePath);
  if (read.status === "missing") return empty();
  if (read.status === "unreadable") {
    return { entries: [], skipped: [{ file: absolutePath, reason: read.reason }] };
  }

  let doc: unknown;
  try {
    doc = parseJsoncStrict(read.content);
  } catch (error) {
    return {
      entries: [],
      skipped: [{ file: absolutePath, reason: `invalid JSON: ${errorMessage(error)}` }],
    };
  }
  if (!isRecord(doc)) {
    return {
      entries: [],
      skipped: [
        {
          file: absolutePath,
          reason: `expected a JSON object at the top level, got ${describeValue(doc)} — skipped.`,
        },
      ],
    };
  }

  const rootKey = store.shape?.rootKey ?? "mcpServers";
  // Leftover `mcpServers` in a `servers`-root file (older harness-kit wrote
  // it) is read too; the root key wins on a name clash.
  const rootValue = migrateLegacyMcpRoot(doc, rootKey).doc[rootKey];

  if (rootValue === undefined) {
    // Pinned behavior: an absent root key normally means "no MCP servers
    // configured" (e.g. a ~/.claude.json with no mcpServers key) — empty,
    // no skipped noise. But when at least one MCP-shaped server clearly
    // lives under the OTHER well-known root key, the store shape is wrong
    // for this file and staying silent would hide it — report via skipped[].
    const sibling = KNOWN_SERVER_ROOT_KEYS.find((key) => {
      if (key === rootKey) return false;
      const candidate = doc[key];
      return isRecord(candidate) && Object.values(candidate).some(looksMcpShaped);
    });
    if (sibling) {
      return {
        entries: [],
        skipped: [
          {
            file: absolutePath,
            reason: `expected mcp servers under root key '${rootKey}' but found them under '${sibling}' — wrong shape for this store, skipped.`,
          },
        ],
      };
    }
    return empty();
  }

  if (!isRecord(rootValue)) {
    return {
      entries: [],
      skipped: [
        {
          file: absolutePath,
          reason: `root key '${rootKey}' is not an object (got ${describeValue(rootValue)}) — skipped.`,
        },
      ],
    };
  }

  const entries: StoreEntry[] = [];
  const skipped: SkippedEntry[] = [];
  for (const [name, entry] of Object.entries(rootValue)) {
    if (!isRecord(entry)) {
      skipped.push({
        file: absolutePath,
        reason: `mcp server '${name}' is not an object (got ${describeValue(entry)}) — skipped, not observed.`,
      });
      continue;
    }
    const reversed = reverseTranslateServer(entry as McpJsonEntry, store.shape?.envRefDialect);
    if (!reversed) {
      skipped.push({
        file: absolutePath,
        reason: `mcp server '${name}' has an unrecognized or incomplete shape (type: ${(entry as McpJsonEntry).type ?? "stdio"}) — skipped, not observed.`,
      });
      continue;
    }
    entries.push({
      kind: store.kind,
      name,
      value: reversed,
      provenance: { file: absolutePath, formatId: store.formatId },
    });
  }
  return { entries, skipped };
}

// ── mcp-config ──────────────────────────────────────────────────

async function readMcpConfigStore(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
): Promise<StoreReadResult> {
  const dialect = store.mcp;
  if (!dialect) {
    return {
      entries: [],
      skipped: [{ file: absolutePath, reason: "mcp-config store has no mcp dialect — skipped." }],
    };
  }
  const read = await readText(fs, absolutePath);
  if (read.status === "missing") return empty();
  if (read.status === "unreadable") {
    return { entries: [], skipped: [{ file: absolutePath, reason: read.reason }] };
  }

  const syntax = store.syntax ?? "json";
  const { entries: map, error } = readMcpMap(read.content, syntax, dialect.root);
  if (error !== undefined) {
    return { entries: [], skipped: [{ file: absolutePath, reason: `invalid ${syntax}: ${error}` }] };
  }

  const entries: StoreEntry[] = [];
  const skipped: SkippedEntry[] = [];
  for (const [name, entry] of Object.entries(map)) {
    if (!isRecord(entry)) {
      skipped.push({
        file: absolutePath,
        reason: `mcp server '${name}' is not an object (got ${describeValue(entry)}) — skipped, not observed.`,
      });
      continue;
    }
    // A documented non-MCP entry type (goose `builtin`) is not a server and not a problem.
    if (isNonServerEntry(entry, dialect)) continue;
    const server = fromMcpDialect(entry, dialect);
    if (!server) {
      skipped.push({
        file: absolutePath,
        reason: `mcp server '${name}' has an unrecognized or incomplete shape — skipped, not observed.`,
      });
      continue;
    }
    entries.push({
      kind: store.kind,
      name,
      value: server,
      provenance: { file: absolutePath, formatId: store.formatId },
    });
  }
  return { entries, skipped };
}

// ── json-generic ────────────────────────────────────────────────

async function readJsonGenericStore(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
): Promise<StoreReadResult> {
  const read = await readText(fs, absolutePath);
  if (read.status === "missing") return empty();
  if (read.status === "unreadable") {
    return { entries: [], skipped: [{ file: absolutePath, reason: read.reason }] };
  }

  let doc: unknown;
  try {
    doc = JSON.parse(read.content);
  } catch (error) {
    return {
      entries: [],
      skipped: [{ file: absolutePath, reason: `invalid JSON: ${errorMessage(error)}` }],
    };
  }

  // Pinned behavior: json-generic stores are settings-style documents — the
  // top level must be an object. A scalar, null, or array is reported, not
  // wrapped into an entry that downstream code would choke on.
  if (!isRecord(doc)) {
    return {
      entries: [],
      skipped: [
        {
          file: absolutePath,
          reason: `expected a JSON object at the top level, got ${describeValue(doc)} — skipped.`,
        },
      ],
    };
  }

  return {
    entries: [
      {
        kind: store.kind,
        name: store.kind,
        value: doc,
        provenance: { file: absolutePath, formatId: store.formatId },
      },
    ],
    skipped: [],
  };
}

// ── skills-dir ──────────────────────────────────────────────────

async function readSkillsDirStore(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
): Promise<StoreReadResult> {
  if (!(await fs.exists(absolutePath))) return empty();

  // Unfiltered: a linked skill folder is installed too (`npx skills` links
  // each tool's folder to ~/.agents/skills). Only its SKILL.md is read here,
  // and every writer refuses a path that crosses a link.
  let dirEntries: string[];
  try {
    dirEntries = await (fs.readDirAll ? fs.readDirAll(absolutePath) : fs.readDir(absolutePath));
  } catch {
    return empty();
  }

  const entries: StoreEntry[] = [];
  const skipped: SkippedEntry[] = [];
  for (const dirEntry of [...dirEntries].sort()) {
    const skillDir = fs.joinPath(absolutePath, dirEntry);
    const linked = (await fs.isSymlink?.(skillDir)) === true;
    if (!linked && !(await fs.isDirectory(skillDir))) continue;
    const skillPath = fs.joinPath(skillDir, "SKILL.md");
    if (!(await fs.exists(skillPath))) {
      if (linked) {
        skipped.push({
          file: skillDir,
          reason: "is a link with no readable SKILL.md: it is broken, or leads outside the folders this app reads",
        });
      }
      continue;
    }

    const read = await readText(fs, skillPath);
    if (read.status === "missing") continue;
    if (read.status === "unreadable") {
      skipped.push({ file: skillPath, reason: read.reason });
      continue;
    }
    const content = read.content;
    const name = frontmatterName(content, dirEntry);
    const description = frontmatterDescription(content);
    const value: SkillStoreValue = {
      name,
      skillPath,
      ...(description ? { description } : {}),
      content,
    };
    entries.push({
      kind: store.kind,
      name,
      value,
      provenance: { file: skillPath, formatId: store.formatId },
      ...(linked ? { linked: true as const } : {}),
    });
  }
  return { entries, skipped };
}

// ── markdown-instructions ───────────────────────────────────────

const INSTRUCTION_FILE_PATTERN = /\.(md|mdc)$/i;

async function readMarkdownInstructionsStore(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
): Promise<StoreReadResult> {
  if (store.shape?.directory) {
    // A directory of rule files (e.g. Cursor's .cursor/rules): every *.md
    // and *.mdc directly inside it, non-recursive, one entry per file.
    if (!(await fs.exists(absolutePath))) return empty();

    let dirEntries: string[];
    try {
      dirEntries = await fs.readDir(absolutePath);
    } catch {
      return empty();
    }

    const entries: StoreEntry[] = [];
    const skipped: SkippedEntry[] = [];
    for (const dirEntry of [...dirEntries].sort()) {
      if (!INSTRUCTION_FILE_PATTERN.test(dirEntry)) continue;
      const filePath = fs.joinPath(absolutePath, dirEntry);
      if (await fs.isDirectory(filePath)) continue;
      const read = await readText(fs, filePath);
      if (read.status === "missing") continue;
      if (read.status === "unreadable") {
        skipped.push({ file: filePath, reason: read.reason });
        continue;
      }
      const value: InstructionsStoreValue = { content: read.content };
      entries.push({
        kind: store.kind,
        name: dirEntry,
        value,
        provenance: { file: filePath, formatId: store.formatId },
      });
    }
    return { entries, skipped };
  }

  const read = await readText(fs, absolutePath);
  if (read.status === "missing") return empty();
  if (read.status === "unreadable") {
    return { entries: [], skipped: [{ file: absolutePath, reason: read.reason }] };
  }
  const value: InstructionsStoreValue = { content: read.content };
  return {
    entries: [
      {
        kind: store.kind,
        name: basename(absolutePath),
        value,
        provenance: { file: absolutePath, formatId: store.formatId },
      },
    ],
    skipped: [],
  };
}

// ── hooks and subagents (read-only) ─────────────────────────────

/** Names in a directory, links included, sorted. An unreadable directory reads as empty. */
async function listDir(fs: FsProvider, path: string): Promise<string[]> {
  try {
    return [...(await (fs.readDirAll ? fs.readDirAll(path) : fs.readDir(path)))].sort();
  } catch {
    return [];
  }
}

async function readHooksStore(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
): Promise<StoreReadResult> {
  const files = store.shape?.directory
    ? (await listDir(fs, absolutePath))
        .filter((name) => /\.json$/i.test(name))
        .map((name) => fs.joinPath(absolutePath, name))
    : [absolutePath];
  const result = empty();
  for (const file of files) {
    const read = await readText(fs, file);
    if (read.status === "missing") continue;
    if (read.status === "unreadable") {
      result.skipped.push({ file, reason: read.reason });
      continue;
    }
    const hooks = store.formatId === "toml-hooks" ? readTomlHooks(read.content) : readJsonHooks(read.content);
    const stamped = stampCodecResult(hooks, store, file);
    result.entries.push(
      ...(hooks.off ? stamped.entries.map((entry) => ({ ...entry, off: true as const })) : stamped.entries),
    );
    result.skipped.push(...stamped.skipped);
  }
  return result;
}

/** Bounds on a subagents folder, which a user may have pointed at something large. */
const MAX_SUBAGENT_DEPTH = 5;
const MAX_SUBAGENT_FILES = 500;

async function readSubagentsDirStore(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
): Promise<StoreReadResult> {
  const result = empty();
  const shape = store.shape?.subagents ?? "frontmatter";
  const extension = shape === "toml" ? /\.toml$/i : /\.md$/i;
  let files = 0;
  let cut = false;

  const walk = async (dir: string, parents: readonly string[]): Promise<void> => {
    for (const name of await listDir(fs, dir)) {
      if (cut) return;
      const path = fs.joinPath(dir, name);
      const linked = (await fs.isSymlink?.(path)) === true;
      // Linked folders are not entered: one that points back up would never end.
      if (!linked && (await fs.isDirectory(path))) {
        if (parents.length + 1 < MAX_SUBAGENT_DEPTH) await walk(path, [...parents, name]);
        continue;
      }
      if (!extension.test(name)) continue;
      files += 1;
      if (files > MAX_SUBAGENT_FILES) {
        cut = true;
        return;
      }
      const read = await readText(fs, path);
      if (read.status !== "ok") {
        if (read.status === "unreadable") result.skipped.push({ file: path, reason: read.reason });
        else if (linked) {
          result.skipped.push({
            file: path,
            reason: "is a link that cannot be read: it is broken, or leads outside the folders this app reads",
          });
        }
        continue;
      }
      const parsed =
        shape === "toml"
          ? readCodexSubagent(read.content)
          : readMarkdownSubagent(read.content, [...parents, name], shape);
      if (parsed.status === "invalid") result.skipped.push({ file: path, reason: parsed.reason });
      if (parsed.status !== "ok") continue;
      result.entries.push({
        kind: store.kind,
        name: parsed.value.name,
        value: parsed.value,
        provenance: { file: path, formatId: store.formatId },
        ...(linked ? { linked: true as const } : {}),
      });
    }
  };
  await walk(absolutePath, []);
  if (cut) {
    result.skipped.push({
      file: absolutePath,
      reason: `holds more than ${MAX_SUBAGENT_FILES} files; the rest are not listed`,
    });
  }
  return result;
}

// ── codec dispatch (toml-codex / json-opencode) ─────────────────

async function readTomlCodexStore(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
): Promise<StoreReadResult> {
  const read = await readText(fs, absolutePath);
  if (read.status === "missing") return empty();
  if (read.status === "unreadable") {
    return { entries: [], skipped: [{ file: absolutePath, reason: read.reason }] };
  }
  return stampCodecResult(readCodexMcp(read.content), store, absolutePath);
}

async function readJsonOpencodeStore(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
): Promise<StoreReadResult> {
  const read = await readText(fs, absolutePath);
  if (read.status === "missing") return empty();
  if (read.status === "unreadable") {
    return { entries: [], skipped: [{ file: absolutePath, reason: read.reason }] };
  }
  return stampCodecResult(readOpenCodeMcpConfig(read.content), store, absolutePath);
}

/** Attach kind + provenance to a pure codec result. */
function stampCodecResult(
  result: {
    entries: Array<{ name: string; value: unknown }>;
    skipped: Array<{ reason: string }>;
  },
  store: ConfigStore,
  absolutePath: string,
): StoreReadResult {
  return {
    entries: result.entries.map(({ name, value }) => ({
      kind: store.kind,
      name,
      value,
      provenance: { file: absolutePath, formatId: store.formatId },
    })),
    skipped: result.skipped.map(({ reason }) => ({ file: absolutePath, reason })),
  };
}

// ── plugins and marketplaces (AC-4) ─────────────────────────────

/**
 * Replace a leading home directory with `~` so an absolute path a surface
 * recorded (Codex writes `/Users/<name>/.codex/.tmp/…` for its bundled
 * marketplaces) does not carry the machine owner's username into inventory
 * output, grid state, or anything exported from them. Paths outside home,
 * and every non-path source (a repo slug, an https URL), pass through
 * untouched.
 */
export function relativizeHome(value: string, homeRoot: string | undefined): string {
  if (homeRoot === undefined || homeRoot.length === 0) return value;
  // Separator-agnostic: `platform: "win32"` is a supported observation target
  // and `write-scope.json` carries a full win32 section, so a POSIX-only
  // match would leave the username in place on exactly the platform whose
  // home paths (`C:\\Users\\<name>`) contain it most prominently.
  const trimSeparators = (path: string): string => {
    let end = path.length;
    while (end > 0 && (path[end - 1] === "/" || path[end - 1] === "\\")) end -= 1;
    return path.slice(0, end);
  };
  const root = trimSeparators(homeRoot);
  if (root.length === 0) return value;
  if (trimSeparators(value) === root) return "~";
  const next = value[root.length];
  if (value.startsWith(root) && (next === "/" || next === "\\")) {
    return `~${value.slice(root.length)}`;
  }
  return value;
}

/**
 * Resolve and merge the `enabledPlugins` maps the store's descriptor names,
 * in declaration order — later files win. The result is ONE map applied to
 * every install; it is deliberately not partitioned by the install's scope,
 * because a project settings file disables a user-scope install too (see the
 * verified properties in codecs/json-claude-plugins.ts).
 *
 * A file that exists but cannot be read or parsed produces a diagnostic and
 * contributes nothing, so a corrupt settings file never silently decides
 * enablement for the whole surface.
 */
async function readEnablement(
  fs: FsProvider,
  store: ConfigStore,
  context: StoreReadContext,
): Promise<{ enablement: ClaudeEnablement; skipped: SkippedEntry[] }> {
  let enablement: ClaudeEnablement = {};
  const skipped: SkippedEntry[] = [];
  for (const source of store.enablement ?? []) {
    const root = source.scope === "user" ? context.homeRoot : context.projectRoot;
    if (root === undefined || root === null) continue;
    const path = fs.joinPath(root, source.path);
    const read = await readText(fs, path);
    if (read.status === "missing") continue;
    if (read.status === "unreadable") {
      skipped.push({ file: path, reason: read.reason });
      continue;
    }
    const parsed = readClaudeEnabledPlugins(read.content);
    if ("reason" in parsed) {
      skipped.push({
        file: path,
        reason: `${parsed.reason} — plugin enable/disable state could not be read from it`,
      });
      continue;
    }
    enablement = { ...enablement, ...parsed.enabled };
  }
  return { enablement, skipped };
}

async function readClaudePluginsStore(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
  context: StoreReadContext,
): Promise<StoreReadResult> {
  const read = await readText(fs, absolutePath);
  if (read.status === "missing") return empty();
  if (read.status === "unreadable") {
    return { entries: [], skipped: [{ file: absolutePath, reason: read.reason }] };
  }
  // "projectRoot" in context distinguishes an explicit null (machine-only:
  // drop project installs silently) from an absent key (no project context
  // was supplied: report rather than imply "none").
  const projectRoot = "projectRoot" in context ? context.projectRoot : undefined;
  const enablement = await readEnablement(fs, store, context);
  const result = readClaudePlugins(read.content, projectRoot, enablement.enablement);
  return {
    entries: result.entries.map((entry) => ({
      kind: store.kind,
      name: entry.name,
      value: entry.value,
      provenance: { file: absolutePath, formatId: store.formatId },
      scope: entry.scope,
      nativeScope: entry.nativeScope,
      installPath: entry.installPath,
    })),
    skipped: [
      ...result.skipped.map(({ reason }) => ({ file: absolutePath, reason })),
      ...enablement.skipped,
    ],
  };
}

async function readCodexPluginsStore(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
): Promise<StoreReadResult> {
  const read = await readText(fs, absolutePath);
  if (read.status === "missing") return empty();
  if (read.status === "unreadable") {
    return { entries: [], skipped: [{ file: absolutePath, reason: read.reason }] };
  }
  return stampCodecResult(readCodexPlugins(read.content), store, absolutePath);
}

async function readCopilotPluginsStore(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
): Promise<StoreReadResult> {
  const result = await readCopilotPlugins(fs, absolutePath);
  return {
    entries: result.entries.map(({ name, value }) => ({
      kind: store.kind,
      name,
      value,
      provenance: { file: fs.joinPath(absolutePath, value.marketplace === "" ? "_direct" : value.marketplace, value.name), formatId: store.formatId },
    })),
    skipped: result.skipped,
  };
}

/**
 * Fixed placeholder for credential material found in a marketplace source.
 * Matches observe/normalize.ts's SECRET_PLACEHOLDER: marketplaces travel
 * BESIDE the resource pipeline rather than through it, so they never reach
 * the normalizer that sanitizes every other value — this is where their one
 * secret-bearing field gets the same treatment.
 */
const MARKETPLACE_SECRET_PLACEHOLDER = "<secret>";

/** One registered marketplace with where it was read from. */
export interface MarketplaceEntry extends MarketplaceValue {
  scope: SurfaceScope;
  provenance: { file: string; formatId: MarketplaceFormatId };
}

export interface MarketplaceReadResult {
  entries: MarketplaceEntry[];
  skipped: SkippedEntry[];
}

type MarketplaceReader = (content: string) => {
  entries: MarketplaceValue[];
  skipped: Array<{ reason: string }>;
};

/** Exhaustive reader table: adding a MarketplaceFormatId without a reader
 * fails to compile. */
const MARKETPLACE_READERS: Record<MarketplaceFormatId, MarketplaceReader> = {
  "json-claude-marketplaces": readClaudeMarketplaces,
  "toml-codex-marketplaces": readCodexMarketplaces,
};

/**
 * Read one marketplace store at its resolved absolute path (AC-4). Same
 * contract as readStore: absence is "none registered", unreadable is a
 * diagnostic, an unknown formatId degrades rather than throwing.
 */
export async function readMarketplaceStore(
  fs: FsProvider,
  store: MarketplaceStore,
  absolutePath: string,
  context: StoreReadContext = {},
): Promise<MarketplaceReadResult> {
  const reader = (MARKETPLACE_READERS as Partial<Record<string, MarketplaceReader>>)[
    store.formatId
  ];
  if (!reader) {
    return {
      entries: [],
      skipped: [
        {
          file: absolutePath,
          reason: `no reader for marketplace formatId '${store.formatId}' — this store needs a newer app version to observe.`,
        },
      ],
    };
  }
  const read = await readText(fs, absolutePath);
  if (read.status === "missing") return { entries: [], skipped: [] };
  if (read.status === "unreadable") {
    return { entries: [], skipped: [{ file: absolutePath, reason: read.reason }] };
  }
  const result = reader(read.content);
  return {
    entries: result.entries.map((value) => ({
      ...value,
      // A marketplace source is routinely a git URL, and `git`/`gh` accept
      // credentials inline (`https://user:ghp_…@host/repo.git`). Codex writes
      // exactly that shape for private marketplaces. Unsanitized it would
      // reach `harness-kit status --json`, which is the artifact users paste
      // into bug reports.
      ...(value.source !== undefined
        ? {
            source: sanitizeUrl(
              relativizeHome(value.source, context.homeRoot),
              MARKETPLACE_SECRET_PLACEHOLDER,
            ),
          }
        : {}),
      scope: store.scope,
      provenance: { file: absolutePath, formatId: store.formatId },
    })),
    skipped: result.skipped.map(({ reason }) => ({ file: absolutePath, reason })),
  };
}
