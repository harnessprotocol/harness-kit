import type { FsProvider } from "../fs-provider.js";
import type {
  FileAction,
  HarnessConfig,
  McpServer,
  SurfaceId,
} from "../types.js";
import { isRecord } from "../utils/is-record.js";
import { detectOpencodeShape, opencodeDialectFor, parseOpencodeDocument } from "../codecs/json-opencode.js";
import { readMcpMap } from "../codecs/mcp-file.js";
import { isWritableStore, planStoreWrite, resolveWriteStore } from "../write/write-store.js";
import { getSurface } from "../surfaces/registry.js";
import type { ConfigStore } from "../surfaces/types.js";
import { getTarget } from "./targets.js";
import type { EnvRefDialect } from "./env-refs.js";
import { CLAUDE_DIALECT, toDialect as toMcpDialect } from "../surfaces/mcp-dialects.js";
import { SECRET_PLACEHOLDER } from "../observe/normalize.js";

export interface McpJsonEntry {
  type: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

/**
 * Portable McpServer -> the native `mcpServers` JSON entry shape, which keys
 * transport as `type`. Shared with the M2 write path (write/write-store.ts)
 * so a synced server is byte-identical to a compiled one — writing the
 * portable shape verbatim would emit our internal `transport` key into the
 * user's config.
 */
export function translateServer(server: McpServer, dialect: EnvRefDialect = "plain"): McpJsonEntry {
  return toMcpDialect(server, { ...CLAUDE_DIALECT, envRef: dialect }) as unknown as McpJsonEntry;
}

/**
 * Refuse a server holding the inventory's `<secret>` placeholder in a value a
 * server reads. It is a stand-in for a hidden credential, not a credential:
 * emitting it would write a config that fails at connect time with no hint why.
 */
export function assertNoSecretPlaceholder(serverName: string, server: McpServer): void {
  const fields: Array<[string, string]> =
    server.transport === "stdio"
      ? [
          ...Object.entries(server.env ?? {}).map(([k, v]): [string, string] => [`env.${k}`, v]),
          ...(server.args ?? []).map((v, i): [string, string] => [`args[${i}]`, v]),
        ]
      : [
          ...Object.entries(server.headers ?? {}).map(([k, v]): [string, string] => [`headers.${k}`, v]),
          ["url", server.url],
        ];
  for (const [field, value] of fields) {
    if (typeof value === "string" && value.includes(SECRET_PLACEHOLDER)) {
      throw new Error(
        `MCP server '${serverName}': ${field} is the placeholder ${SECRET_PLACEHOLDER}, not a value. ` +
          `Set it to a \${NAME} reference or the real value in harness.yaml before compiling.`,
      );
    }
  }
}

/**
 * VS Code reads only `servers`; older harness-kit wrote `mcpServers` into
 * .vscode/mcp.json. For a target whose root key is not `mcpServers`, fold a
 * leftover top-level `mcpServers` object into the root key (an entry already
 * there wins) and drop the old key. Shared by compile and the Machine sync
 * write path so both emit the same bytes.
 */
export function migrateLegacyMcpRoot(
  doc: Record<string, unknown>,
  rootKey: string,
): { doc: Record<string, unknown>; moved: number } {
  const legacy = doc.mcpServers;
  if (rootKey === "mcpServers" || typeof legacy !== "object" || legacy === null || Array.isArray(legacy)) {
    return { doc, moved: 0 };
  }
  const { mcpServers: _drop, ...rest } = doc;
  const current = rest[rootKey];
  const currentMap =
    typeof current === "object" && current !== null && !Array.isArray(current)
      ? (current as Record<string, unknown>)
      : {};
  return {
    doc: { ...rest, [rootKey]: { ...(legacy as Record<string, unknown>), ...currentMap } },
    moved: Object.keys(legacy).length,
  };
}

/** Reads see the content already planned for a path; everything else falls through. */
export function planningOverlay(fs: FsProvider, pending: Map<string, string>): FsProvider {
  const overlay = Object.create(fs) as FsProvider;
  overlay.readFile = async (path) => (pending.has(path) ? pending.get(path)! : fs.readFile(path));
  overlay.exists = async (path) => pending.has(path) || fs.exists(path);
  return overlay;
}

/** Names of the servers a store's file already holds (empty when it is missing or unreadable). */
function existingServerNames(store: ConfigStore, text: string): { names: string[]; moved: number } {
  try {
    if (store.formatId === "json-mcpservers") {
      const rootKey = store.shape?.rootKey ?? "mcpServers";
      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed)) return { names: [], moved: 0 };
      const { doc, moved } = migrateLegacyMcpRoot(parsed, rootKey);
      const servers = doc[rootKey];
      return { names: isRecord(servers) ? Object.keys(servers) : [], moved };
    }
    if (store.formatId === "json-opencode") {
      const parsed = parseOpencodeDocument(text);
      if (parsed.error !== undefined || !isRecord(parsed.doc)) return { names: [], moved: 0 };
      const root = opencodeDialectFor(detectOpencodeShape(parsed.doc)).root;
      return { names: Object.keys(readMcpMap(text, "jsonc", root).entries), moved: 0 };
    }
    if (store.mcp) {
      return { names: Object.keys(readMcpMap(text, store.syntax ?? "json", store.mcp.root).entries), moved: 0 };
    }
  } catch {
    // An unreadable file is reported by the write plan below.
  }
  return { names: [], moved: 0 };
}

/**
 * Whether compile writes a project-scoped MCP file for this surface. The one
 * predicate the capability matrix and `compileMcpServers` agree on: a project
 * `mcp-server` store harness-kit can write, other than Codex's trust-gated
 * TOML (which stays global-only).
 */
