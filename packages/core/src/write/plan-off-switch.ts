import { applyEdits, modify, parse as parseJsonc } from "jsonc-parser";
import type { ParseError } from "jsonc-parser";
import { detectOpencodeShape, opencodeDialectFor, parseOpencodeDocument } from "../codecs/json-opencode.js";
import { readMcpMap, writeMcpEntry } from "../codecs/mcp-file.js";
import type { Syntax } from "../codecs/mcp-file.js";
import { isCodexMcpOff, readCodexSkillsOff, setCodexMcpEnabled, setCodexSkillEnabled } from "../codecs/toml-codex.js";
import type { FsProvider } from "../fs-provider.js";
import { ArchiveFs } from "../index-records/archive-fs.js";
import { normalizeResource } from "../observe/normalize.js";
import { observeSurface } from "../observe/observe-surface.js";
import type { ObservedResource, ObserveOptions, SurfaceObservation } from "../observe/observe-surface.js";
import { readStore } from "../observe/read-store.js";
import type { SkillStoreValue } from "../observe/read-store.js";
import { linkOnPath } from "../portability/transaction.js";
import { looksLikeSecret } from "../portability/secrets.js";
import { isEntryDisabled } from "../surfaces/mcp-dialects.js";
import type { McpDialect } from "../surfaces/mcp-dialects.js";
import { OFF_SERVERS_FILE, OFF_SKILL_FILE, SERVER_SWITCHES, SETTINGS_KEYS, SKILL_SWITCHES } from "../surfaces/off-switch.js";
import type { SettingSwitch } from "../surfaces/off-switch.js";
import { SURFACES } from "../surfaces/registry.js";
import { getSurfaceFrom } from "../surfaces/resolve.js";
import { storeAppliesOn } from "../surfaces/types.js";
import type { ConfigStore, SurfaceDescriptor, SurfaceId } from "../surfaces/types.js";
import { isRecord } from "../utils/is-record.js";
import { relativeTo } from "../utils/relative-to.js";
import type { CellActionPlan } from "./plan-cell-action.js";
import { isWritableStore } from "./write-store.js";
import type { PlannedFileChange } from "./write-store.js";

/**
 * Turns one skill or MCP server off for one tool, and back on, without
 * deleting it. In order of preference:
 * 1. the tool's own setting, or the switch in the server's own entry;
 * 2. for a server, moving its entry to `~/.harness/off/servers.json`;
 * 3. for a skill, renaming its SKILL.md, in a folder no other tool reads.
 *
 * User scope only: a project's files are shared with other people.
 */

const SKILL_FILE = "SKILL.md";
type Kind = "skill" | "mcp-server";

export interface OffSwitchRequest {
  kind: Kind;
  name: string;
  surface: SurfaceId;
  on: boolean;
  /** Surfaces in use here. A folder only an absent tool would also read is not shared. */
  detected: readonly SurfaceId[];
}

export interface OffSwitchPlan extends CellActionPlan {
  /** How it is done, for the preview's sentence. Absent on a refusal or no-op. */
  how?: "setting" | "entry" | "set-aside" | "rename";
  /** Home-relative file the tool reads that changes. */
  file?: string;
}

/** An entry kept in `~/.harness/off/servers.json`, exactly as the tool's file held it. */
interface OffServer {
  surface: string;
  /** Home-relative config file it came from. */
  file: string;
  name: string;
  entry: Record<string, unknown>;
}

class Refusal extends Error {}

// ── files ───────────────────────────────────────────────────────

async function readOrNull(fs: FsProvider, path: string): Promise<string | null> {
  return (await fs.exists(path)) ? fs.readFile(path) : null;
}

function parseSettings(text: string | null, file: string): Record<string, unknown> {
  if (text === null || text.trim() === "") return {};
  const errors: ParseError[] = [];
  const value: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length > 0 || !isRecord(value)) throw new Refusal(`~/${file} could not be read as JSON. Fix it first.`);
  return value;
}

function at(value: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((node, key) => (isRecord(node) ? node[key] : undefined), value);
}

function setAt(text: string | null, path: string[], value: unknown): string {
  const source = text === null || text.trim() === "" ? "{}\n" : text;
  const indent = /^([ \t]+)\S/m.exec(source)?.[1] ?? "  ";
  return applyEdits(
    source,
    modify(source, path, value, {
      formattingOptions: {
        insertSpaces: !indent.startsWith("\t"),
        tabSize: indent.startsWith("\t") ? 1 : indent.length,
        eol: source.includes("\r\n") ? "\r\n" : "\n",
      },
    }),
  );
}

