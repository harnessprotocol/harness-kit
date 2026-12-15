import type { FsProvider } from "../fs-provider.js";
import type { HarnessConfig, SurfaceId } from "../types.js";
import type { CheckEntry } from "./check.js";
import { planStoreWrite } from "../write/write-store.js";
import { readMcpMap } from "../codecs/mcp-file.js";
import { detectOpencodeShape, opencodeDialectFor, parseOpencodeDocument } from "../codecs/json-opencode.js";
import { stableSerialize } from "../portability/resource-model.js";
import { compileOpenCodeConfigFile } from "../adapters/opencode/config-file.js";
import { resolveProjectMcpStore } from "./mcp-servers.js";
import { claudePermissionFields, CLAUDE_PERMISSION_FIELDS } from "./permissions.js";

// Use the writer as a read-only planner so native dialects, comments and
// unmodeled fields never have to be reconstructed by a second translator.
export async function checkNative(
  config: HarnessConfig, targets: SurfaceId[], fs: FsProvider,
  platform?: "darwin" | "linux" | "win32",
): Promise<CheckEntry[]> {
  const entries: CheckEntry[] = [];
  const servers = Object.entries(config["mcp-servers"] ?? {});
  for (const target of targets) {
    if (servers.length) {
      const store = await resolveProjectMcpStore(target, fs, await fs.homedir(), platform);
      for (const [name, server] of servers) {
        const entry: CheckEntry = { kind: "mcp-server", name, target, path: store?.path ?? "", status: "unsupported" };
        entries.push(entry);
        if (!store || store.formatId === "toml-codex") continue;
        const path = fs.joinPath(fs.cwd(), store.path);
        const plan = await planStoreWrite(fs, store, path, { kind: "mcp-server", name, value: server });
        if (!plan.supported) {
          // Distinguish a target limitation from a broken or ambiguous local file.
          const empty = Object.create(fs) as FsProvider;
          empty.exists = async () => false;
          const probe = await planStoreWrite(empty, store, path, { kind: "mcp-server", name, value: server });
          if (probe.supported) entry.status = "drift";
          continue;
        }
        const change = plan.changes[0];
        if (!change) { entry.status = "ok"; continue; }
        const before = change.before ?? "";
        const opencode = store.formatId === "json-opencode";
        const root = opencode
          ? opencodeDialectFor(detectOpencodeShape(parseOpencodeDocument(before).doc)).root
          : store.mcp?.root ?? [store.shape?.rootKey ?? "mcpServers"];
        const syntax = opencode ? "jsonc" : store.syntax ?? "json";
        const actual = readMcpMap(before, syntax, root);
        const expected = readMcpMap(change.after ?? "", syntax, root);
        if (actual.error || expected.error || !Object.hasOwn(expected.entries, name)) entry.status = "drift";
        else if (!Object.hasOwn(actual.entries, name)) entry.status = "missing";
        else entry.status = stableSerialize(actual.entries[name]) === stableSerialize(expected.entries[name]) ? "ok" : "drift";
      }
    }
    const perms = config.permissions;
    if (!perms) continue;
    const unsupported = (name: string) => {
      entries.push({ kind: "permissions", name, path: "", target, status: "unsupported" });
    };
    if (perms.network?.["allowed-hosts"]?.length) unsupported("network.allowed-hosts");
    if (perms.paths?.readonly?.length) unsupported("paths.readonly");
    if (perms.paths?.writable?.length && target !== "claude-code") unsupported("paths.writable");
    if (target === "claude-code") {
      if (perms.tools?.ask?.length) unsupported("tools.ask");
      const fields = claudePermissionFields(perms);
      if (!Object.keys(fields).length) continue;
      const path = ".claude/settings.json";
      const full = fs.joinPath(fs.cwd(), path);
      let status: CheckEntry["status"] = "missing";
      if (await fs.exists(full)) {
        const text = await fs.readFile(full);
        try {
          const actual = JSON.parse(text)?.permissions;
          status = CLAUDE_PERMISSION_FIELDS.every(key =>
            stableSerialize(actual?.[key] ?? []) === stableSerialize(fields[key] ?? [])) ? "ok" : "drift";
        } catch { status = "drift"; }
      }
      entries.push({ kind: "permissions", name: "permissions", path, target, status });
    } else if (target === "opencode" && Object.values(perms.tools ?? {}).some(list => list?.length)) {
      const { file } = await compileOpenCodeConfigFile({ ...config, "mcp-servers": undefined }, fs, platform);
      const path = file?.path ?? "opencode.json";
      let status: CheckEntry["status"] = "drift";
      if (file) {
        const full = fs.joinPath(fs.cwd(), path);
        if (!(await fs.exists(full))) status = "missing";
        else {
          const before = parseOpencodeDocument(await fs.readFile(full)).doc;
          const after = parseOpencodeDocument(file.content).doc;
          if (stableSerialize(before) === stableSerialize(after)) status = "ok";
        }
      }
      entries.push({ kind: "permissions", name: "shell rules", path, target, status });
    } else if (Object.values(perms.tools ?? {}).some(list => list?.length)) {
      // An instruction block may document these rules without enforcing them.
      unsupported("native tool rules");
    }
  }
  return entries;
}
