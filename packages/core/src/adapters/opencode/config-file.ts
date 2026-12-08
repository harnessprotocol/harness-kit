import { applyEdits, findNodeAtLocation, modify, parse as parseJsonc, parseTree } from "jsonc-parser";
import type { FormattingOptions } from "jsonc-parser";
import type { FsProvider } from "../../fs-provider.js";
import type { FileAction, HarnessConfig, McpServer } from "../../types.js";
import type { OpenCodeMcpEntry } from "./types.js";
import { buildOpenCodePermission } from "./permissions.js";
import type { OpenCodePermissionVerdict } from "./permissions.js";
import { assertNoSecretPlaceholder, planningOverlay, resolveProjectMcpStore } from "../../compile/mcp-servers.js";
import { detectOpencodeShape, opencodeDialectFor, parseOpencodeDocument } from "../../codecs/json-opencode.js";
import { readMcpMap } from "../../codecs/mcp-file.js";
import { OPENCODE_V2_DIALECT, toDialect } from "../../surfaces/mcp-dialects.js";
import { planStoreWrite } from "../../write/write-store.js";
import { isRecord } from "../../utils/is-record.js";

const CONFIG_NAMES = ["opencode.json", "opencode.jsonc"] as const;
const SCHEMA_URL = "https://opencode.ai/config.json";

/** Portable McpServer -> OpenCode's native entry shape (identical in V1 and V2).
 *  Throws UnsupportedTransportError for a transport OpenCode cannot run. */
export function translateServer(server: McpServer, existing?: Record<string, unknown>): OpenCodeMcpEntry {
  return toDialect(server, OPENCODE_V2_DIALECT, existing, "OpenCode") as unknown as OpenCodeMcpEntry;
}

/** One OpenCode 2 permission rule (opencode.ai/docs/permissions). */
export interface OpenCodePermissionRule {
  action: string;
  resource: string;
  effect: OpenCodePermissionVerdict;
}

function formatting(text: string): FormattingOptions {
  const indent = /\n([ \t]+)\S/.exec(text)?.[1] ?? "  ";
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return indent.startsWith("\t")
    ? { insertSpaces: false, tabSize: 1, eol }
    : { insertSpaces: true, tabSize: indent.length, eol };
}

function edit(text: string, path: (string | number)[], value: unknown): string {
  return applyEdits(text, modify(text, path, value, { formattingOptions: formatting(text) }));
}

/** `{ "action": "shell", ... }` on one line, the way OpenCode's docs write rules. */
function renderRule(rule: OpenCodePermissionRule): string {
  return `{ ${Object.entries(rule).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(", ")} }`;
}

/**
 * Append a rule to the top-level `permissions` array without re-printing the
 * rules already there: the new rule goes on its own line after the last one,
 * at that rule's indentation, and a comment trailing the last rule stays put.
 */
function appendRule(text: string, rule: OpenCodePermissionRule): string {
  const tree = parseTree(text, [], { allowTrailingComma: true });
  const array = tree && findNodeAtLocation(tree, ["permissions"]);
  const last = array?.children?.[array.children.length - 1];
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const indentAt = (offset: number) => /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", offset) + 1))![0];
  if (!array || array.type !== "array") return edit(text, ["permissions", -1], rule);
  if (!last) {
    const { insertSpaces, tabSize } = formatting(text);
    const unit = insertSpaces ? " ".repeat(tabSize ?? 2) : "\t";
    const outer = indentAt(array.offset);
    const body = `[${eol}${outer}${unit}${renderRule(rule)}${eol}${outer}]`;
    return text.slice(0, array.offset) + body + text.slice(array.offset + array.length);
  }
  const end = last.offset + last.length;
  const indent = indentAt(last.offset);
  // A trailing comma after the last rule is already there; reuse it.
  const after = /^[ \t]*,/.exec(text.slice(end));
  const at = after ? end + after[0].length : end;
  const comma = after ? "" : ",";
  // Keep a same-line comment on the rule it annotates.
  const comment = /^[ \t]*(\/\/[^\r\n]*|\/\*[^\r\n]*?\*\/)/.exec(text.slice(at));
  const insertAt = comment ? at + comment[0].length : at;
  if (comment && !after) {
    return `${text.slice(0, end)},${text.slice(end, insertAt)}${eol}${indent}${renderRule(rule)}${text.slice(insertAt)}`;
  }
  return `${text.slice(0, insertAt)}${comma}${eol}${indent}${renderRule(rule)}${text.slice(insertAt)}`;
}