export function hasProjectMcpStore(target: SurfaceId): boolean {
  return getSurface(target).stores.some(
    (s) =>
      s.kind === "mcp-server" &&
      s.scope === "project" &&
      isWritableStore(s) &&
      s.formatId !== "toml-codex",
  );
}

/**
 * The project MCP store compile writes for `target`. Without a platform the
 * caller cannot say where a gated store's condition file lives, so gated
 * stores are not taken (never a guessed darwin path).
 */
export async function resolveProjectMcpStore(
  target: SurfaceId,
  fs: FsProvider,
  home: string,
  platform?: "darwin" | "win32" | "linux",
): Promise<ConfigStore | null> {
  const surface = getSurface(target);
  if (platform !== undefined) return resolveWriteStore(surface, "mcp-server", "project", fs, home, platform);
  const ungated = { ...surface, stores: surface.stores.filter((s) => s.writeWhen === undefined) };
  return resolveWriteStore(ungated, "mcp-server", "project", fs, home, "darwin");
}

/**
 * A deprecated project file the tool may still load next to the one compile
 * writes (Copilot's `.vscode/mcp.json`): a server in both can start twice.
 */
async function deprecatedDuplicates(target: SurfaceId, fs: FsProvider, names: string[]): Promise<string[]> {
  const warnings: string[] = [];
  for (const store of getSurface(target).stores) {
    if (store.kind !== "mcp-server" || store.scope !== "project") continue;
    if (store.deprecatedAfter === undefined || store.writable !== false) continue;
    const path = fs.joinPath(fs.cwd(), store.path);
    if (!(await fs.exists(path))) continue;
    // VS Code allows comments in this file, so read it as JSONC.
    const root = store.mcp?.root ?? [store.shape?.rootKey ?? "mcpServers"];
    const entries = readMcpMap(await fs.readFile(path), "jsonc", root).entries;
    const defined = names.filter((name) => Object.prototype.hasOwnProperty.call(entries, name));
    if (defined.length === 0) continue;
    warnings.push(
      `${getTarget(target).label}: ${store.path} is deprecated and still defines ${defined.map((n) => `'${n}'`).join(", ")}. Remove ${defined.length === 1 ? "it" : "them"} there so the server does not load twice.`,
    );
  }
  return warnings;
}

/**
 * Write each surface's project MCP servers through that surface's own store
 * and dialect (the same writers Machine sync uses), so a compiled entry is
 * byte-identical to a synced one and fields the user added by hand survive.
 * A server the surface cannot take (unsupported transport, `${NAME}` where
 * the harness expands none, an unreadable file) becomes a warning for that
 * server; the rest of the run continues.
 */
export async function compileMcpServers(
  config: HarnessConfig,
  targets: SurfaceId[],
  fs: FsProvider,
  platform?: "darwin" | "win32" | "linux",
): Promise<{ files: FileAction[]; warnings: string[] }> {
  const mcpServers = config["mcp-servers"];
  if (!mcpServers || Object.keys(mcpServers).length === 0) {
    return { files: [], warnings: [] };
  }

  const cwd = fs.cwd();
  const files: FileAction[] = [];
  const warnings: string[] = [];

  for (const [name, server] of Object.entries(mcpServers)) {
    assertNoSecretPlaceholder(name, server);
  }

  const home = await fs.homedir();

  for (const target of targets) {
    const integration = getTarget(target);
    const store = await resolveProjectMcpStore(target, fs, home, platform);
    // Codex keeps project MCP in a trust-gated TOML file; compile does not write it.
    if (!store || store.formatId === "toml-codex") {
      // Tool uses global MCP config (e.g. Windsurf) — skip project-level write
      warnings.push(`${integration.label}: MCP config is global-only, skipping project-level write`);
      continue;
    }
    const fullPath = fs.joinPath(cwd, store.path);
    const relative = (path: string) => (path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path);

    const originalText = (await fs.exists(fullPath)) ? await fs.readFile(fullPath) : "";
    const { names: existingNames, moved } = existingServerNames(store, originalText);
    if (moved > 0) {
      warnings.push(
        `Moved ${moved} server(s) from "mcpServers" to "${store.shape?.rootKey ?? "mcpServers"}" in ${store.path} (VS Code reads only "${store.shape?.rootKey ?? "mcpServers"}").`,
      );
    }

    warnings.push(...(await deprecatedDuplicates(target, fs, Object.keys(mcpServers))));

    const pending = new Map<string, string>();
    const before = new Map<string, string | null>();
    const planFs = planningOverlay(fs, pending);
    let serverCount = 0;

    for (const [name, server] of Object.entries(mcpServers)) {
      const plan = await planStoreWrite(planFs, store, fullPath, { kind: "mcp-server", name, value: server });
      if (!plan.supported) {
        warnings.push(`${integration.label}: skipped MCP server '${name}': ${plan.reason}`);
        continue;
      }
      if (existingNames.includes(name) && plan.changes.some(change => change.after !== change.before)) {
        warnings.push(
          `${store.path} already defines server '${name}'. The reconciled harness definition will replace it.`,
        );
      }
      for (const change of plan.changes) {
        if (!before.has(change.path)) before.set(change.path, change.before);
        if (change.after !== null) pending.set(change.path, change.after);
      }
      serverCount++;
    }

    for (const [path, content] of pending) {
      const created = before.get(path) === null;
      files.push({
        path: relative(path),
        // A new file ends in a newline; the entry writer leaves none on JSONC.
        content: created && !content.endsWith("\n") ? `${content}\n` : content,
        action: created ? "create" : "update",
        platform: target,
        slot: "mcp-servers",
        linesAdded: serverCount,
      });
    }
  }

  return { files, warnings };
}
