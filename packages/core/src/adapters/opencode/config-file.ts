import type { FsProvider } from "../../fs-provider.js";
import type { FileAction, HarnessConfig, McpServer } from "../../types.js";
import { readJsonOrDefault } from "../../utils/read-json.js";
import type { OpenCodeConfigFile, OpenCodeMcpEntry } from "./types.js";
import { buildOpenCodePermission } from "./permissions.js";
import { assertNoSecretPlaceholder } from "../../compile/mcp-servers.js";
import { detectOpencodeShape } from "../../codecs/json-opencode.js";
import { OPENCODE_V2_DIALECT, UnsupportedTransportError, toDialect } from "../../surfaces/mcp-dialects.js";

const OPENCODE_CONFIG_FILE = "opencode.json";

/** Portable McpServer -> OpenCode's native entry shape (identical in V1 and V2).
 *  Shared with the write path (write/write-store.ts) so both emit identical
 *  JSON. Throws UnsupportedTransportError for a transport OpenCode cannot run. */
export function translateServer(server: McpServer, existing?: Record<string, unknown>): OpenCodeMcpEntry {
  return toDialect(server, OPENCODE_V2_DIALECT, existing, "OpenCode") as unknown as OpenCodeMcpEntry;
}

/**
 * Emits (or merges into) opencode.json in ONE write covering both the `mcp`
 * and `permission` keys — OpenCode's mcp and permissions surfaces live in
 * the same native config file, so unlike claude-code/cursor/copilot (which
 * each write mcp and permissions to separate files), this adapter must merge
 * both domains into a single FileAction rather than two competing writes to
 * the same path.
 *
 * Existing unrelated top-level keys are preserved. Reconciled MCP names and
 * permission globs replace their owned counterparts after conflicts have
 * been resolved by the portability engine.
 */
export async function compileOpenCodeConfigFile(
  config: HarnessConfig,
  fs: FsProvider,
): Promise<{ file: FileAction | null; warnings: string[] }> {
  const mcpServers = config["mcp-servers"];
  const perms = config.permissions;
  const permission = perms ? buildOpenCodePermission(perms) : null;

  if ((!mcpServers || Object.keys(mcpServers).length === 0) && !permission) {
    return { file: null, warnings: [] };
  }

  const warnings: string[] = [];
  if (perms?.paths || perms?.network) {
    warnings.push(
      "opencode: permissions.paths and permissions.network have no OpenCode equivalent (no path/network allowlist support) — not exported to opencode.json. See AGENTS.md instructions for a human-readable summary instead.",
    );
  }

  const cwd = fs.cwd();
  const fullPath = fs.joinPath(cwd, OPENCODE_CONFIG_FILE);
  const { data: existing, existed } = await readJsonOrDefault<OpenCodeConfigFile>(fs, fullPath, {});

  const output: OpenCodeConfigFile = { ...existing };
  if (!output.$schema) output.$schema = "https://opencode.ai/config.json";

  let mcpCount = 0;
  if (mcpServers && Object.keys(mcpServers).length > 0) {
    // C5: V2 (`mcp.servers`) unless the file already holds V1 entries.
    const shape = detectOpencodeShape(existing);
    const existingMcp = (existing.mcp ?? {}) as Record<string, unknown>;
    const v1 = shape === "v1";
    const existingServers = (v1 ? existingMcp : (existingMcp.servers ?? {})) as Record<string, unknown>;
    const mergedServers: Record<string, unknown> = { ...existingServers };
    for (const [name, server] of Object.entries(mcpServers)) {
      assertNoSecretPlaceholder(name, server);
      if (name in existingServers) {
        warnings.push(
          `${OPENCODE_CONFIG_FILE} already defines mcp server '${name}'. The reconciled harness definition will replace it.`,
        );
      }
      try {
        mergedServers[name] = translateServer(server);
      } catch (error) {
        if (error instanceof UnsupportedTransportError) {
          warnings.push(`opencode: ${error.message} Server '${name}' was not exported.`);
          continue;
        }
        throw error;
      }
      mcpCount++;
    }
    output.mcp = (v1 ? mergedServers : { ...existingMcp, servers: mergedServers }) as OpenCodeConfigFile["mcp"];
  }

  let bashCount = 0;
  if (permission?.bash && typeof permission.bash === "object") {
    const existingPermission = existing.permission ?? {};
    const existingBash =
      typeof existingPermission.bash === "object" ? existingPermission.bash : {};
    const mergedBash = { ...existingBash };
    for (const [glob, verdict] of Object.entries(permission.bash)) {
      if (glob in existingBash) {
        warnings.push(`${OPENCODE_CONFIG_FILE} already defines permission '${glob}'. The reconciled harness verdict will replace it.`);
      }
      mergedBash[glob] = verdict;
      bashCount++;
    }
    output.permission = { ...existingPermission, bash: mergedBash };
  }

  const file: FileAction = {
    path: OPENCODE_CONFIG_FILE,
    content: JSON.stringify(output, null, 2) + "\n",
    action: existed ? "update" : "create",
    platform: "opencode",
    slot: "mcp-permissions",
    linesAdded: mcpCount + bashCount,
  };

  return { file, warnings };
}
