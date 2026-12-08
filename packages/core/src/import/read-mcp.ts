import type { FsProvider } from "../fs-provider.js";
import type { AdapterId } from "../adapters/adapter.js";
import { migrateLegacyMcpRoot } from "../compile/mcp-servers.js";
import { getTarget } from "../compile/targets.js";
import type { McpServer, SurfaceId } from "../types.js";
import type { EnvRefDialect } from "../compile/env-refs.js";
import { CLAUDE_DIALECT, fromDialect as fromMcpDialect } from "../surfaces/mcp-dialects.js";
import { readJsonOrDefault } from "../utils/read-json.js";
import type { ImportedMcpServers, Provenance } from "./types.js";

export interface McpJsonEntry {
  type?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

/**
 * Reverses `translateServer()` in compile/mcp-servers.ts. Returns null for an
 * entry that doesn't have enough structure to be a valid McpServer (missing
 * command for stdio, missing url for network) — callers record these as
 * skipped-with-reason rather than silently dropping them.
 *
 * A thin wrapper over `fromDialect` with the Claude dialect; exported for
 * the read-side store executors (observe/read-store.ts).
 */
export function reverseTranslateServer(
  entry: McpJsonEntry,
  dialect: EnvRefDialect = "plain",
): McpServer | null {
  return fromMcpDialect(entry as Record<string, unknown>, { ...CLAUDE_DIALECT, envRef: dialect });
}

/** Root key and env-ref dialect for a compile target's MCP file, from target metadata. */
export function mcpReadOptions(target: SurfaceId): { rootKey?: string; envRefDialect?: EnvRefDialect } {
  const t = getTarget(target);
  return {
    ...(t.mcpRootKey ? { rootKey: t.mcpRootKey } : {}),
    ...(t.envRefDialect ? { envRefDialect: t.envRefDialect } : {}),
  };
}

/**
 * Read an MCP config JSON file (`.mcp.json`, `.cursor/mcp.json`,
 * `.vscode/mcp.json`, etc.) in the `{ mcpServers: { name: {...} } }` shape
 * that compileMcpServers() writes, and reverse it into ImportedMcpServers
 * with per-server provenance.
 *
 * Returns null if the file doesn't exist, isn't valid JSON, or has no
 * `mcpServers` object. Entries that fail to reverse-translate are reported
 * via the `skipped` array rather than silently dropped.
 */
export async function readMcpConfigFile(
  fs: FsProvider,
  relPath: string,
  adapter: AdapterId,
  options: { rootKey?: string; envRefDialect?: EnvRefDialect } = {},
): Promise<{ imported: ImportedMcpServers | null; skipped: Array<{ file: string; reason: string }> }> {
  const fullPath = fs.joinPath(fs.cwd(), relPath);
  const { data, existed } = await readJsonOrDefault<Record<string, unknown>>(fs, fullPath, {});
  const skipped: Array<{ file: string; reason: string }> = [];

  if (!existed) {
    return { imported: null, skipped };
  }

  const rootKey = options.rootKey ?? "mcpServers";
  // Older harness-kit wrote `mcpServers` into files whose root key is
  // `servers`; read leftovers too (the root key wins) so nothing vanishes.
  const mcpServers = migrateLegacyMcpRoot(data, rootKey).doc[rootKey] as Record<string, McpJsonEntry> | undefined;
  if (!mcpServers || Object.keys(mcpServers).length === 0) {
    return { imported: null, skipped };
  }

  const servers: Record<string, Provenance<McpServer>> = {};

  for (const [name, entry] of Object.entries(mcpServers)) {
    const reversed = reverseTranslateServer(entry, options.envRefDialect);
    if (!reversed) {
      skipped.push({
        file: relPath,
        reason: `mcp server '${name}' has an unrecognized or incomplete shape (type: ${entry.type ?? "stdio"}) — skipped, not imported.`,
      });
      continue;
    }
    servers[name] = { value: reversed, source: { adapter, file: relPath } };
  }

  if (Object.keys(servers).length === 0) {
    return { imported: null, skipped };
  }

  return { imported: { servers }, skipped };
}