/**
 * Merge the harness's shell verdicts into the file's permissions, in the
 * file's own version: OpenCode 1.x's `permission.bash` glob→verdict map, or
 * OpenCode 2's top-level `permissions` rule array (V1's map is retired there;
 * writing it would be a silent no-op security setting). For V2, a user rule on
 * the same shell resource is replaced, and the harness rules go last because
 * the last matching rule wins.
 */
function mergePermissions(
  text: string,
  bash: Record<string, OpenCodePermissionVerdict>,
  file: string,
  warnings: string[],
): { text: string; count: number } {
  const doc = parseJsonc(text, [], { allowTrailingComma: true }) as Record<string, unknown>;
  const v1 = detectOpencodeShape(doc) === "v1";

  if (v1) {
    const permission = doc.permission;
    if (permission !== undefined && !isRecord(permission)) {
      warnings.push(`opencode: ${file} 'permission' is not an object — permissions not exported.`);
      return { text, count: 0 };
    }
    const existingBash = isRecord(permission) ? permission.bash : undefined;
    if (existingBash !== undefined && !isRecord(existingBash)) {
      warnings.push(`opencode: ${file} 'permission.bash' is a single verdict, not a map — permissions not exported.`);
      return { text, count: 0 };
    }
    let out = text;
    for (const [glob, verdict] of Object.entries(bash)) {
      if (isRecord(existingBash) && glob in existingBash) {
        warnings.push(`${file} already defines permission '${glob}'. The reconciled harness verdict will replace it.`);
      }
      out = edit(out, ["permission", "bash", glob], verdict);
    }
    return { text: out, count: Object.keys(bash).length };
  }

  const existing = doc.permissions;
  if (existing !== undefined && !Array.isArray(existing)) {
    warnings.push(`opencode: ${file} 'permissions' is not a rule array — permissions not exported.`);
    return { text, count: 0 };
  }
  if (isRecord(doc.permission)) {
    warnings.push(
      `opencode: ${file} also holds an OpenCode 1 'permission' map, which OpenCode 2 ignores. harness-kit wrote 'permissions' rules and left 'permission' unchanged.`,
    );
  }
  let out = text;
  const rules = (existing ?? []) as unknown[];
  if (existing === undefined) out = edit(out, ["permissions"], []);
  // Remove replaced rules from the end so earlier indices stay valid.
  for (let i = rules.length - 1; i >= 0; i--) {
    const rule = rules[i];
    if (isRecord(rule) && rule.action === "shell" && typeof rule.resource === "string" && rule.resource in bash) {
      warnings.push(`${file} already defines permission '${rule.resource}'. The reconciled harness verdict will replace it.`);
      out = edit(out, ["permissions", i], undefined);
    }
  }
  for (const [resource, effect] of Object.entries(bash)) {
    const rule: OpenCodePermissionRule = { action: "shell", resource, effect };
    out = appendRule(out, rule);
  }
  return { text: out, count: Object.keys(bash).length };
}

/**
 * Plans the project OpenCode config (opencode.json or opencode.jsonc) in ONE
 * FileAction covering both MCP servers and permissions, which share the file.
 *
 * The file is edited in place, never re-serialized: MCP entries go through the
 * same store writer Machine sync uses (planStoreWrite on the json-opencode
 * store), which keeps comments, unrelated keys and unmodeled entry fields,
 * picks V1 or V2 from the file, and writes whichever of opencode.json /
 * opencode.jsonc exists. A file that does not parse, or both names present,
 * is refused with a warning and left alone.
 */
