import type { FsProvider } from "../../fs-provider.js";
import type { HarnessPermissions } from "../../types.js";
import { parseOpencodeDocument } from "../../codecs/json-opencode.js";
import { isRecord } from "../../utils/is-record.js";
import type { ImportedPermissions } from "../../import/types.js";
import type { OpenCodePermission, OpenCodePermissionVerdict } from "./types.js";

export type { OpenCodePermission, OpenCodePermissionVerdict } from "./types.js";

const OPENCODE_CONFIG_FILES = ["opencode.json", "opencode.jsonc"];

/**
 * harness-kit's permissions.tools.{allow,deny,ask} maps onto OpenCode's
 * `permission.bash` glob→verdict map. This is a LOSSY, partial mapping —
 * OpenCode has no path/network allowlist concept at all (see spike verdict:
 * permissions "partial"), and its bash permission keys are shell-command
 * globs, not harness-kit's tool names — so tool names are mapped through
 * as-is (best effort; a real bridge would need per-tool glob translation,
 * out of scope here). Only `bash` is populated; `edit`/`webfetch` are left
 * untouched since harness.yaml's `permissions.tools` doesn't distinguish
 * edit/webfetch operations from general tool calls.
 */
export function buildOpenCodePermission(perms: HarnessPermissions): OpenCodePermission | null {
  const bash: Record<string, OpenCodePermissionVerdict> = {};

  for (const name of perms.tools?.allow ?? []) bash[name] = "allow";
  for (const name of perms.tools?.ask ?? []) bash[name] = "ask";
  for (const name of perms.tools?.deny ?? []) bash[name] = "deny";

  if (Object.keys(bash).length === 0) return null;
  return { bash };
}

/**
 * Reverse: the shell verdicts in opencode.json (or opencode.jsonc) →
 * harness.yaml permissions.tools.{allow,deny,ask}. Reads OpenCode 1.x's
 * `permission.bash` glob→verdict map and OpenCode 2's `permissions` rules
 * with `action: "shell"`. Other actions and the flat `edit`/`webfetch`
 * verdicts have no harness.yaml field, so they are not imported (mirrors the
 * "partial" import declaration).
 */
export async function readOpenCodePermissions(
  fs: FsProvider,
  adapter: "opencode",
): Promise<ImportedPermissions | null> {
  const cwd = fs.cwd();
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
  if (file === null) return null;
  const { doc, error } = parseOpencodeDocument(content);
  if (error !== undefined || !isRecord(doc)) return null;

  const verdicts: Array<[string, unknown]> = [];
  const permission = doc.permission;
  if (isRecord(permission) && isRecord(permission.bash)) verdicts.push(...Object.entries(permission.bash));
  if (Array.isArray(doc.permissions)) {
    for (const rule of doc.permissions) {
      if (isRecord(rule) && rule.action === "shell" && typeof rule.resource === "string") {
        verdicts.push([rule.resource, rule.effect]);
      }
    }
  }

  const allow: string[] = [];
  const deny: string[] = [];
  const ask: string[] = [];

  for (const [glob, verdict] of verdicts) {
    if (verdict === "allow") allow.push(glob);
    else if (verdict === "deny") deny.push(glob);
    else if (verdict === "ask") ask.push(glob);
  }

  if (allow.length === 0 && deny.length === 0 && ask.length === 0) return null;

  const permissions: HarnessPermissions = {
    tools: {
      ...(allow.length > 0 ? { allow } : {}),
      ...(deny.length > 0 ? { deny } : {}),
      ...(ask.length > 0 ? { ask } : {}),
    },
  };

  return {
    value: { value: permissions, source: { adapter, file } },
  };
}
