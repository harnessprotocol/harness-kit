import { resolve } from "node:path";
import { stringify } from "yaml";
import {
  applyFileTransaction,
  capabilityForResource,
  checkRetiredSettings,
  compile,
  computeFileHash,
  describeRemovedSecrets,
  digestValue,
  nextPortabilityState,
  parseNativeExtensionBlock,
  profileToResources,
  resourcesToProfile,
  stableSerialize,
  writeLockFile,
  writePortabilityState,
} from "@harness-kit/core";
import type {
  HarnessResource,
  OwnershipFingerprint,
  ReconciliationConflict,
  ReconciliationOperation,
  ReconciliationPlan,
  ReconciliationResolution,
  SurfaceId,
  TransactionFileChange,
} from "@harness-kit/core";
import { NodeFsProvider } from "@harness-kit/core/node";
import {
  buildReconciliationContext,
  ownedBlock,
  currentPlatform,
  describeBlockedPlan,
  configWithResolvedLocalSources,
  parseResolutions,
  readOptional,
  relativeInside,
  summarizePlan,
  timestamp,
} from "./portability-common.js";

interface ApplyFlags {
  organization?: string;
  personal?: string;
  session?: string;
  target?: string;
  resolve?: string[];
  adopt?: boolean;
  yes?: boolean;
  json?: boolean;
}

interface ApplyOptions {
  resourceKind?: HarnessResource["identity"]["kind"];
  additionalChanges?: TransactionFileChange[];
  quiet?: boolean;
}

