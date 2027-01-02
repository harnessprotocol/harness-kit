import { inferredProfileName } from "./profile-name.js";
import { access, readFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import {
  COMPILE_SURFACE_IDS,
  EMPTY_PORTABILITY_STATE,
  LEGACY_PERSONAL_PROFILE_PATH,
  LEGACY_PERSONAL_PROFILE_WARNING,
  LEGACY_SURFACE_RENAMES,
  PERSONAL_PROFILE_PATH,
  TARGET_ALIASES,
  resolveTargetAlias,
  capabilityForResource,
  computeFileHash,
  checkRetiredSettings,
  resourcesToProfile,
  buildPermissionsText,
  findMarkerBlock,
  maskProse,
  parseHarness,
  parseNativeExtensionBlock,
  profileToResources,
  readPortabilityState,
  reconcileResources,
  resolveProfileLayers,
  resolveReconciliationPlan,
  matchesSkillDirectoryDigest,
  stableSerialize,
  validateHarness,
} from "@harness-kit/core";
import type {
  EnvDeclaration,
  HarnessConfig,
  HarnessResource,
  HarnessScope,
  LayeredHarnessProfile,
  ObserveOptions,
  PortabilityState,
  ReconciliationPlan,
  ReconciliationResolution,
  RemovedSecret,
  SurfaceId,
} from "@harness-kit/core";
import { NodeFsProvider, NodeProcessRunner } from "@harness-kit/core/node";

export const ALL_TARGETS: readonly SurfaceId[] = COMPILE_SURFACE_IDS;

/** Alias target names (e.g. `agents-md`) shown beside real targets in errors. */
export const ALIAS_NAMES: string = Object.keys(TARGET_ALIASES).join(", ");

export interface LayerFlags {
  organization?: string;
  personal?: string;
  session?: string;
  target?: string;
  resolve?: string[];
}

export interface ReconciliationContext {
  root: string;
  targets: SurfaceId[];
  profiles: LayeredHarnessProfile[];
  projectProfile: LayeredHarnessProfile;
  state: PortabilityState;
  current: HarnessResource[];
  desired: HarnessResource[];
  initialPlan: ReconciliationPlan;
  plan: ReconciliationPlan;
  /** Variables that stand for a literal credential in a tool's own file. */
  hiddenVariables: string[];
  /** Secrets left out of what was read. `copied`: from something this plan copies into harness.yaml. */
  removedSecrets: Array<RemovedSecret & { copied: boolean }>;
}

export function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

/** Map process.platform onto the three platforms core's observe layer
 * understands. Everything Node reports beyond darwin/win32 (freebsd, aix,
 * sunos, ...) uses linux-style config paths — the closest model core has. */
export function currentPlatform(): ObserveOptions["platform"] {
  const platform = process.platform;
  if (platform === "darwin" || platform === "win32") return platform;
  return "linux";
}

/**
 * The one place the CLI builds ObserveOptions, so every command sees the same
 * installed surfaces: PATH binaries count (`which`) as well as config paths.
 */
export function cliObserveOptions(
  projectRoot: string | null,
  homeRoot: string,
  cwd?: string,
): ObserveOptions {
  const runner = new NodeProcessRunner(cwd);
  return {
    projectRoot,
    homeRoot,
    platform: currentPlatform(),
    which: (command) => runner.which(command),
  };
}

/**
 * Hint appended to unknown-target errors when the id is a legacy surface
 * spelling renamed by protocol v2.1 (e.g. `copilot` → `copilot-vscode`).
 * Includes a leading space so it can be interpolated directly after the id.
 */
export function legacyTargetHint(target: string): string {
  const renamed = LEGACY_SURFACE_RENAMES[target];
  return renamed ? ` (did you mean ${renamed}?)` : "";
}

export function parseTargets(value?: string): SurfaceId[] {
  if (!value || value === "all") return [...ALL_TARGETS];
  const selected = value.split(",").map((entry) => resolveTargetAlias(entry.trim()) as SurfaceId);
  const unknown = selected.filter((target) => !ALL_TARGETS.includes(target));
  if (unknown.length > 0) {
    const listed = unknown.map((target) => `${target}${legacyTargetHint(target)}`).join(", ");
    throw new Error(`unknown target(s): ${listed}; expected ${ALL_TARGETS.join(", ")}, ${ALIAS_NAMES} or all`);
  }
  return [...new Set(selected)];
}

export function parseResolutions(values: string[] | undefined): ReconciliationResolution[] {
  return (values ?? []).map((value) => {
    const separator = value.lastIndexOf("=");
    if (separator < 1) throw new Error(`invalid resolution '${value}'; expected conflict-id=choice`);
    const resolution = value.slice(separator + 1) as ReconciliationResolution["resolution"];
    if (!["use-current", "use-desired", "use-base", "skip"].includes(resolution)) {
      throw new Error(`invalid resolution '${resolution}' in '${value}'`);
    }
    return { conflictId: value.slice(0, separator), resolution };
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function readProfile(
  path: string,
  scope: HarnessScope,
  optional = false,
): Promise<LayeredHarnessProfile | null> {
  const absolute = resolve(path);
  if (!(await exists(absolute))) {
    if (optional) return null;
    throw new Error(`no harness profile found at ${absolute}`);
  }
  const content = await readFile(absolute, "utf8");
  const { config } = parseHarness(content);
  const validation = validateHarness(config);
  if (!validation.valid) {
    throw new Error(
      `${absolute} is invalid:\n${validation.errors.map((error) => `  ${error.path}: ${error.message}`).join("\n")}`,
    );
  }
  if (config.scope && config.scope !== scope) {
    throw new Error(`${absolute} declares scope '${config.scope}' but was selected as '${scope}'`);
  }
  return { scope, config, source: absolute };
}

export interface PersonalProfileSource {
  /** Where the profile is read from: the new path, or the legacy one when only that exists. */
  readPath: string;
  /** Where the profile is written. Always the new path. */
  writePath: string;
  /** True when `readPath` is the legacy `~/.claude/harness.yaml`. */
  legacy: boolean;
  /** True when both files exist: the new one is read, the legacy one is ignored. */
  legacyIgnored: boolean;
}

/**
 * The personal profile: `~/.harness/harness.yaml`, or the legacy
 * `~/.claude/harness.yaml` when only that exists. The new file wins when both
 * do. The legacy file is never written or deleted.
 */
export async function resolvePersonalProfile(home: string): Promise<PersonalProfileSource> {
  const writePath = resolve(home, PERSONAL_PROFILE_PATH);
  const legacyPath = resolve(home, LEGACY_PERSONAL_PROFILE_PATH);
  const legacyExists = await exists(legacyPath);
  if (await exists(writePath)) return { readPath: writePath, writePath, legacy: false, legacyIgnored: legacyExists };
  if (legacyExists) return { readPath: legacyPath, writePath, legacy: true, legacyIgnored: false };
  return { readPath: writePath, writePath, legacy: false, legacyIgnored: false };
}

export const LEGACY_PROFILE_IGNORED_NOTICE =
  "~/.claude/harness.yaml is ignored because ~/.harness/harness.yaml exists.";

let warnedLegacy = false;
let warnedIgnored = false;

/** Print the legacy-profile notice for `source`, at most once per process each. */
export function announcePersonalProfile(source: PersonalProfileSource): void {
  if (source.legacy && !warnedLegacy) {
    warnedLegacy = true;
    console.warn(LEGACY_PERSONAL_PROFILE_WARNING);
  }
  if (source.legacyIgnored && !warnedIgnored) {
    warnedIgnored = true;
    console.warn(LEGACY_PROFILE_IGNORED_NOTICE);
  }
}

/** Test hook: forget which notices this process already printed. */
export function resetPersonalProfileNotices(): void {
  warnedLegacy = false;
  warnedIgnored = false;
}

export async function loadProfiles(projectPath: string, flags: LayerFlags): Promise<LayeredHarnessProfile[]> {
  const fs = new NodeFsProvider();
  const home = await fs.homedir();
  const profiles: LayeredHarnessProfile[] = [];
  if (flags.organization) profiles.push((await readProfile(flags.organization, "organization"))!);
  let personalPath = flags.personal;
  if (!personalPath) {
    const source = await resolvePersonalProfile(home);
    personalPath = source.readPath;
    announcePersonalProfile(source);
  }
  const personal = await readProfile(personalPath, "personal", !flags.personal);
  if (personal) profiles.push(personal);
  profiles.push((await readProfile(projectPath, "project"))!);
  if (flags.session) profiles.push((await readProfile(flags.session, "session"))!);
  return profiles;
}

async function readState(root: string): Promise<PortabilityState> {
  const path = resolve(root, ".harness/state.json");
  return (await exists(path)) ? readPortabilityState(await readFile(path, "utf8")) : EMPTY_PORTABILITY_STATE;
}

function normalizeCapturedIdentity(
  resources: HarnessResource[],
  base: HarnessResource[],
): HarnessResource[] {
  const byAlias = new Map(base.map((resource) => [`${resource.identity.kind}\0${resource.alias}`, resource]));
  return resources.map((resource) => {
    const previous = byAlias.get(`${resource.identity.kind}\0${resource.alias}`);
    if (!previous || stableSerialize(previous.value) !== stableSerialize(resource.value)) return resource;
    return {
      ...resource,
      identity: previous.identity,
      revision: previous.revision,
      scope: previous.scope,
    };
  });
}

export async function retainManagedSourceOnlyResources(
  root: string,
  current: HarnessResource[],
  state: PortabilityState,
  targets: SurfaceId[],
): Promise<HarnessResource[]> {
  const result = [...current];
  const keyFor = (resource: HarnessResource) => `${resource.identity.kind}\0${resource.alias}`;
  const ownershipIntact = async (owned: PortabilityState["ownership"]): Promise<boolean> =>
    owned.length > 0 && (await Promise.all(owned.map(async (entry) => {
      const content = await readOptional(resolve(root, entry.path));
      return content !== null && `sha256:${computeFileHash(content)}` === entry.digest;
    }))).every(Boolean);

  // Importers for some targets only see the native settings file, not the
  // individual MCP entries. Do not re-import our own unchanged output as
  // vendor configuration or mistake an absent observation for a deletion.
  const managedConfig = state.ownership.filter(entry =>
    entry.managed && ["mcp-servers", "mcp-permissions", "permissions"].includes(entry.slot));
  const intactPaths = new Set<string>();
  for (const entry of managedConfig) {
    if (await ownershipIntact([entry])) intactPaths.add(entry.path);
  }
  for (let index = result.length - 1; index >= 0; index--) {
    const resource = result[index];
    if (resource.identity.kind !== "native-extension" ||
        state.lastApplied.some(base => keyFor(base) === keyFor(resource))) continue;
    const block = parseNativeExtensionBlock(resource.value);
    if (!block.files?.length && !block.omitted?.length && block.settings?.length &&
        block.settings.every(setting => intactPaths.has(setting.path))) {
      result.splice(index, 1);
    }
  }
  const indexByKey = new Map(result.map((resource, index) => [keyFor(resource), index]));
  for (const base of state.lastApplied) {
    const key = keyFor(base);
    const managedSkill = base.identity.kind === "skill"
      ? state.ownership.filter((owned) =>
          owned.slot === "skills" && owned.path.split(/[\\/]+/).includes(base.alias))
      : [];
    const managedInstructions = base.identity.kind === "instructions"
      ? state.ownership.filter((owned) => ["operational", "behavioral", "identity"].includes(owned.slot))
      : [];
    const managedBytesIntact = await ownershipIntact(
      managedSkill.length > 0 ? managedSkill : managedInstructions,
    );
    const currentIndex = indexByKey.get(key);
    if (currentIndex !== undefined) {
      const currentResource = result[currentIndex];
      const currentSkillDigest = base.identity.kind === "skill"
        ? (currentResource.value as { integrity?: { sha256?: string } }).integrity?.sha256
        : undefined;
      const deployedSkillEntries = managedSkill.length > 0
        ? managedSkill.map((owned) => {
            const segments = owned.path.split(/[\\/]+/);
            const aliasIndex = segments.lastIndexOf(base.alias);
            return {
              path: segments.slice(aliasIndex + 1).join("/"),
              digest: owned.digest.slice("sha256:".length),
            };
          })
        : undefined;
      // A pin made before the byte-order digest still matches through the legacy form.
      const skillDigestMatches = deployedSkillEntries === undefined
        ? currentSkillDigest === undefined
        : currentSkillDigest !== undefined && matchesSkillDirectoryDigest(deployedSkillEntries, currentSkillDigest);
      if (
        managedBytesIntact &&
        (base.identity.kind !== "skill" || skillDigestMatches)
      ) {
        result[currentIndex] = base;
      }
      continue;
    }
    const sourceOnly = targets.every((target) => capabilityForResource(target, base, "capture") !== "native");
    // A codec can decline a particular server even on a target with an MCP
    // store. An unapplied server has no file whose absence could be a deletion.
    const managedMcp = base.identity.kind === "mcp-server" &&
      !managedConfig.some(entry => entry.slot !== "permissions" && !intactPaths.has(entry.path));
    // No permission file was written for a source-only policy such as
    // Claude ask-only rules. Absence from native capture is expected.
    const unwrittenPolicy = base.identity.kind === "permissions" &&
      !managedConfig.some(entry => entry.slot !== "mcp-servers" && targets.includes(entry.target));
    if (sourceOnly || managedBytesIntact || managedMcp || unwrittenPolicy) {
      result.push(base);
      indexByKey.set(key, result.length - 1);
    }
  }
  return result;
}

// File ownership does not confer ownership of surrounding text or other profiles.
export function ownedBlock(text: string, owned: PortabilityState["ownership"][number]): ReturnType<typeof findMarkerBlock> {
  const name = owned.markerName ?? "resolved";
  const block = findMarkerBlock(text, name, owned.slot);
  const lines = text.split("\n").map(line => line.trim());
  const tag = "harness:" + name + ":" + owned.slot + " -->";
  const count = lines.filter(line => line === "<!-- BEGIN " + tag || line === "<!-- END " + tag).length;
  if (count && (!block || count !== 2 || /<!-- (BEGIN|END) harness:/.test(block.content))) {
    throw new Error("Ambiguous managed instructions in " + owned.path);
  }
  return block;
}

async function captureModifiedManagedInstructions(
  root: string,
  current: HarnessResource[],
  state: PortabilityState,
  targets: SurfaceId[],
): Promise<HarnessResource[]> {
  const result = new Map(current.map((resource) => [`${resource.identity.kind}\0${resource.alias}`, resource]));
  const selectedTargets = new Set(targets);
  for (const base of state.lastApplied.filter((resource) => resource.identity.kind === "instructions")) {
    const resourceKey = `${base.identity.kind}\0${base.alias}`;
    const existing = result.get(resourceKey);
    const value = { ...(base.value as Record<string, unknown>), ...(existing?.value as Record<string, unknown> | undefined) };
    let modified = false;
    for (const owned of state.ownership.filter((entry) =>
      selectedTargets.has(entry.target) && ["operational", "behavioral", "identity"].includes(entry.slot))) {
      const content = await readOptional(resolve(root, owned.path));
      if (content === null || `sha256:${computeFileHash(content)}` === owned.digest) continue;
      const block = ownedBlock(content, owned);
      if (!block) continue;
      let marker = block.content;
      if (owned.slot === "operational" && owned.target !== "claude-code") {
        const permissions = state.lastApplied.find(r => r.identity.kind === "permissions")?.value as HarnessConfig["permissions"];
        const generated = permissions && buildPermissionsText(permissions);
        if (generated && marker.endsWith("\n\n" + generated)) marker = marker.slice(0, -generated.length - 2);
      }
      if ((base.value as Record<string, unknown>)[owned.slot] === marker) {
        result.set(resourceKey, base);
        continue;
      }
      const clean = maskProse(marker);
      if ((base.value as Record<string, unknown>)[owned.slot] === clean) {
        result.set(resourceKey, base);
        continue;
      }
      value[owned.slot] = clean;
      modified = true;
    }
    if (modified) {
      result.set(resourceKey, {
        ...base,
        value,
        provenance: { ...base.provenance, file: "native-peer", adapter: "managed-marker" },
      });
    }
  }
  return [...result.values()];
}

export async function buildReconciliationContext(
  projectPath: string,
  flags: LayerFlags,
): Promise<ReconciliationContext> {
  const absoluteProjectPath = resolve(projectPath);
  const root = dirname(absoluteProjectPath);
  const targets = parseTargets(flags.target);
  const profiles = await loadProfiles(absoluteProjectPath, flags);
  const projectProfile = profiles.find((profile) => profile.scope === "project")!;
  const layerResult = resolveProfileLayers(profiles, targets);
  const state = await readState(root);
  const fs = new NodeFsProvider(root);
  const { importProjectValidated, referenceNativeSecrets, sameNativeExtension, variableNames } = await import("@harness-kit/core");
  const capture = await importProjectValidated({
    fs,
    name: inferredProfileName(root),
    description: "Current native harness peer state captured for reconciliation.",
  });
  // A literal credential in a tool's file must not reach harness.yaml, and is
  // not a second edit when harness.yaml names a variable in its place.
  const known = [...state.lastApplied, ...layerResult.resources];
  const native = referenceNativeSecrets(capture.harnessConfig, {
    servers: known.filter(resource => resource.identity.kind === "mcp-server")
      .map(resource => ({ name: resource.alias, value: resource.value })),
    env: known.filter(resource => resource.identity.kind === "env").map(resource => resource.value as EnvDeclaration),
    other: known.filter(resource => ["instructions", "permissions"].includes(resource.identity.kind)).map(resource => resource.value),
  });
  for (const [target, block] of Object.entries(native.config.vendor ?? {})) {
    const same = known.find(resource => resource.identity.kind === "native-extension" && resource.alias === target &&
      sameNativeExtension(parseNativeExtensionBlock(block), parseNativeExtensionBlock(resource.value)));
    if (same) native.config.vendor = { ...native.config.vendor, [target]: same.value } as HarnessConfig["vendor"];
  }
  // Native MCP references tell us the name, never the declaration's original
  // description or sensitivity. Only import placeholders for newly seen names.
  const declaredNames = new Set(known
    .filter(resource => resource.identity.kind === "env")
    .map(resource => resource.alias));
  const capturedCurrent = normalizeCapturedIdentity(
    profileToResources({ scope: "project", config: native.config, source: "native-peer" })
      .filter(resource => resource.identity.kind !== "env" || !declaredNames.has(resource.alias)),
    // On initial capture the same project value has a native-peer source.
    // Reuse its profile identity only for identical, locally sourced values.
    // A prior base always takes precedence so divergent edits still conflict.
    [
      ...layerResult.resources.filter(resource =>
        resource.scope === "project" && resource.identity.source === `profile:${absoluteProjectPath}`),
      ...state.lastApplied,
    ],
  );
  const retainedCurrent = await retainManagedSourceOnlyResources(root, capturedCurrent, state, targets);
  const current = await captureModifiedManagedInstructions(root, retainedCurrent, state, targets);
  // Manual cleanup is the required completion of a retired policy. It is
  // not a second competing edit to an unsupported replacement rule.
  const priorPolicy = state.lastApplied.find(r => r.identity.kind === "permissions");
  if (priorPolicy && !current.some(r => r.identity.kind === "permissions") &&
      layerResult.resources.some(r => r.identity.kind === "permissions")) {
    const effective = resourcesToProfile(layerResult.resources, { metadata: { name: "resolved", description: "Effective settings" }, scope: "project" });
    const retired = await checkRetiredSettings(effective, targets, fs, currentPlatform());
    if (retired.some(e => e.kind === "permissions" && e.status === "ok")) current.push(priorPolicy);
  }
  const initial = reconcileResources({
    base: state.lastApplied,
    current,
    desired: layerResult.resources,
    targets,
    conflicts: layerResult.conflicts,
  });
  const resolutions = parseResolutions(flags.resolve);
  const resolved = resolutions.length > 0 ? resolveReconciliationPlan(initial, resolutions) : initial;
  // Declare a generated variable only when the tool's version of its server is used.
  const skipped = new Set(resolutions.filter(entry => entry.resolution === "skip").map(entry => entry.conflictId));
  const copied = [
    ...resolved.operations.filter(entry => entry.direction === "capture-current").map(entry => entry.current),
    ...initial.conflicts.filter(entry => skipped.has(entry.id)).map(entry => entry.current),
  ];
  const secretUrl = copied.find(entry => entry?.identity.kind === "mcp-server" && native.secretUrls.includes(entry.alias));
  if (secretUrl) {
    throw new Error(
      `a tool's own file has a password or key in the URL of MCP server '${secretUrl.alias}', and apply would copy it. ` +
      "Send the key in a header instead, or make the URL in that file match harness.yaml. Nothing was changed.",
    );
  }
  const used = variableNames([
    ...copied,
    ...resolved.conflicts.map(entry => entry.current),
  ].filter(resource => resource?.identity.kind === "mcp-server").map(resource => resource!.value));
  const unused = new Set(native.added.filter(name => !used.has(name)));
  const plan = unused.size === 0 ? resolved : {
    ...resolved,
    operations: resolved.operations.filter(entry => entry.identity.kind !== "env" || !unused.has(entry.alias)),
  };
  return {
    root,
    targets,
    profiles,
    projectProfile,
    state,
    current,
    desired: layerResult.resources,
    initialPlan: initial,
    plan,
    hiddenVariables: native.variables,
    removedSecrets: native.removed.map(entry => ({
      ...entry,
      copied: entry.path.startsWith("mcp-servers.") || plan.operations.some(operation =>
        operation.direction === "capture-current" && operation.identity.kind === entry.path.split(".")[0]),
    })),
  };
}

export function relativeInside(root: string, path: string): string {
  const absolute = isAbsolute(path) ? path : resolve(root, path);
  const candidate = relative(root, absolute);
  if (!candidate || candidate.startsWith("..") || isAbsolute(candidate)) {
    throw new Error(`path must be inside ${root}: ${path}`);
  }
  return candidate;
}

export async function readOptional(path: string): Promise<string | null> {
  return (await exists(path)) ? readFile(path, "utf8") : null;
}

const RESOLUTION_HELP: Record<ReconciliationResolution["resolution"], string> = {
  "use-current": "keep the tool's version and copy it to harness.yaml",
  "use-desired": "keep the version in harness.yaml; change the tool's file too, or a later apply can read it back",
  "use-base": "go back to the last applied version",
  skip: "use the tool's version this time and leave harness.yaml as it is",
};

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Why a plan is blocked and what unblocks it, for a person to read. Holds no resource values. */
export function describeBlockedPlan(plan: ReconciliationPlan): string {
  const lines: string[] = [];
  if (plan.conflicts.length > 0) {
    lines.push(`apply is blocked by unresolved conflicts: ${plan.conflicts.map((conflict) => conflict.id).join(", ")}`);
    for (const conflict of plan.conflicts) {
      const { kind } = conflict.identity;
      const name = kind === conflict.alias ? kind : `${kind} '${conflict.alias}'`;
      lines.push("", conflict.reason !== "divergent-change"
        ? `${name}: ${conflict.detail}.`
        : conflict.base
          ? `${name}: both harness.yaml and a tool's own file changed since the last apply.`
          : `${name}: harness.yaml has one version and a tool's own file has another.`);
      lines.push(conflict.reason === "divergent-change"
        ? "Make the two match, or run the command again with one of these:"
        : "Fix it in the profile, or run the command again with:");
      for (const choice of conflict.allowedResolutions) {
        const help = conflict.reason === "divergent-change" ? `\n      ${RESOLUTION_HELP[choice]}` : "";
        lines.push(`  --resolve ${shellQuote(`${conflict.id}=${choice}`)}${help}`);
      }
    }
    return lines.join("\n");
  }
  lines.push("apply is blocked by unsupported losses");
  for (const report of plan.losses.filter((entry) => !entry.portable)) {
    for (const loss of report.losses.filter((entry) => !entry.recoverable)) {
      lines.push(`  ${report.target}: ${loss.resource.kind} '${loss.resource.name}': ${loss.detail}`);
    }
  }
  return lines.join("\n");
}

export function summarizePlan(plan: ReconciliationPlan): Record<string, unknown> {
  return {
    blocked: plan.blocked,
    operations: plan.operations.map((operation) => ({
      kind: operation.identity.kind,
      source: operation.identity.source,
      name: operation.identity.name,
      alias: operation.alias,
      direction: operation.direction,
    })),
    conflicts: plan.conflicts.map((conflict) => ({
      id: conflict.id,
      reason: conflict.reason,
      resource: conflict.identity,
      alias: conflict.alias,
      scope: conflict.scope,
      affectedTargets: conflict.affectedTargets,
      allowedResolutions: conflict.allowedResolutions,
      base: conflict.base?.revision,
      current: conflict.current?.revision,
      desired: conflict.desired?.revision,
      detail: conflict.detail,
    })),
    losses: plan.losses,
  };
}

export function configWithResolvedLocalSources(
  config: HarnessConfig,
  resources: HarnessResource[],
): HarnessConfig {
  const localPath = (resource: HarnessResource): string | undefined => {
    const value = resource.value as { source?: string };
    if (!value.source?.startsWith("./") || !resource.provenance.file) return value.source;
    return resolve(dirname(resource.provenance.file), value.source);
  };
  const byKindAndName = new Map(
    resources.map((resource) => [`${resource.identity.kind}\0${resource.alias}`, resource]),
  );
  return {
    ...config,
    ...(config.plugins
      ? {
          plugins: config.plugins.map((plugin) => {
            const resource = byKindAndName.get(`plugin\0${plugin.name}`);
            return resource ? { ...plugin, source: localPath(resource) ?? plugin.source } : plugin;
          }),
        }
      : {}),
    ...(config.skills
      ? {
          skills: config.skills.map((skill) => {
            const resource = byKindAndName.get(`skill\0${skill.name}`);
            const source = resource ? localPath(resource) : skill.source;
            return source ? { ...skill, source } : skill;
          }),
        }
      : {}),
  };
}
