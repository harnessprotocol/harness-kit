import { parseErrorMessage } from "../portability/redact.js";
import { detectOpencodeShape, opencodeDialectFor, parseOpencodeDocument } from "../codecs/json-opencode.js";
import { McpFileParseError, readMcpMap, writeMcpEntry } from "../codecs/mcp-file.js";
import { UnsupportedTransportError, dialectFromShape, isNonServerEntry, toDialect as toMcpDialect } from "../surfaces/mcp-dialects.js";
import { writeCodexMcp } from "../codecs/toml-codex.js";
import type { CodexMcpValue } from "../codecs/toml-codex.js";
import {
  appendMarkerBlock,
  buildMarkerBlock,
  findAnySyncBlock,
  findMarkerBlock,
  syncedInstructionsContent,
} from "../compile/markers.js";
import { parse as parseJsonc } from "jsonc-parser";
import { migrateLegacyMcpRoot } from "../compile/mcp-servers.js";
import type { FsProvider } from "../fs-provider.js";
import type { HarnessResourceKind } from "../portability/types.js";
import { storeAppliesOn } from "../surfaces/types.js";
import type { ConfigStore, StoreFormatId, SurfaceDescriptor, SurfaceScope } from "../surfaces/types.js";
import type { McpServer } from "../types.js";
import { isRecord } from "../utils/is-record.js";
import type { InstructionsStoreValue, SkillStoreValue } from "../observe/read-store.js";

/**
 * Write executors: the mirror of observe/read-store.ts (AC-12, AC-13).
 *
 * Same posture as the read side, inverted where it matters:
 * - Pure planning. Nothing here mutates the filesystem — an executor returns
 *   the (path, before, after) triples the transaction engine will apply, so
 *   the caller can preview, diff, and gate on them first.
 * - Never a dead cell: a kind or format with no writer returns
 *   `{supported: false, reason}` so the UI can still offer the CLI and
 *   agent-prompt actions, rather than throwing.
 * - Tier-one only this milestone: mcp-server, skill, instructions. `plugin`
 *   waits for M3's broker.
 */

/** One resource-level edit. `value: null` removes. */
export interface StoreEdit {
  kind: HarnessResourceKind;
  name: string;
  value: unknown | null;
}

/** A file the transaction engine should write, with its verified preimage. */
export interface PlannedFileChange {
  /** Absolute path — the caller rebases it onto a transaction root. */
  path: string;
  before: string | null;
  after: string | null;
}

export type StoreWritePlan =
  | { supported: true; changes: PlannedFileChange[] }
  | { supported: false; reason: string };

/** The marker identity cross-surface instruction syncs own. */
const MARKER_NAME = "sync";

const TIER_ONE: ReadonlySet<HarnessResourceKind> = new Set([
  "mcp-server",
  "skill",
  "instructions",
]);

function unsupported(reason: string): StoreWritePlan {
  return { supported: false, reason };
}

/** Read a store's current bytes, or null when it does not exist yet. */
async function readBefore(fs: FsProvider, path: string): Promise<string | null> {
  if (!(await fs.exists(path))) return null;
  try {
    return await fs.readFile(path);
  } catch {
    return null;
  }
}

function serializeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** Reject a name that would escape its directory or collide with a path. */
function isSafeSegment(name: string): boolean {
  return name.length > 0 && !name.includes("/") && !name.includes("\\") && name !== "." && name !== "..";
}

// ── json-mcpservers ─────────────────────────────────────────────

const DEFAULT_ROOT_KEY = "mcpServers";