function parseOffServers(text: string | null): OffServer[] {
  const { servers } = parseSettings(text, OFF_SERVERS_FILE);
  if (servers === undefined) return [];
  if (!Array.isArray(servers)) throw new Refusal(`~/${OFF_SERVERS_FILE} is not in the expected form.`);
  return servers.filter(
    (s): s is OffServer =>
      isRecord(s) && typeof s.surface === "string" && typeof s.file === "string" && typeof s.name === "string" && isRecord(s.entry),
  );
}

// ── one tool's setting ──────────────────────────────────────────

/** The names a tool may know this resource by. Claude Code goes by a skill's folder, others by its `name`. */
function settingKeys(resource: ObservedResource, setting: SettingSwitch, fs: FsProvider): string[] {
  if (resource.kind !== "skill" || setting.shape !== "states") return [resource.name];
  const folder = fs.dirname((resource.value as SkillStoreValue).skillPath).split(/[\\/]/).at(-1)!;
  return [...new Set([folder, resource.name])];
}

function isOffBySetting(text: string | null, setting: SettingSwitch, resource: ObservedResource, fs: FsProvider): boolean {
  if (setting.shape === "codex-rules") {
    const off = readCodexSkillsOff(text ?? "");
    return off.names.has(resource.name) || off.paths.has((resource.value as SkillStoreValue).skillPath);
  }
  const value = at(parseSettings(text, setting.file), setting.path);
  return settingKeys(resource, setting, fs).some((key) =>
    setting.shape === "names"
      ? Array.isArray(value) && value.includes(key)
      : isRecord(value) && Object.hasOwn(value, key) && value[key] === setting.off,
  );
}

function setSetting(text: string | null, setting: SettingSwitch, resources: ObservedResource[], on: boolean, fs: FsProvider): string {
  if (setting.shape === "codex-rules") {
    return resources.reduce(
      (next, r) => setCodexSkillEnabled(next, (r.value as SkillStoreValue).skillPath, on),
      text ?? "",
    );
  }
  const keys = [...new Set(resources.flatMap((r) => settingKeys(r, setting, fs)))];
  const value = at(parseSettings(text, setting.file), setting.path);
  if (setting.shape === "names") {
    const rest = (Array.isArray(value) ? value : []).filter((name) => !keys.includes(name as string));
    const next = on ? rest : [...rest, ...keys];
    return setAt(text, setting.path, next.length > 0 ? next : undefined);
  }
  const next = Object.fromEntries(Object.entries(isRecord(value) ? value : {}).filter(([key]) => !keys.includes(key)));
  if (!on) for (const key of keys) next[key] = setting.off;
  return setAt(text, setting.path, Object.keys(next).length > 0 ? next : undefined);
}

// ── one server's entry ──────────────────────────────────────────

interface EntryFile {
  syntax: Syntax;
  root: string[];
  dialect?: McpDialect;
}

/** How to find a server's raw entry in a store's file. */
function entryFile(store: ConfigStore, text: string): EntryFile | null {
  if (store.formatId === "mcp-config" && store.mcp) {
    return { syntax: store.syntax ?? "json", root: store.mcp.root, dialect: store.mcp };
  }
  if (store.formatId === "json-opencode") {
    const dialect = opencodeDialectFor(detectOpencodeShape(parseOpencodeDocument(text).doc));
    return { syntax: "jsonc", root: dialect.root, dialect };
  }
  // Edited as JSONC, which changes only the entry's own lines.
  if (store.formatId === "json-mcpservers") return { syntax: "jsonc", root: [store.shape?.rootKey ?? "mcpServers"] };
  return null;
}

function isOffInEntry(text: string, store: ConfigStore, name: string): boolean {
  if (store.formatId === "toml-codex") return isCodexMcpOff(text, name);
  const file = entryFile(store, text);
  const entry = file && readMcpMap(text, file.syntax, file.root).entries[name];
  return isRecord(entry) && file?.dialect !== undefined && isEntryDisabled(entry, file.dialect);
}

// ── observation ─────────────────────────────────────────────────

