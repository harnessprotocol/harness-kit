import { readPortabilityState } from "../portability/state.js";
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

// Compare retired entries only where a transaction owned the target store.
// "ok" here means the user has already removed the entry from the shared file.
export async function checkRetiredSettings(
  config: HarnessConfig, targets: SurfaceId[], fs: FsProvider,
  platform?: "darwin" | "linux" | "win32",
): Promise<CheckEntry[]> {
  const path = fs.joinPath(fs.cwd(), ".harness/state.json");
  if (!(await fs.exists(path))) return [];
  const state = readPortabilityState(await fs.readFile(path));
  const retired = state.lastApplied.filter(resource => resource.identity.kind === "mcp-server" &&
    !Object.hasOwn(config["mcp-servers"] ?? {}, resource.alias));
  const entries: CheckEntry[] = [];
  for (const target of targets) {
    const owned = state.ownership.filter(owner => owner.managed && owner.target === target);
    if (target === "claude-code" && !Object.keys(claudePermissionFields(config.permissions ?? {})).length &&
        owned.some(owner => owner.slot === "permissions" && owner.path === ".claude/settings.json")) {
      const path = ".claude/settings.json";
      const full = fs.joinPath(fs.cwd(), path);
      let clean = !(await fs.exists(full));
      if (!clean) {
        try {
          const settings = JSON.parse(await fs.readFile(full));
          clean = CLAUDE_PERMISSION_FIELDS.every(key => stableSerialize(settings.permissions?.[key] ?? []) === "[]");
        } catch { /* unreadable settings need manual review */ }
      }
      entries.push({ kind: "permissions", name: "previous permissions", target, path, status: clean ? "ok" : "drift" });
    }
    if (!retired.length || !owned.some(owner => ["mcp-servers", "mcp-permissions"].includes(owner.slot))) continue;
    const store = await resolveProjectMcpStore(target, fs, await fs.homedir(), platform);
    if (!store || store.formatId === "toml-codex" || !owned.some(owner => owner.path === store.path)) continue;
    const full = fs.joinPath(fs.cwd(), store.path);
    const before = await fs.exists(full) ? await fs.readFile(full) : "{}";
    const opencode = store.formatId === "json-opencode";
    const root = opencode
      ? opencodeDialectFor(detectOpencodeShape(parseOpencodeDocument(before).doc)).root
      : store.mcp?.root ?? [store.shape?.rootKey ?? "mcpServers"];
    const actual = readMcpMap(before, opencode ? "jsonc" : store.syntax ?? "json", root);
    for (const { alias } of retired) {
      entries.push({ kind: "mcp-server", name: alias, target, path: store.path,
        status: actual.error || Object.hasOwn(actual.entries, alias) ? "drift" : "ok" });
    }
  }
  return entries;
}

// Use the writer as a read-only planner so native dialects, comments and
// unmodeled fields never have to be reconstructed by a second translator.
export async function checkNative(
  config: HarnessConfig, targets: SurfaceId[], fs: FsProvider,
  platform?: "darwin" | "linux" | "win32",
): Promise<CheckEntry[]> {
  const entries = await checkRetiredSettings(config, targets, fs, platform);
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