async function writeJsonMcpServers(
  fs: FsProvider,
  store: ConfigStore,
  path: string,
  edit: StoreEdit,
): Promise<StoreWritePlan> {
  const before = await readBefore(fs, path);
  let doc: unknown = {};
  if (before !== null && before.trim().length > 0) {
    try {
      doc = JSON.parse(before);
    } catch (error) {
      // Refuse rather than clobber: the user's file parses for them even if
      // not for us, and overwriting it would lose real configuration.
      return unsupported(
        `${path} is not valid JSON (${parseErrorMessage(error)}) — fix it before syncing into it.`,
      );
    }
  }
  if (!isRecord(doc)) return unsupported(`${path} is not a JSON object.`);

  const rootKey = store.shape?.rootKey ?? DEFAULT_ROOT_KEY;
  doc = migrateLegacyMcpRoot(doc as Record<string, unknown>, rootKey).doc;
  const existing = (doc as Record<string, unknown>)[rootKey];
  const servers = isRecord(existing) ? { ...existing } : {};
  if (edit.value === null) delete servers[edit.name];
  // The portable shape keys transport as `transport`; the native file keys it
  // as `type`. Writing the portable value verbatim would leak an internal
  // field into the user's config. The entry merges onto the one already there,
  // so fields harness-kit does not model (oauth, tools, autoApprove) survive.
  else {
    const current = servers[edit.name];
    try {
      servers[edit.name] = toMcpDialect(
        edit.value as McpServer,
        dialectFromShape(store.shape),
        isRecord(current) ? current : undefined,
      );
    } catch (error) {
      if (error instanceof UnsupportedTransportError) return unsupported(error.message);
      throw error;
    }
  }

  return {
    supported: true,
    changes: [{ path, before, after: serializeJson({ ...(doc as Record<string, unknown>), [rootKey]: servers }) }],
  };
}

/**
 * Of several files a harness reads as one config, the one an edit belongs in:
 * the only one that exists, `candidates[0]` when none does. `conflict` lists
 * the files when more than one exists, because an edit would land in an
 * arbitrary one. Shared by OpenCode and every store with `siblingPaths`.
 */
async function pickExistingConfig(
  fs: FsProvider,
  candidates: string[],
): Promise<{ path: string } | { conflict: string[] }> {
  const present: string[] = [];
  for (const candidate of candidates) if (await fs.exists(candidate)) present.push(candidate);
  if (present.length > 1) return { conflict: present };
  return { path: present[0] ?? candidates[0]! };
}

// ── mcp-config ──────────────────────────────────────────────────

const ENV_REFERENCE = /\$\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}/;

/** The first field of `server` holding a `${NAME}` reference (e.g. "env.API_KEY", "url"), or null. */
function findEnvReference(server: McpServer): string | null {
  const holds = (v: unknown): boolean => typeof v === "string" && ENV_REFERENCE.test(v);
  if (server.transport === "stdio") {
    if (holds(server.command)) return "command";
    const arg = (server.args ?? []).findIndex(holds);
    if (arg !== -1) return `args[${arg}]`;
    for (const [k, v] of Object.entries(server.env ?? {})) if (holds(v)) return `env.${k}`;
    return null;
  }
  if (holds(server.url)) return "url";
  for (const [k, v] of Object.entries(server.headers ?? {})) if (holds(v)) return `headers.${k}`;
  return null;
}