export async function compileOpenCodeConfigFile(
  config: HarnessConfig,
  fs: FsProvider,
  platform?: "darwin" | "win32" | "linux",
): Promise<{ file: FileAction | null; warnings: string[] }> {
  const mcpServers = config["mcp-servers"] ?? {};
  const perms = config.permissions;
  const permission = perms ? buildOpenCodePermission(perms) : null;
  const bash = permission?.bash && typeof permission.bash === "object" ? permission.bash : null;

  if (Object.keys(mcpServers).length === 0 && !bash) {
    return { file: null, warnings: [] };
  }

  const warnings: string[] = [];
  if (perms?.paths || perms?.network) {
    warnings.push(
      "opencode: permissions.paths and permissions.network have no OpenCode equivalent (no path/network allowlist support) — not exported to opencode.json. See AGENTS.md instructions for a human-readable summary instead.",
    );
  }
  for (const [name, server] of Object.entries(mcpServers)) assertNoSecretPlaceholder(name, server);

  const cwd = fs.cwd();
  const [jsonPath, jsoncPath] = CONFIG_NAMES.map((n) => fs.joinPath(cwd, n)) as [string, string];
  const hasJson = await fs.exists(jsonPath);
  const hasJsonc = await fs.exists(jsoncPath);
  if (hasJson && hasJsonc) {
    warnings.push(
      "opencode: both opencode.json and opencode.jsonc exist — OpenCode merges them, so harness-kit will not guess which to edit. Remove or merge one; nothing was written.",
    );
    return { file: null, warnings };
  }
  const name = hasJsonc ? "opencode.jsonc" : "opencode.json";
  const fullPath = hasJsonc ? jsoncPath : jsonPath;
  const original = hasJson || hasJsonc ? await fs.readFile(fullPath) : null;

  if (original !== null) {
    const parsed = parseOpencodeDocument(original);
    if (parsed.error !== undefined || !isRecord(parsed.doc)) {
      const why = parsed.error ?? "the top level is not an object";
      warnings.push(`opencode: ${name} is not valid JSONC (${why}) — not changed. Fix it, then compile again.`);
      return { file: null, warnings };
    }
  }

  let text = original ?? `{\n  "$schema": "${SCHEMA_URL}"\n}\n`;

  let mcpCount = 0;
  const names = Object.keys(mcpServers);
  if (names.length > 0) {
    const store = await resolveProjectMcpStore("opencode", fs, await fs.homedir(), platform);
    if (!store) {
      warnings.push("opencode: no writable project MCP store — MCP servers not exported.");
    } else {
      const dialect = opencodeDialectFor(detectOpencodeShape(parseJsonc(text, [], { allowTrailingComma: true })));
      const existingNames = Object.keys(readMcpMap(text, "jsonc", dialect.root).entries);
      const pending = new Map<string, string>([[fullPath, text]]);
      const planFs = planningOverlay(fs, pending);
      for (const [serverName, server] of Object.entries(mcpServers)) {
        const plan = await planStoreWrite(planFs, store, fullPath, { kind: "mcp-server", name: serverName, value: server });
        if (!plan.supported) {
          warnings.push(`opencode: ${plan.reason} Server '${serverName}' was not exported.`);
          continue;
        }
        if (existingNames.includes(serverName)) {
          warnings.push(`${name} already defines mcp server '${serverName}'. The reconciled harness definition will replace it.`);
        }
        for (const change of plan.changes) if (change.after !== null) pending.set(change.path, change.after);
        mcpCount++;
      }
      text = pending.get(fullPath) ?? text;
    }
  }

  let permCount = 0;
  if (bash) {
    const merged = mergePermissions(text, bash, name, warnings);
    text = merged.text;
    permCount = merged.count;
  }

  if (mcpCount + permCount === 0) return { file: null, warnings };

  const file: FileAction = {
    path: name,
    content: original === null && !text.endsWith("\n") ? `${text}\n` : text,
    action: original === null ? "create" : "update",
    platform: "opencode",
    slot: "mcp-permissions",
    linesAdded: mcpCount + permCount,
  };

  return { file, warnings };
}