function userStores(descriptor: SurfaceDescriptor, kind: Kind, opts: ObserveOptions): Array<{ store: ConfigStore; path: string }> {
  return descriptor.stores
    .filter((store) => store.kind === kind && store.scope === "user" && storeAppliesOn(store, opts.platform))
    .map((store) => ({ store, path: store.pathByPlatform?.[opts.platform] ?? store.path }));
}

const settingFor = (kind: string, surface: SurfaceId): SettingSwitch | undefined =>
  kind === "skill" ? SKILL_SWITCHES[surface] : kind === "mcp-server" ? SERVER_SWITCHES[surface] : undefined;

/** The value an entry kept aside had, by reading it the way its store is read. */
async function readOffServer(store: ConfigStore, server: OffServer): Promise<unknown> {
  const file = entryFile(store, "");
  if (!file) return undefined;
  const text = writeMcpEntry("", file.syntax, file.root, server.name, server.entry);
  const fs = new ArchiveFs([{ path: "config", bytes: new TextEncoder().encode(text) }]);
  return (await readStore(fs, store, fs.joinPath(fs.root, "config"))).entries[0]?.value;
}

/**
 * An observation with switched-off resources marked `off`, and those Harness
 * Kit set aside added back, so the grid still lists them. A file that cannot
 * be read marks nothing: the plain observation already reports it.
 */
export async function withOffState(
  fs: FsProvider,
  observation: SurfaceObservation,
  descriptor: SurfaceDescriptor,
  opts: ObserveOptions,
): Promise<SurfaceObservation> {
  const texts = new Map<string, Promise<string | null>>();
  const text = (path: string) => {
    let read = texts.get(path);
    if (!read) texts.set(path, (read = readOrNull(fs, path)));
    return read;
  };
  const attempt = async <T>(run: () => Promise<T>, otherwise: T): Promise<T> => {
    try {
      return await run();
    } catch {
      return otherwise;
    }
  };

  const resources: ObservedResource[] = [];
  for (const resource of observation.resources) {
    const off = await attempt(async () => {
      const setting = settingFor(resource.kind, resource.surface);
      if (setting && isOffBySetting(await text(fs.joinPath(opts.homeRoot, setting.file)), setting, resource, fs)) return true;
      if (resource.kind !== "mcp-server") return false;
      const store = descriptor.stores.find(
        (s) => s.kind === "mcp-server" && s.scope === resource.scope && s.formatId === resource.provenance.formatId,
      );
      return store !== undefined && isOffInEntry((await text(resource.provenance.file)) ?? "", store, resource.name);
    }, false);
    if (!off) {
      resources.push(resource);
      continue;
    }
    // `off` says it; a leftover `enabled: false` would also read as different content.
    const { enabled: _enabled, ...value } = isRecord(resource.value) ? resource.value : {};
    resources.push({ ...resource, ...(resource.kind === "mcp-server" ? { value } : {}), off: true });
  }

  const has = (kind: Kind, file: string, name: string) =>
    observation.resources.some((r) => r.kind === kind && r.name === name && r.provenance.file === file);

  for (const { store, path } of userStores(descriptor, "mcp-server", opts)) {
    const offPath = fs.joinPath(opts.homeRoot, OFF_SERVERS_FILE);
    for (const server of await attempt(async () => parseOffServers(await text(offPath)), [])) {
      if (server.surface !== descriptor.id || server.file !== path) continue;
      if (has("mcp-server", fs.joinPath(opts.homeRoot, path), server.name)) continue;
      const value = await attempt(() => readOffServer(store, server), undefined);
      if (value === undefined) continue;
      resources.push({
        surface: descriptor.id,
        kind: "mcp-server",
        scope: "user",
        name: server.name,
        value,
        provenance: { file: offPath, formatId: store.formatId },
        off: true,
      });
    }
  }

  if (!SKILL_SWITCHES[descriptor.id]) {
    for (const { store, path } of userStores(descriptor, "skill", opts)) {
      const dir = fs.joinPath(opts.homeRoot, path);
      const offSkills = await attempt(() => readOffSkills(fs, dir), []);
      for (const { name, value } of offSkills) {
        resources.push({
          surface: descriptor.id,
          kind: "skill",
          scope: "user",
          name,
          value,
          provenance: { file: value.skillPath, formatId: store.formatId },
          off: true,
        });
      }
    }
  }
  return { ...observation, resources };
}