async function writeMcpConfig(
  fs: FsProvider,
  store: ConfigStore,
  requestedPath: string,
  edit: StoreEdit,
): Promise<StoreWritePlan> {
  let path = requestedPath;
  if (store.writable === false) {
    return unsupported(`${path} is read-only in harness-kit (legacy location)`);
  }
  if (store.siblingPaths && requestedPath.endsWith(store.path)) {
    const root = requestedPath.slice(0, requestedPath.length - store.path.length);
    const picked = await pickExistingConfig(fs, [requestedPath, ...store.siblingPaths.map((s) => `${root}${s}`)]);
    if ("conflict" in picked) {
      return unsupported(
        `both ${picked.conflict.join(" and ")} exist — the harness reads them as one config, so harness-kit will not guess which to edit. Remove or merge one.`,
      );
    }
    path = picked.path;
  }
  const dialect = store.mcp;
  if (!dialect) return unsupported(`${path}: the store declares no mcp dialect.`);
  const syntax = store.syntax ?? "json";
  const before = await readBefore(fs, path);
  const text = before ?? "";

  let entry: Record<string, unknown> | null = null;
  if (edit.value !== null) {
    const { entries, error } = readMcpMap(text, syntax, dialect.root);
    if (error !== undefined) {
      return unsupported(`${path} is not valid ${syntax} (${error}) — fix it before syncing into it.`);
    }
    const current = entries[edit.name];
    if (isRecord(current) && isNonServerEntry(current, dialect)) {
      return unsupported(`${path}: '${edit.name}' is a built-in extension, not an MCP server — harness-kit will not replace it.`);
    }
    if (dialect.envRef === "none") {
      const at = findEnvReference(edit.value as McpServer);
      if (at !== null) {
        return unsupported(
          `${path}: this harness expands no environment references, and '${at}' holds a \${NAME} reference that would be written literally — set a literal value or remove the reference.`,
        );
      }
    }
    try {
      entry = toMcpDialect(edit.value as McpServer, dialect, isRecord(current) ? current : undefined, undefined, edit.name);
    } catch (error) {
      if (error instanceof UnsupportedTransportError) return unsupported(error.message);
      throw error;
    }
  }
  try {
    const after = writeMcpEntry(text, syntax, dialect.root, edit.name, entry);
    return { supported: true, changes: after === text ? [] : [{ path, before, after }] };
  } catch (error) {
    if (error instanceof McpFileParseError) return unsupported(`${path}: ${error.message}`);
    throw error;
  }
}

// ── toml-codex ──────────────────────────────────────────────────

async function writeTomlCodex(
  fs: FsProvider,
  _store: ConfigStore,
  path: string,
  edit: StoreEdit,
): Promise<StoreWritePlan> {
  const before = await readBefore(fs, path);
  try {
    const after = writeCodexMcp(
      before ?? "",
      edit.value === null
        ? { remove: edit.name }
        : { upsert: { name: edit.name, value: edit.value as CodexMcpValue } },
    );
    return { supported: true, changes: [{ path, before, after }] };
  } catch (error) {
    return unsupported(error instanceof Error ? error.message : String(error));
  }
}

// ── json-opencode ───────────────────────────────────────────────

async function writeJsonOpencode(
  fs: FsProvider,
  _store: ConfigStore,
  requestedPath: string,
  edit: StoreEdit,
): Promise<StoreWritePlan> {
  let path = requestedPath;
  // OpenCode reads `opencode.json` or `opencode.jsonc`. Write the one that
  // exists; with both present the edit would land in an arbitrary one, so refuse.
  const names = ["opencode.json", "opencode.jsonc"];
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const dir = path.slice(0, slash + 1);
  if (names.includes(path.slice(slash + 1))) {
    const [jsonPath, jsoncPath] = names.map((n) => `${dir}${n}`) as [string, string];
    const picked = await pickExistingConfig(fs, [path, ...[jsonPath, jsoncPath].filter((p) => p !== path)]);
    if ("conflict" in picked) {
      return unsupported(
        `both ${jsonPath} and ${jsoncPath} exist — OpenCode merges them, so harness-kit will not guess which to edit. Remove or merge one.`,
      );
    }
    path = picked.path;
  }
  const before = await readBefore(fs, path);
  const text = before ?? "";
  const parsed = parseOpencodeDocument(text);
  if (parsed.error !== undefined) {
    return unsupported(`${path} is not valid JSON (${parsed.error}) — fix it before syncing into it.`);
  }
  if (!isRecord(parsed.doc)) return unsupported(`${path} is not a JSON object.`);

  // C5: a file already holding V1 entries stays V1; anything else gets V2.
  const dialect = opencodeDialectFor(detectOpencodeShape(parsed.doc));
  const existing = readMcpMap(text, "jsonc", dialect.root).entries[edit.name];

  let entry: Record<string, unknown> | null = null;
  if (edit.value !== null) {
    try {
      entry = toMcpDialect(
        edit.value as McpServer,
        dialect,
        isRecord(existing) ? existing : undefined,
        "OpenCode",
      );
    } catch (error) {
      if (error instanceof UnsupportedTransportError) return unsupported(error.message);
      throw error;
    }
  }
  try {
    const after = writeMcpEntry(text, "jsonc", dialect.root, edit.name, entry);
    return { supported: true, changes: after === text ? [] : [{ path, before, after }] };
  } catch (error) {
    if (error instanceof McpFileParseError) return unsupported(`${path}: ${error.message}`);
    throw error;
  }
}