export interface ApplyOutcome {
  applied: boolean;
  manifestPath?: string;
  files: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `hidden` variables replace a literal a tool uses now, so an unset one would break that tool. */
function localEnvironmentWarnings(resources: HarnessResource[], hidden: string[]): string[] {
  const warnings: string[] = [];
  const missing: string[] = [];
  for (const resource of resources.filter((entry) => entry.identity.kind === "env")) {
    const declaration = resource.value as { name?: string; required?: boolean; default?: string };
    if (!declaration.name || process.env[declaration.name] !== undefined || declaration.default !== undefined) continue;
    if (declaration.required || hidden.includes(declaration.name)) missing.push(declaration.name);
    else warnings.push(`optional local environment variable ${declaration.name} is not set`);
  }
  if (missing.length > 0) {
    throw new Error(
      `required local environment variable(s) are not set: ${missing.join(", ")}; secret values remain outside Harness Kit. ` +
      "Set them in your shell, then run the command again.",
    );
  }
  return warnings;
}

function stableOwnership(entries: OwnershipFingerprint[]): string {
  return stableSerialize(entries.map(entry => stableSerialize(entry)).sort());
}

function key(resource: Pick<HarnessResource, "identity" | "alias">): string {
  return `${resource.identity.kind}\0${resource.alias}`;
}

function selectFinalResources(
  desired: HarnessResource[],
  operations: ReconciliationOperation[],
  conflicts: ReconciliationConflict[],
  resolutions: ReconciliationResolution[],
): HarnessResource[] {
  const selected = new Map(desired.map((resource) => [key(resource), resource]));
  for (const operation of operations) {
    const resource = operation.desired ?? operation.current ?? operation.base;
    if (!resource) continue;
    if (operation.direction === "capture-current") {
      if (operation.current) selected.set(key(resource), operation.current);
      else selected.delete(key(resource));
    } else if (operation.direction === "delete-native" || operation.direction === "delete-portable") {
      selected.delete(key(resource));
    } else if (operation.direction === "apply-desired" && operation.desired) {
      selected.set(key(resource), operation.desired);
    }
  }
  const byId = new Map(resolutions.map((resolution) => [resolution.conflictId, resolution.resolution]));
  for (const conflict of conflicts) {
    const resolution = byId.get(conflict.id);
    if (!resolution) continue;
    const candidate =
      resolution === "use-desired"
        ? conflict.desired
        : resolution === "use-base"
          ? conflict.base
          : conflict.current;
    const resource = candidate ?? conflict.desired ?? conflict.current ?? conflict.base;
    if (!resource) continue;
    if (candidate) selected.set(key(resource), candidate);
    else selected.delete(key(resource));
  }
  return [...selected.values()];
}

function resourcesForState(
  selected: HarnessResource[],
  conflicts: ReconciliationConflict[],
  resolutions: ReconciliationResolution[],
): HarnessResource[] {
  const result = new Map(selected.map((resource) => [key(resource), resource]));
  const choices = new Map(resolutions.map((resolution) => [resolution.conflictId, resolution.resolution]));
  for (const conflict of conflicts) {
    if (choices.get(conflict.id) !== "skip") continue;
    const identity = conflict.base ?? conflict.current ?? conflict.desired;
    if (!identity) continue;
    if (conflict.base) result.set(key(identity), conflict.base);
    else result.delete(key(identity));
  }
  return [...result.values()];
}

function projectProfileAfterCaptures(
  projectResources: HarnessResource[],
  operations: ReconciliationOperation[],
  conflicts: ReconciliationConflict[],
  resolutions: ReconciliationResolution[],
): HarnessResource[] | null {
  const selected = new Map(projectResources.map((resource) => [key(resource), resource]));
  let changed = false;
  const capture = (resource: HarnessResource | undefined) => {
    if (!resource) return;
    selected.set(key(resource), { ...resource, scope: "project" });
    changed = true;
  };
  for (const operation of operations) {
    if (operation.direction === "capture-current") capture(operation.current);
    if (operation.direction === "delete-portable" && operation.desired?.scope === "project") {
      selected.delete(key(operation.desired));
      changed = true;
    }
  }
  const byId = new Map(resolutions.map((resolution) => [resolution.conflictId, resolution.resolution]));
  for (const conflict of conflicts) {
    const resolution = byId.get(conflict.id);
    if (resolution === "use-current") {
      if (conflict.current) capture(conflict.current);
      else if (conflict.desired?.scope === "project") {
        selected.delete(key(conflict.desired));
        changed = true;
      }
    }
    if (resolution === "use-base" && conflict.desired?.scope === "project" && conflict.base) {
      selected.set(key(conflict.desired), { ...conflict.base, scope: "project" });
      changed = true;
    }
  }
  return changed ? [...selected.values()] : null;
}

async function planNativeFiles(
  root: string,
  targets: SurfaceId[],
  resources: HarnessResource[],
  adopt: boolean,
  priorOwnership: OwnershipFingerprint[],
  profileName: string,
): Promise<{ changes: TransactionFileChange[]; ownership: OwnershipFingerprint[]; warnings: string[] }> {
  const fs = new NodeFsProvider(root);
  const byPath = new Map<string, { content: string; targets: Set<SurfaceId>; slot: string }>();
  const warnings: string[] = [];

  for (const target of targets) {
    const deployable = resources.filter((resource) => {
      // The compiler validates declarations even when it emits no env file.
      if (resource.identity.kind === "env") return true;
      const level = capabilityForResource(target, resource, "apply");
      if (resource.identity.kind === "mcp-server" && level === "source-only") {
        warnings.push(`${target}: skipped MCP server '${resource.alias}' (no managed project MCP file).`);
      }
      return level === "native" || level === "translated";
    });
    const profile = resourcesToProfile(deployable, {
      metadata: { name: profileName, description: "Resolved layered harness profile." },
      scope: "project",
    });
    const compileConfig = configWithResolvedLocalSources(profile, deployable);
    const result = await compile(stringify(compileConfig, { lineWidth: 0 }), [target], fs, {
      dryRun: true,
      force: true,
      platform: currentPlatform(),
    });
    warnings.push(...result.warnings, ...result.skippedPlugins);
    for (const file of result.files) {
      if (file.action === "needs-confirmation" && !adopt) {
        throw new Error(`${file.path} is unowned or user-modified; preview it and re-run with --adopt to claim it`);
      }
      if (file.action === "skip") continue;
      const existing = byPath.get(file.path);
      if (existing && existing.content !== file.content) {
        throw new Error(`targets disagree on shared native file ${file.path}; apply them separately`);
      }
      if (existing) existing.targets.add(target);
      else byPath.set(file.path, { content: file.content, targets: new Set([target]), slot: file.slot });
    }
    for (const resource of deployable.filter((entry) =>
      entry.identity.kind === "native-extension" && entry.nativeTarget === target)) {
      const extension = parseNativeExtensionBlock(resource.value);
      for (const omitted of extension.omitted ?? []) {
        warnings.push(`${target}: ${omitted.path} was not captured: ${omitted.reason}`);
      }
      for (const setting of extension.settings ?? []) {
        const planned = byPath.get(setting.path);
        const current = planned?.content ?? await readOptional(resolve(root, setting.path));
        let existing: Record<string, unknown> = {};
        if (current) {
          try {
            existing = JSON.parse(current) as Record<string, unknown>;
          } catch {
            throw new Error(`cannot merge native settings into invalid JSON file ${setting.path}`);
          }
        }
        const merged: Record<string, unknown> = { ...existing, ...setting.value };
        // Keep the entries a capture left out for holding a secret: harness.yaml never had them.
        for (const key of ["env", "hooks"]) {
          const mine = existing[key];
          if (!isRecord(mine) || !isRecord(merged[key])) continue;
          const left = Object.entries(mine).filter(([name]) =>
            extension.omitted?.some((entry) => entry.path === `${setting.path}:${key}.${name}`));
          if (left.length > 0) merged[key] = { ...Object.fromEntries(left), ...merged[key] };
        }
        const content = `${JSON.stringify(merged, null, 2)}\n`;
        if (planned) {
          planned.content = content;
          planned.targets.add(target);
          planned.slot = "native-extension";
        } else {
          byPath.set(setting.path, { content, targets: new Set([target]), slot: "native-extension" });
        }
      }
      for (const file of extension.files ?? []) {
        const planned = byPath.get(file.path);
        if (planned && planned.content !== file.content) {
          throw new Error(`native extension collides with normalized output at ${file.path}`);
        }
        if (planned) planned.targets.add(target);
        else byPath.set(file.path, { content: file.content, targets: new Set([target]), slot: "native-extension" });
      }
    }
  }

  const changes: TransactionFileChange[] = [];
  const ownership: OwnershipFingerprint[] = [];
  for (const [path, file] of byPath) {
    const before = await readOptional(resolve(root, path));
    if (before !== null && before !== file.content && file.slot === "native-extension" && !adopt) {
      const managed = [...file.targets].some((target) => priorOwnership.some((owned) =>
        owned.managed &&
        owned.path === path &&
        owned.target === target &&
        owned.digest === `sha256:${computeFileHash(before)}`));
      if (!managed) {
        throw new Error(`${path} is an unowned or user-modified native extension; preview it and re-run with --adopt to claim it`);
      }
    }
    if (before !== file.content) changes.push({ path, before, after: file.content });
    for (const target of file.targets) {
      ownership.push({
        path,
        target,
        slot: file.slot,
        digest: `sha256:${computeFileHash(file.content)}`,
        managed: true,
        ...(["operational", "behavioral", "identity", "constraints"].includes(file.slot)
          ? { markerName: profileName } : {}),
      });
    }
  }
  return { changes, ownership, warnings };
}

function filterPlan(plan: ReconciliationPlan, kind: HarnessResource["identity"]["kind"]): ReconciliationPlan {
  const operations = plan.operations.filter((operation) => operation.identity.kind === kind);
  const conflicts = plan.conflicts.filter((conflict) => conflict.identity.kind === kind);
  const losses = plan.losses.map((report) => {
    const filtered = report.losses.filter((loss) => loss.resource.kind === kind);
    return { ...report, losses: filtered, portable: filtered.every((loss) => loss.recoverable) };
  });
  return {
    operations,
    conflicts,
    losses,
    blocked: conflicts.length > 0 || losses.some((report) => !report.portable),
  };
}

export async function applyCommand(path: string, flags: ApplyFlags, options: ApplyOptions = {}): Promise<ApplyOutcome> {
  const context = await buildReconciliationContext(path, flags);
  const resolutions = parseResolutions(flags.resolve);
  const plan = options.resourceKind ? filterPlan(context.plan, options.resourceKind) : context.plan;
  const initialConflicts = options.resourceKind
    ? context.initialPlan.conflicts.filter((conflict) => conflict.identity.kind === options.resourceKind)
    : context.initialPlan.conflicts;
  const desired = options.resourceKind
    ? context.desired.filter((resource) => resource.identity.kind === options.resourceKind)
    : context.desired;
  if (plan.blocked) throw new Error(describeBlockedPlan(plan));

  const resources = selectFinalResources(
    desired,
    plan.operations,
    initialConflicts,
    resolutions,
  );
  const environmentWarnings = localEnvironmentWarnings(resources, context.hiddenVariables);
  const native = await planNativeFiles(
    context.root,
    context.targets,
    resources,
    Boolean(flags.adopt),
    context.state.ownership,
    context.projectProfile.config.metadata?.name ?? "default",
  );
  // Writing the permissions back takes the rule out of the tool's own file too.
  const rewritesRules = native.changes.some(change => change.path === ".claude/settings.json");
  native.warnings.push(...environmentWarnings, ...describeRemovedSecrets(context.removedSecrets
    .filter(entry => entry.copied || (rewritesRules && entry.path.startsWith("permissions.")))));
  const plannedPaths = new Set(native.ownership.map((entry) => entry.path));
  const selectedTargets = new Set(context.targets);
  const ownedInScope = context.state.ownership.filter((owned) =>
    selectedTargets.has(owned.target) &&
    (options.resourceKind !== "skill" || owned.slot === "skills"));
  const retired = options.resourceKind ? [] : await checkRetiredSettings(
    resourcesToProfile(resources, { metadata: { name: "resolved", description: "Effective settings" }, scope: "project" }),
    context.targets, new NodeFsProvider(context.root), currentPlatform(),
  );
  const stale = retired.find(entry => entry.status === "drift");
  if (stale) throw new Error("Review shared settings in " + stale.path + " and remove " + stale.name + " before applying. The file was preserved.");
  for (const owned of ownedInScope) {
    if (plannedPaths.has(owned.path)) continue;
    const before = await readOptional(resolve(context.root, owned.path));
    if (before === null) continue;
    // Some store writers return no changes for an identical entry. These
    // files also hold user settings. Never unlink the entire shared file.
    if (["mcp-servers", "mcp-permissions", "permissions"].includes(owned.slot)) {
      const wanted = resources.some(resource =>
        (owned.slot !== "permissions" && resource.identity.kind === "mcp-server") ||
        (owned.slot !== "mcp-servers" && resource.identity.kind === "permissions"));
      if (owned.slot !== "mcp-permissions" && retired.some(entry =>
        entry.target === owned.target && entry.path === owned.path && entry.status === "ok") &&
        (!wanted || owned.slot === "permissions")) continue;
      if (wanted && owned.digest === "sha256:" + computeFileHash(before)) {
        native.ownership.push(owned);
      } else {
        throw new Error("Review shared settings in " + owned.path + " before removing managed entries. The file was preserved.");
      }
      continue;
    }
    if (`sha256:${computeFileHash(before)}` !== owned.digest) {
      throw new Error(`refusing to remove user-modified managed file ${owned.path}`);
    }
    if (["operational", "behavioral", "identity", "constraints"].includes(owned.slot)) {
      const block = ownedBlock(before, owned);
      if (!block) throw new Error("Cannot locate managed instructions in " + owned.path);
      const lines = before.split("\n");
      lines.splice(block.startLine, block.endLine - block.startLine + 1);
      native.changes.push({ path: owned.path, before, after: lines.join("\n") || null });
    } else {
      native.changes.push({ path: owned.path, before, after: null });
    }
  }

  const nativePaths = native.changes.map(change => change.path);
  const applyTimestamp = timestamp();
  const manifestPath = `.harness/backups/${applyTimestamp}/transaction.json`;
  const scopedPersistentResources = resources.filter((resource) => resource.scope !== "session");
  const stateResources = resourcesForState(scopedPersistentResources, initialConflicts, resolutions);
  const persistentResources = options.resourceKind
    ? [
        ...context.state.lastApplied.filter((resource) => resource.identity.kind !== options.resourceKind),
        ...stateResources,
      ]
    : stateResources;
  const retainedOwnership = context.state.ownership.filter((owned) =>
    !selectedTargets.has(owned.target) ||
    (options.resourceKind === "skill" && owned.slot !== "skills"));
  const ownership = [...retainedOwnership, ...native.ownership];
  const nextState = nextPortabilityState(
    context.state,
    persistentResources,
    ownership,
    new Date().toISOString(),
    manifestPath,
  );
  native.changes.push({
    path: ".harness/state.json",
    before: await readOptional(resolve(context.root, ".harness/state.json")),
    after: writePortabilityState(nextState),
  });
  const localIgnorePath = resolve(context.root, ".harness/.gitignore");
  const localIgnore = await readOptional(localIgnorePath);
  if (localIgnore === null) {
    native.changes.push({ path: ".harness/.gitignore", before: null, after: "*\n" });
  }
  native.changes.push({
    path: "harness.lock",
    before: await readOptional(resolve(context.root, "harness.lock")),
    after: writeLockFile({
      version: 2,
      plugins: [],
      resources: persistentResources.map((resource) => ({
        kind: resource.identity.kind,
        name: resource.identity.name,
        source: resource.identity.source,
        ...(resource.revision?.requestedVersion ? { version: resource.revision.requestedVersion } : {}),
        ...(resource.revision?.resolvedRevision ? { revision: resource.revision.resolvedRevision } : {}),
        digest: resource.revision?.digest ?? digestValue(resource.value),
        alias: resource.alias,
      })),
    }),
  });

  const projectResources = profileToResources(context.projectProfile);
  const capturedProjectResources = projectProfileAfterCaptures(
    projectResources,
    plan.operations,
    initialConflicts,
    resolutions,
  );
  if (capturedProjectResources) {
    const projectConfig = resourcesToProfile(capturedProjectResources, {
      metadata: context.projectProfile.config.metadata ?? {
        name: "project",
        description: "Project harness profile.",
      },
      scope: "project",
    });
    const projectPath = context.projectProfile.source!;
    native.changes.push({
      path: relativeInside(context.root, projectPath),
      before: await readOptional(projectPath),
      after: stringify(projectConfig, { lineWidth: 0 }),
    });
  }
  for (const change of options.additionalChanges ?? []) {
    if (native.changes.some((candidate) => candidate.path === change.path)) {
      throw new Error(`additional transaction change collides with apply output: ${change.path}`);
    }
    native.changes.push(change);
  }

  // Unsupported resources must not turn a metadata-only transaction into a
  // successful install or displace the previous rollback point.
  const unchanged = !nativePaths.length && !capturedProjectResources && !options.additionalChanges?.length &&
    context.state.lastKnownGood !== undefined &&
    stableOwnership(context.state.ownership) === stableOwnership(ownership) &&
    stableSerialize(context.state.lastApplied) === stableSerialize(persistentResources) &&
    native.changes.every(change => change.path === ".harness/state.json" || change.before === change.after);
  if (unchanged) native.changes.length = 0;
  const noOutput = nativePaths.length === 0 && native.ownership.length === 0 &&
    resources.length > 0 && resources.every(r => ["mcp-server", "permissions", "env"].includes(r.identity.kind)) &&
    !capturedProjectResources && !options.additionalChanges?.length;
  if (noOutput) {
    native.changes.length = 0;
    native.warnings.push("No native configuration can be written for the selected targets. Nothing changed.");
  }
  const preview = {
    nativePaths,
    ...summarizePlan(plan),
    files: native.changes.map((change) => ({
      path: change.path,
      action: change.after === null ? "remove" : change.before === null ? "create" : "update",
    })),
    warnings: native.warnings,
    approvalRequired: !unchanged && !noOutput && !flags.yes,
  };
  if (!options.quiet && flags.json) console.log(JSON.stringify(preview, null, 2));
  else if (!options.quiet) {
    console.log(`Apply preview: ${native.changes.length} file change(s) across ${context.targets.length} target(s).`);
    for (const change of preview.files) console.log(`  ${change.action.padEnd(7)} ${change.path}`);
    for (const warning of native.warnings) console.log(`  WARNING ${warning}`);
    if (unchanged && !noOutput) console.log("Already in sync. Nothing changed.");
    if (!flags.yes && !noOutput && !unchanged) console.log("Preview only. Re-run with --yes to apply transactionally.");
  }
  if (!flags.yes || noOutput || unchanged) return { applied: false, files: native.changes.map((change) => change.path) };

  const fs = new NodeFsProvider(context.root);
  const result = await applyFileTransaction(native.changes, { fs, timestamp: applyTimestamp });
  if (!result.committed) throw new Error(result.error ?? "apply transaction failed");
  if (!options.quiet && !flags.json) console.log(`Applied successfully. Roll back with: harness-kit rollback --transaction ${result.manifestPath} --yes`);
  return { applied: true, manifestPath: result.manifestPath, files: [...result.written, ...result.removed] };
}