/** Skills in `dir` whose SKILL.md was renamed, read as the skills they were. */
async function readOffSkills(fs: FsProvider, dir: string): Promise<Array<{ name: string; value: SkillStoreValue }>> {
  if (!(await fs.exists(dir))) return [];
  const out: Array<{ name: string; value: SkillStoreValue }> = [];
  for (const folder of (await fs.readDir(dir)).sort()) {
    const offPath = fs.joinPath(dir, folder, OFF_SKILL_FILE);
    if (!(await fs.exists(offPath)) || (await fs.exists(fs.joinPath(dir, folder, SKILL_FILE)))) continue;
    const bytes = new TextEncoder().encode(await fs.readFile(offPath));
    const copy = new ArchiveFs([{ path: `${folder}/${SKILL_FILE}`, bytes }]);
    const [entry] = (await readStore(copy, { kind: "skill", scope: "user", formatId: "skills-dir", path: "" }, copy.root)).entries;
    if (entry) out.push({ name: entry.name, value: { ...(entry.value as SkillStoreValue), skillPath: offPath } });
  }
  return out;
}

/** Whether the user switched this skill or server off for this tool, in the home folder. */
export async function isSwitchedOff(
  fs: FsProvider,
  descriptor: SurfaceDescriptor,
  kind: string,
  name: string,
  opts: ObserveOptions,
): Promise<boolean> {
  if (kind !== "skill" && kind !== "mcp-server") return false;
  const user = { ...opts, projectRoot: null };
  // Only the stores that can hold it: this runs once per copied cell.
  const narrowed = { ...descriptor, stores: descriptor.stores.filter((store) => store.kind === kind) };
  const { resources } = await withOffState(fs, await observeSurface(fs, narrowed, user), narrowed, user);
  const wanted = `${kind}:${name.toLowerCase().trim()}`;
  return resources.some((r) => r.off === true && normalizeResource(r).identityKey === wanted);
}

// ── plan ────────────────────────────────────────────────────────

function containsSecret(value: unknown, key = ""): boolean {
  if (typeof value === "string") return looksLikeSecret(key, value);
  if (Array.isArray(value)) return value.some((item) => containsSecret(item, key));
  return isRecord(value) && Object.entries(value).some(([childKey, child]) => containsSecret(child, childKey));
}

function settled(changes: PlannedFileChange[], rest: Partial<OffSwitchPlan> = {}): OffSwitchPlan {
  return {
    supported: true,
    changes,
    noop: changes.length === 0,
    carriesSecret: false,
    loss: null,
    requiresConfirmation: false,
    ...rest,
  };
}

/** Plan switching one resource off or on for one tool. Never throws: a refusal carries its reason. */
export async function planOffSwitch(
  fs: FsProvider,
  request: OffSwitchRequest,
  opts: ObserveOptions,
  /** The registry in force, as for `planCellAction`. */
  registry: readonly SurfaceDescriptor[] = SURFACES,
): Promise<OffSwitchPlan> {
  try {
    const planned = await plan(fs, request, { ...opts, projectRoot: null }, registry);
    for (const change of planned.changes) {
      const link = await linkOnPath(fs, opts.homeRoot, relativeTo(opts.homeRoot, change.path));
      if (link !== null) throw new Refusal(`~/${link} is a link to somewhere else, and Harness Kit does not write through links.`);
    }
    return planned;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ...settled([]), supported: false, noop: false, reason };
  }
}

async function plan(
  fs: FsProvider,
  request: OffSwitchRequest,
  opts: ObserveOptions,
  registry: readonly SurfaceDescriptor[],
): Promise<OffSwitchPlan> {
  const { kind, surface, on } = request;
  const descriptor = getSurfaceFrom(registry, surface);
  const observation = await withOffState(fs, await observeSurface(fs, descriptor, opts), descriptor, opts);
  const wanted = `${kind}:${request.name.toLowerCase().trim()}`;
  const found = observation.resources.filter((r) => normalizeResource(r).identityKey === wanted);
  if (found.length === 0) throw new Refusal(`${descriptor.label} no longer has '${request.name}'. Scan again.`);
  const targets = found.filter((r) => (r.off === true) === on);
  if (targets.length === 0) return settled([]);

  const setting = settingFor(kind, surface);
  if (setting) return planSetting(fs, setting, targets, on, opts);
  return kind === "skill"
    ? planRename(fs, request, targets, descriptor, opts, registry)
    : planEntries(fs, request, targets, descriptor, opts, registry);
}