// ── skills-dir ──────────────────────────────────────────────────

async function writeSkillsDir(
  fs: FsProvider,
  _store: ConfigStore,
  directoryPath: string,
  edit: StoreEdit,
): Promise<StoreWritePlan> {
  if (!isSafeSegment(edit.name)) {
    return unsupported(`'${edit.name}' is not a usable skill directory name.`);
  }
  const path = fs.joinPath(directoryPath, edit.name, "SKILL.md");
  const before = await readBefore(fs, path);
  if (edit.value === null) return { supported: true, changes: [{ path, before, after: null }] };

  const value = edit.value as Partial<SkillStoreValue>;
  if (typeof value.content !== "string") {
    return unsupported(`skill '${edit.name}' has no SKILL.md content to write.`);
  }
  return { supported: true, changes: [{ path, before, after: value.content }] };
}

// ── markdown-instructions ───────────────────────────────────────

async function writeMarkdownInstructions(
  fs: FsProvider,
  store: ConfigStore,
  path: string,
  edit: StoreEdit,
): Promise<StoreWritePlan> {
  // A directory store holds one file per instruction; a single-file store is
  // shared with the user's own prose, so it gets a marker block (AC-30).
  if (store.shape?.directory) {
    if (!isSafeSegment(edit.name)) {
      return unsupported(`'${edit.name}' is not a usable instruction file name.`);
    }
    const filePath = fs.joinPath(path, `${edit.name}.md`);
    const before = await readBefore(fs, filePath);
    if (edit.value === null) {
      return { supported: true, changes: [{ path: filePath, before, after: null }] };
    }
    const value = edit.value as Partial<InstructionsStoreValue>;
    if (typeof value.content !== "string") {
      return unsupported(`instructions '${edit.name}' have no content to write.`);
    }
    return { supported: true, changes: [{ path: filePath, before, after: value.content }] };
  }

  const before = await readBefore(fs, path);
  const current = before ?? "";
  // One block per file, named for the scope rather than the source file, so a
  // copy from CLAUDE.md into AGENTS.md and back addresses the same block.
  const slot = `${store.scope}-instructions`;
  if (edit.value === null) {
    // Blocks an older build wrote under the source file's name still count.
    const removeSlot = findMarkerBlock(current, MARKER_NAME, slot) ? slot : edit.name;
    if (!findMarkerBlock(current, MARKER_NAME, removeSlot)) {
      return { supported: true, changes: [] };
    }
    // Exact marker match, not startsWith: removing "api" was stripping the
    // markers off "api-extra", turning managed content into unmanaged prose
    // and making the next sync append a duplicate block.
    const beginTag = `<!-- BEGIN harness:${MARKER_NAME}:${removeSlot} -->`;
    const endTag = `<!-- END harness:${MARKER_NAME}:${removeSlot} -->`;
    const lines = current.split("\n");
    const begin = lines.findIndex((line) => line.trim() === beginTag);
    const end = lines.findIndex((line, index) => index > begin && line.trim() === endTag);
    const after =
      begin === -1 || end === -1
        ? current
        : [...lines.slice(0, begin), ...lines.slice(end + 1)].join("\n").replace(/\n{3,}/g, "\n\n");
    return { supported: true, changes: [{ path, before, after }] };
  }

  const value = edit.value as Partial<InstructionsStoreValue>;
  if (typeof value.content !== "string") {
    return unsupported(`instructions '${edit.name}' have no content to write.`);
  }
  // The source may itself carry a block (it was a copy target once); copy what
  // the block holds, never the markers, so blocks do not nest.
  const content = syncedInstructionsContent(value.content);
  const existingBlock = findAnySyncBlock(current);
  let after: string;
  if (existingBlock) {
    // Replace the block in place, moving a legacy-named one onto the scope slot.
    const lines = current.split("\n");
    after = [
      ...lines.slice(0, existingBlock.startLine),
      buildMarkerBlock(MARKER_NAME, slot, content),
      ...lines.slice(existingBlock.endLine + 1),
    ].join("\n");
  } else {
    after = appendMarkerBlock(current, MARKER_NAME, slot, content);
  }
  return { supported: true, changes: [{ path, before, after }] };
}

