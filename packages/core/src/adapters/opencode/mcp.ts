import type { FsProvider } from "../../fs-provider.js";
import type { McpServer } from "../../types.js";
import { readOpenCodeMcpConfig } from "../../codecs/json-opencode.js";
import type { ImportedMcpServers, Provenance } from "../../import/types.js";
import type { OpenCodeMcpEntry } from "./types.js";

export type { OpenCodeConfigFile, OpenCodeMcpEntry, OpenCodeLocalMcpEntry, OpenCodeRemoteMcpEntry } from "./types.js";

/**
 * Reverses the emit-side translateServer() in ./config-file.ts. Returns null
 * for entries lacking enough structure to round-trip (mirrors
 * readMcpConfigFile's reverseTranslateServer contract) — callers record
 * these as skipped-with-reason.
 *
 * Exported for reuse by the json-opencode codec (codecs/json-opencode.ts) so
 * the read-side store executors translate entries identically.
 */
export function reverseTranslateServer(entry: OpenCodeMcpEntry): McpServer | null {
  if (entry.type === "local") {
    if (!entry.command || entry.command.length === 0) return null;
    const [command, ...args] = entry.command;
    const server: McpServer = {
      transport: "stdio",
      command,
      ...(args.length > 0 ? { args } : {}),
      ...(entry.environment ? { env: entry.environment } : {}),
    };
    return server;
  }
  if (entry.type === "remote") {
    if (!entry.url) return null;
    const server: McpServer = {
      transport: "http",
      url: entry.url,
      ...(entry.headers ? { headers: entry.headers } : {}),
    };
    return server;
  }
  return null;
}

const OPENCODE_CONFIG_FILES = ["opencode.json", "opencode.jsonc"];

/**
 * Reverse: opencode.json's (or opencode.jsonc's) `mcp` key, V1 or V2 shape →
 * ImportedMcpServers. Mirrors readMcpConfigFile()'s contract exactly but
 * against the OpenCode-native shape (translate/reverse pair with
 * ./config-file.ts's emit side), not the generic mcpServers shape.
 */
export async function readOpenCodeMcp(
  fs: FsProvider,
  adapter: "opencode",
): Promise<{ imported: ImportedMcpServers | null; skipped: Array<{ file: string; reason: string }> }> {
  const cwd = fs.cwd();
  const skipped: Array<{ file: string; reason: string }> = [];

  let file: string | null = null;
  let content = "";
  for (const candidate of OPENCODE_CONFIG_FILES) {
    const fullPath = fs.joinPath(cwd, candidate);
    if (await fs.exists(fullPath)) {
      file = candidate;
      content = await fs.readFile(fullPath);
      break;
    }
  }
  if (file === null) return { imported: null, skipped };

  const result = readOpenCodeMcpConfig(content);
  for (const { reason } of result.skipped) skipped.push({ file, reason });

  const servers: Record<string, Provenance<McpServer>> = {};
  for (const { name, value } of result.entries) {
    // `enabled: false` is observation metadata, not part of the portable server.
    const { enabled: _enabled, ...server } = value;
    servers[name] = { value: server, source: { adapter, file } };
  }

  if (Object.keys(servers).length === 0) return { imported: null, skipped };
  return { imported: { servers }, skipped };
}