async function planSetting(
  fs: FsProvider,
  setting: SettingSwitch,
  targets: ObservedResource[],
  on: boolean,
  opts: ObserveOptions,
): Promise<OffSwitchPlan> {
  const path = fs.joinPath(opts.homeRoot, setting.file);
  const before = await readOrNull(fs, path);
  if (Object.hasOwn(SETTINGS_KEYS, setting.file) && before !== null && before.trim() !== "") {
    try {
      JSON.parse(before);
    } catch {
      throw new Refusal(`~/${setting.file} holds comments or is not valid JSON, so Harness Kit will not edit it.`);
    }
  }
  const after = setSetting(before, setting, targets, on, fs);
  if (targets.some((target) => isOffBySetting(after, setting, target, fs) === on)) {
    throw new Refusal(`~/${setting.file} sets this in a way Harness Kit cannot edit. Change it there.`);
  }
  return settled([{ path, before, after }], { how: "setting", file: setting.file });
}

/** Other tools in use here that read the same user-scope store. */
function sharedWith(
  request: OffSwitchRequest,
  path: string,
  opts: ObserveOptions,
  registry: readonly SurfaceDescriptor[],
): string[] {
  return registry
    .filter(
      (other) =>
        other.id !== request.surface &&
        request.detected.includes(other.id) &&
        userStores(other, request.kind, opts).some((store) => store.path === path),
    )
    .map((other) => other.label);
}

/**
 * Other tools in use here that reach a skill with this text through a link.
 * Where a link leads is not known here, so the same text counts as the same copy.
 */
async function linkedReaders(
  fs: FsProvider,
  request: OffSwitchRequest,
  content: string,
  opts: ObserveOptions,
  registry: readonly SurfaceDescriptor[],
): Promise<string[]> {
  const labels: string[] = [];
  for (const other of registry) {
    if (other.id === request.surface || !request.detected.includes(other.id)) continue;
    for (const { store, path } of userStores(other, "skill", opts)) {
      const { entries } = await readStore(fs, store, fs.joinPath(opts.homeRoot, path));
      for (const entry of entries) {
        const value = entry.value as SkillStoreValue;
        if (value.content !== content || labels.includes(other.label)) continue;
        if ((await linkOnPath(fs, opts.homeRoot, relativeTo(opts.homeRoot, value.skillPath))) !== null) labels.push(other.label);
      }
    }
  }
  return labels;
}

async function planRename(
  fs: FsProvider,
  request: OffSwitchRequest,
  targets: ObservedResource[],
  descriptor: SurfaceDescriptor,
  opts: ObserveOptions,
  registry: readonly SurfaceDescriptor[],
): Promise<OffSwitchPlan> {
  const changes: PlannedFileChange[] = [];
  const stores = userStores(descriptor, "skill", opts);
  for (const target of targets) {
    const from = (target.value as SkillStoreValue).skillPath;
    const folder = fs.dirname(from);
    const store = stores.find(({ path }) => fs.dirname(folder) === fs.joinPath(opts.homeRoot, path));
    if (!store) throw new Refusal(`${from} is not in a folder Harness Kit changes.`);
    const others = sharedWith(request, store.path, opts, registry);
    if (others.length > 0) {
      throw new Refusal(
        `${descriptor.label} has no setting for this, and ${others.join(", ")} ${others.length === 1 ? "reads" : "read"} the same copy in ~/${store.path}. Changing it would change them too.`,
      );
    }
    if ((await linkOnPath(fs, opts.homeRoot, relativeTo(opts.homeRoot, folder))) !== null) {
      throw new Refusal(
        `${descriptor.label} has no setting for this, and its copy is a link. Changing the folder it leads to would change every tool that uses that folder.`,
      );
    }
    const to = fs.joinPath(folder, request.on ? SKILL_FILE : OFF_SKILL_FILE);
    const content = await fs.readFile(from);
    const linked = request.on ? [] : await linkedReaders(fs, request, content, opts, registry);
    if (linked.length > 0) {
      throw new Refusal(
        `${descriptor.label} has no setting for this, and ${linked.join(", ")} ${linked.length === 1 ? "has" : "have"} a link to the same skill. Changing it could change them too.`,
      );
    }
    changes.push({ path: to, before: await readOrNull(fs, to), after: content }, { path: from, before: content, after: null });
  }
  return settled(changes, { how: "rename", file: relativeTo(opts.homeRoot, fs.dirname(changes[0]!.path)) });
}