// ── dispatch ────────────────────────────────────────────────────

type StoreWriter = (
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
  edit: StoreEdit,
) => Promise<StoreWritePlan>;

/**
 * Exhaustive writer table: adding a StoreFormatId without a writer fails to
 * compile. `null` means the format has no write side this milestone —
 * json-generic holds permissions, which is not a tier-one kind.
 *
 * The two plugin formats are `null` by design, not by omission. Installing a
 * plugin is not a config-store write: it shells out to the surface's own
 * installer, or unpacks an artifact into surface-native locations. Editing
 * `installed_plugins.json` or a `[plugins."x@y"]` table directly would leave
 * the surface's cache and the record disagreeing. That work is the M3
 * PluginBroker (AC-18/AC-19), which goes through ProcessRunner instead.
 */
const WRITERS: Record<StoreFormatId, StoreWriter | null> = {
  "json-mcpservers": writeJsonMcpServers,
  "mcp-config": writeMcpConfig,
  "json-generic": null,
  "skills-dir": writeSkillsDir,
  "markdown-instructions": writeMarkdownInstructions,
  "toml-codex": writeTomlCodex,
  "json-opencode": writeJsonOpencode,
  "json-claude-plugins": null,
  "toml-codex-plugins": null,
  "dir-copilot-plugins": null,
  "json-hooks": null,
  "toml-hooks": null,
  "subagents-dir": null,
};

/**
 * Why this kind cannot be written directly, or null if it can.
 *
 * Hoisted out of planStoreWrite so callers can ask BEFORE resolving a target
 * store: whether a plugin goes through the surface's installer does not
 * depend on which file that surface keeps its install list in, and a caller
 * that checked the store first would report a store-shaped reason for a
 * kind-shaped fact.
 */
export function unsupportedKindReason(kind: HarnessResourceKind): string | null {
  if (TIER_ONE.has(kind)) return null;
  // Plugins get their own wording: a direct write is not a missing feature
  // here, it is the wrong mechanism. Editing the surface's install record by
  // hand would leave its cache and that record disagreeing.
  if (kind === "plugin") {
    return (
      "plugins are installed through the surface's own installer, not by editing its config — " +
      "use the CLI command or agent prompt for this cell."
    );
  }
  return `'${kind}' has no direct-write path yet — use the CLI command or agent prompt for this cell.`;
}

/**
 * Whether this build can write a store of the given format.
 *
 * The home write allowlist (surfaces/write-scope.ts) is derived through this
 * predicate rather than from every declared store, so adding a READ-ONLY
 * store to the registry — plugin enumeration, say — cannot silently widen
 * what a user-scope apply is permitted to touch. Adding a format without a
 * writer narrows the allowlist; it never widens it.
 */
export function isWritableFormat(formatId: StoreFormatId): boolean {
  return lookupWriter(formatId) !== null;
}

/**
 * Whether harness-kit may write this store: its format has a writer and the
 * descriptor has not declared it read-only (`writable: false`, e.g. Copilot
 * CLI's shared MCP file seen from the VS Code surface).
 */