async function planEntries(
  fs: FsProvider,
  request: OffSwitchRequest,
  targets: ObservedResource[],
  descriptor: SurfaceDescriptor,
  opts: ObserveOptions,
  registry: readonly SurfaceDescriptor[],
): Promise<OffSwitchPlan> {
  const offPath = fs.joinPath(opts.homeRoot, OFF_SERVERS_FILE);
  const offBefore = await readOrNull(fs, offPath);
  const offServers = parseOffServers(offBefore);
  let kept = offServers;
  const edited = new Map<string, { before: string | null; after: string }>();
  let how: OffSwitchPlan["how"] = "entry";
  let file: string | undefined;

  for (const target of targets) {
    const aside = target.provenance.file === offPath;
    const stores = userStores(descriptor, "mcp-server", opts);
    const record = aside
      ? kept.find((s) => s.surface === request.surface && s.name === target.name && stores.some((x) => x.path === s.file))
      : undefined;
    const found = stores.find(({ path }) =>
      record ? path === record.file : fs.joinPath(opts.homeRoot, path) === target.provenance.file,
    );
    if (!found) throw new Refusal(`'${target.name}' is not in a file Harness Kit changes.`);
    const { store, path } = found;
    if (!isWritableStore(store)) {
      throw new Refusal(`${descriptor.label} reads this server from ~/${path}, which belongs to another tool. Turn it off there.`);
    }
    // Putting a set-aside entry back is fine: it was only taken out when nothing else here read the file.
    const others = record ? [] : sharedWith(request, path, opts, registry);
    if (others.length > 0) {
      throw new Refusal(`${others.join(", ")} also ${others.length === 1 ? "reads" : "read"} ~/${path}. Changing it would change that too.`);
    }
    file ??= path;
    const absolute = fs.joinPath(opts.homeRoot, path);
    const before = edited.has(absolute) ? edited.get(absolute)!.before : await readOrNull(fs, absolute);
    const current = edited.get(absolute)?.after ?? before ?? "";

    let after: string;
    if (store.formatId === "toml-codex") {
      after = setCodexMcpEnabled(current, target.name, request.on);
    } else {
      const entryAt = entryFile(store, current);
      if (!entryAt) throw new Refusal(`Harness Kit cannot edit ~/${path}.`);
      const write = (entry: Record<string, unknown> | null) =>
        writeMcpEntry(current, entryAt.syntax, entryAt.root, target.name, entry);
      const entry = readMcpMap(current, entryAt.syntax, entryAt.root).entries[target.name];
      const flag = entryAt.dialect?.disabled;
      if (record) {
        if (entry !== undefined) throw new Refusal(`~/${path} already has a server named '${target.name}'.`);
        how = "set-aside";
        after = write(record.entry);
        kept = kept.filter((s) => s !== record);
      } else if (!isRecord(entry)) {
        throw new Refusal(`'${target.name}' is not where Harness Kit expects it in ~/${path}.`);
      } else if (flag) {
        const { [flag.field]: _old, ...rest } = entry;
        // `enabled` is stated either way (Goose needs it); `disabled` goes when the server is on.
        after = write(flag.invert ? { ...entry, enabled: request.on } : request.on ? rest : { ...entry, disabled: true });
      } else {
        how = "set-aside";
        after = write(null);
        kept = [
          ...kept.filter((s) => !(s.surface === request.surface && s.file === path && s.name === target.name)),
          { surface: request.surface, file: path, name: target.name, entry },
        ];
      }
    }
    edited.set(absolute, { before, after });
  }

  const changes: PlannedFileChange[] = [...edited].map(([path, { before, after }]) => ({ path, before, after }));
  if (kept !== offServers) {
    const keep = { path: offPath, before: offBefore, after: `${JSON.stringify({ version: 1, servers: kept }, null, 2)}\n` };
    // Write the copy that is gaining the entry first, so a crash in between never loses it.
    if (request.on) changes.push(keep);
    else changes.unshift(keep);
  }
  return settled(changes, { how, file, carriesSecret: targets.some((t) => containsSecret(t.value)) });
}