export function isWritableStore(store: ConfigStore): boolean {
  return store.writable !== false && isWritableFormat(store.formatId);
}

/**
 * Resolve a format's writer, or null when this build has none.
 *
 * `hasOwnProperty` rather than a bare index: an unknown formatId must fail
 * CLOSED. A bare lookup returns `undefined` for an unrecognized id, and
 * `undefined !== null` would report it as writable — the exact inversion of
 * the invariant above. Worse, ids like `toString` or `constructor` resolve to
 * Object.prototype members, which are functions. `definitions/bundle.ts`
 * deliberately treats `formatId` as an open runtime set so a bundle naming a
 * newer format degrades instead of being rejected, so unrecognized ids are a
 * designed-for input here, not a theoretical one.
 */
function lookupWriter(formatId: string): StoreWriter | null {
  if (!Object.prototype.hasOwnProperty.call(WRITERS, formatId)) return null;
  const writer = (WRITERS as Record<string, StoreWriter | null>)[formatId];
  return typeof writer === "function" ? writer : null;
}

/**
 * Plan the file changes that realize one resource-level edit against one
 * config store. Returns `supported: false` — never throws — when the kind or
 * format has no write path, so the caller can still offer its other actions.
 */
export async function planStoreWrite(
  fs: FsProvider,
  store: ConfigStore,
  absolutePath: string,
  edit: StoreEdit,
): Promise<StoreWritePlan> {
  const kindReason = unsupportedKindReason(edit.kind);
  if (kindReason !== null) return unsupported(kindReason);
  if (store.writable === false && store.formatId !== "mcp-config") {
    return unsupported(`${absolutePath} is read-only in harness-kit`);
  }
  const writer = lookupWriter(store.formatId);
  if (!writer) {
    return unsupported(
      `formatId '${store.formatId}' has no writer — use the CLI command or agent prompt for this cell.`,
    );
  }
  return writer(fs, store, absolutePath, edit);
}

/**
 * Whether a store's `writeWhen` condition holds. A store without one always
 * qualifies. The condition file is read as JSONC (VS Code settings allow
 * comments and trailing commas); a missing, unreadable or unparseable file,
 * or a missing key, means the condition does not hold. Only user-scope
 * condition files are supported: the signature carries no project root.
 */
async function writeWhenHolds(
  store: ConfigStore,
  fs: FsProvider,
  homeRoot: string,
  platform: "darwin" | "win32" | "linux",
): Promise<boolean> {
  const when = store.writeWhen;
  if (when === undefined) return true;
  if (when.scope !== "user") return false;
  const path = fs.joinPath(homeRoot, when.pathByPlatform?.[platform] ?? when.file);
  const text = await readBefore(fs, path);
  if (text === null) return false;
  const doc = parseJsonc(text, [], { allowTrailingComma: true });
  let node: unknown = doc;
  for (const segment of when.jsonPath) {
    if (!isRecord(node)) return false;
    node = node[segment];
  }
  return node === when.equals;
}

/**
 * The single place that picks a write target for (surface, kind, scope):
 * among the surface's writable stores of that kind and scope, in declaration
 * order, the first whose `writeWhen` is absent or satisfied. Null when none
 * qualifies. `platform` selects `pathByPlatform` entries (default darwin;
 * core never reads the host platform).
 */
export async function resolveWriteStore(
  surface: SurfaceDescriptor,
  kind: HarnessResourceKind,
  scope: SurfaceScope,
  fs: FsProvider,
  homeRoot: string,
  platform: "darwin" | "win32" | "linux" = "darwin",
): Promise<ConfigStore | null> {
  for (const store of surface.stores) {
    if (store.kind !== kind || store.scope !== scope) continue;
    if (!isWritableStore(store)) continue;
    if (!storeAppliesOn(store, platform)) continue;
    if (await writeWhenHolds(store, fs, homeRoot, platform)) return store;
  }
  return null;
}
