import type { FsProvider } from "../fs-provider.js";
import type { ObserveOptions } from "../observe/observe-surface.js";
import { readStore } from "../observe/read-store.js";
import type { SkillStoreValue, StoreEntry } from "../observe/read-store.js";
import type { HarnessResourceKind } from "../portability/types.js";
import { linkOnPath } from "../portability/transaction.js";
import { buildCapabilityMatrix, buildLossReport, isDisplayOnlyKind } from "../portability/capabilities.js";
import type { HarnessResource, LossReport } from "../portability/types.js";
import { looksLikeSecret } from "../portability/secrets.js";
import { SURFACES } from "../surfaces/registry.js";
import { storeAppliesOn } from "../surfaces/types.js";
import { getSurfaceFrom } from "../surfaces/resolve.js";
import type {
  ConfigStore,
  StoreFormatId,
  SurfaceDescriptor,
  SurfaceId,
  SurfaceScope,
} from "../surfaces/types.js";
import { isRecord } from "../utils/is-record.js";
import { relativeTo } from "../utils/relative-to.js";
import { findAnySyncBlock, textOutsideSyncBlock } from "../compile/markers.js";
import { isSwitchedOff } from "./plan-off-switch.js";
import { planStoreWrite, resolveWriteStore, unsupportedKindReason } from "./write-store.js";
import { diffCanonicalForms } from "../observe/machine-inventory.js";
import type { FieldDelta } from "../observe/machine-inventory.js";
import { instructionsRowName, normalizeResource } from "../observe/normalize.js";
import { planPluginAction } from "../plugins/broker.js";
import type { BrokerPlan } from "../plugins/broker.js";
import type { PlannedFileChange } from "./write-store.js";

/**
 * Close one grid cell's gap: copy a single resource from one surface to
 * another (AC-15).
 *
 * Deliberately *not* built from the machine inventory's canonicalForm.
 * canonicalForm is secret-sanitized before it is ever digested or persisted,
 * so a copy built from it would write `<secret>` placeholders into the
 * target and produce a config that cannot connect. A same-machine copy
 * re-reads the source store's literal value instead, and reports
 * `carriesSecret` so the UI can badge it (AC-21). Exports remain sanitized —
 * that is AC-22's path, not this one.
 */
export interface CellActionRequest {
  kind: HarnessResourceKind;
  /** Resource display name; matched case-insensitively, as identity keys are. */
  name: string;
  from: SurfaceId;
  to: SurfaceId;
  /** Scope to write on the target. */
  scope: SurfaceScope;
}

export interface CellActionPlan {
  supported: boolean;
  /** Present when `supported` is false. */
  reason?: string;
  /** Empty when the target already matches — a no-op, not a failure. */
  changes: PlannedFileChange[];
  /** True when the target already holds this exact content. */
  noop: boolean;
  /** True when the copied value contains a secret-looking literal (AC-21). */
  carriesSecret: boolean;
  /**
   * What the target cannot fully express, per the capability matrix, or null
   * when the copy is lossless (AC-34). Present even on an unsupported plan —
   * the reason a cell cannot be written is exactly what the user needs shown.
   */
  loss: LossReport | null;
  /**
   * True only when some loss is genuine — the target cannot express the
   * resource at all. A "translated" loss is informational: the resource IS
   * expressed, just mapped into the surface's native shape, which is what
   * the writer does anyway. Gating on translation would demand confirmation
   * for nearly every copy and train people to click through the one prompt
   * that matters.
   */
  requiresConfirmation: boolean;
  /**
   * The source resource's literal value. Present whenever the source was
   * found — the agent prompt needs it to describe what to reproduce, and
   * sanitizes it itself rather than receiving a pre-sanitized copy.
   */
  value?: unknown;
  source?: { file: string; formatId: StoreFormatId };
  target?: { file: string; formatId: StoreFormatId };
  /**
   * AC-11 diff case: what the target currently holds that this action would
   * replace. Present ONLY when the target already has the resource with
   * different content — absent for a plain gap-closing copy, which overwrites
   * nothing. A plan carrying this always sets `requiresConfirmation`, because
   * the deferral that created it was about never silently choosing a winner.
   */
  overwrites?: FieldDelta[];
  /**
   * Instructions cells only: what the target's file already holds. A copy
   * writes only the harness block and keeps the rest, so the wording depends on
   * whether the target has a block and/or text of its own outside one.
   */
  targetInstructions?: { hasBlock: boolean; hasOwnText: boolean };
  /**
   * True when the target already has this resource with the same content, maybe
   * through a folder it shares with another tool rather than its own store. The
   * grid shows no gap there, though `changes` may hold a second copy.
   */
  alreadyPresent?: boolean;
  /** Skills only: what sits beside SKILL.md in the source folder. A copy writes SKILL.md alone. */
  leavesOut?: string[];
  /**
   * Set for `plugin` cells only. A plugin is not installed by writing a
   * config store — it goes through the surface's own installer, or is
   * unpacked. `changes` stays empty for these; the caller executes this
   * instead of applying a transaction. Routed here rather than at each call
   * site so the CLI, the desktop and `--dry-run` cannot drift apart.
   */
  plugin?: BrokerPlan;
}

function refuse(reason: string, loss: LossReport | null = null): CellActionPlan {
  return {
    supported: false,
    reason,
    changes: [],
    noop: false,
    carriesSecret: false,
    loss,
    requiresConfirmation: false,
  };
}

/** Whether a report contains loss beyond mere translation into native shape. */
function hasGenuineLoss(loss: LossReport | null): boolean {
  return (loss?.losses ?? []).some((item) => item.capability !== "translated");
}

/**
 * Ask the capability matrix what the target loses. The matrix speaks
 * HarnessResource, so the cell request is adapted to one — "user" scope is
 * the portability layer's "personal".
 */
function lossFor(
  request: CellActionRequest,
  entry: StoreEntry,
  sourceFile: string,
  registry: readonly SurfaceDescriptor[],
): LossReport | null {
  const scope = request.scope === "user" ? "personal" : "project";
  const resource: HarnessResource = {
    identity: { kind: request.kind, source: sourceFile, name: entry.name },
    alias: entry.name,
    scope,
    value: entry.value,
    provenance: { adapter: request.from, file: sourceFile, scope },
  };
  // "apply" is the lifecycle operation a cell action performs — it writes a
  // resource into a surface's native store.
  // The matrix is derived from the registry in force, not the compiled-in
  // one: a bundle that drops a store changes what the target can express, and
  // a loss report built from the wrong matrix describes stores the surface no
  // longer has.
  const report = buildLossReport(request.to, [resource], "apply", buildCapabilityMatrix(registry));
  return report.losses.length > 0 ? report : null;
}

/** Resolve a store's absolute path for this platform and scope. */
export function storePath(fs: FsProvider, store: ConfigStore, opts: ObserveOptions): string | null {
  if (!storeAppliesOn(store, opts.platform)) return null;
  const relative = store.pathByPlatform?.[opts.platform] ?? store.path;
  if (store.scope === "user") return fs.joinPath(opts.homeRoot, relative);
  if (opts.projectRoot === null) return null;
  return fs.joinPath(opts.projectRoot, relative);
}

/** Whether any string in a value looks like a credential. */
function containsSecret(value: unknown, key = ""): boolean {
  if (typeof value === "string") return looksLikeSecret(key, value);
  if (Array.isArray(value)) return value.some((item) => containsSecret(item, key));
  if (isRecord(value)) {
    return Object.entries(value).some(([childKey, child]) => containsSecret(child, childKey));
  }
  return false;
}

/** Find one named entry across a surface's stores for a kind, nearest-wins. */
async function findEntry(
  fs: FsProvider,
  surface: SurfaceId,
  kind: HarnessResourceKind,
  name: string,
  opts: ObserveOptions,
  registry: readonly SurfaceDescriptor[],
): Promise<{ entry: StoreEntry; path: string } | null> {
  const wanted = name.toLowerCase();
  // Project scope beats user scope, matching the inventory's precedence.
  const stores = getSurfaceFrom(registry, surface).stores.filter((store) => store.kind === kind);
  const ordered = [
    ...stores.filter((store) => store.scope === "project"),
    ...stores.filter((store) => store.scope === "user"),
  ];
  for (const store of ordered) {
    const path = storePath(fs, store, opts);
    if (path === null) continue;
    // Pass the observation context: a format whose user-scoped file records
    // project entries (Claude Code plugin installs) needs the project root to
    // attribute them. Without it a project-only resource reads as absent, and
    // the caller would refuse with "nothing to copy" instead of the real reason.
    const result = await readStore(fs, store, path, {
      projectRoot: opts.projectRoot,
      homeRoot: opts.homeRoot,
    });
    // Instructions match by row name (per scope), not by file name: the grid's
    // "User instructions" row spans CLAUDE.md, AGENTS.md and the rest.
    const matches = result.entries.filter(
      (candidate) =>
        candidate.kind === kind &&
        (kind === "instructions"
          ? instructionsRowName(candidate.scope ?? store.scope)
          : candidate.name
        ).toLowerCase() === wanted,
    );
    // Ordering STORES project-first is not enough when one store's format
    // emits both scopes — Claude Code declares plugins in a single user-scope
    // store whose codec stamps each install's own scope. Without this the
    // entry was whichever came first in the JSON, so the answer changed with
    // file order and disagreed with the grid, which resolves the same way
    // (`effectiveResource`: project beats user).
    const entry =
      matches.find((candidate) => candidate.scope === "project") ?? matches[0];
    if (entry) return { entry, path };
  }
  return null;
}

/**
 * Plan the file changes that close one cell's gap. Never throws: an
 * unwritable cell comes back `supported: false` with a reason, so the caller
 * can still offer the CLI command and agent prompt (AC-13).
 */
export async function planCellAction(
  fs: FsProvider,
  request: CellActionRequest,
  opts: ObserveOptions,
  /**
   * The registry in force (AC-26). MUST be the same one the inventory was
   * built with: a planner reading the compiled-in table while observation
   * read a bundle's will report "nothing to copy" for a row the grid shows
   * as present, and will target a path outside the write allowlist.
   */
  registry: readonly SurfaceDescriptor[] = SURFACES,
): Promise<CellActionPlan> {
  if (isDisplayOnlyKind(request.kind)) {
    return refuse(`a ${request.kind} is only listed: tools disagree on what it may hold, so it is not copied.`);
  }
  // An instructions row is per scope, and the write goes to the request's
  // scope. A "Project instructions" row requested at user scope would copy
  // project text into the user's own file, so refuse it.
  if (
    request.kind === "instructions" &&
    request.name.trim().toLowerCase() !== instructionsRowName(request.scope).toLowerCase()
  ) {
    return refuse(
      `'${request.name}' is not a ${request.scope}-scope instructions row — copy it at its own scope.`,
    );
  }
  const found = await findEntry(fs, request.from, request.kind, request.name, opts, registry);
  if (!found) {
    // A tool with no switch of its own has its entry set aside, so the file no longer holds it.
    const source = getSurfaceFrom(registry, request.from);
    if (request.scope === "user" && (await isSwitchedOff(fs, source, request.kind, request.name, opts))) {
      return refuse(`'${request.name}' is turned off in ${source.label}. Copy it from a tool that has it on.`);
    }
    return refuse(
      `'${request.name}' (${request.kind}) is absent on ${request.from} — nothing to copy.`,
    );
  }
  const loss = lossFor(request, found.entry, found.path, registry);

  // Plugins do not go through the config-store write path at all: they go to
  // the broker, which drives the surface's own installer. Routed here so
  // every caller gets the same answer.
  if (request.kind === "plugin") {
    // The source entry knows which native scope it was installed at; carrying
    // it through stops a private `local` install being reproduced as a
    // committed `project` one.
    const sourceNativeScope = (found.entry as { nativeScope?: unknown }).nativeScope;
    const sourceInstallPath = (found.entry as { installPath?: unknown }).installPath;
    const broker = planPluginAction({
      surface: request.to,
      identity: request.name,
      scope: request.scope,
      action: "install",
      projectRoot: opts.projectRoot,
      ...(typeof sourceNativeScope === "string" ? { nativeScope: sourceNativeScope } : {}),
      ...(typeof sourceInstallPath === "string" ? { sourcePath: sourceInstallPath } : {}),
    },
    // The registry, NOT the default. This is the only production caller of
    // `planPluginAction`, and the installer binary and its argv come from the
    // descriptor — so omitting this silently ran the compiled-in installer
    // while every other part of the plan followed the bundle.
    registry);
    const usable =
      broker.kind !== "unsupported" && broker.plan.supported === true;
    const reason =
      broker.kind === "unsupported"
        ? broker.reason
        : broker.plan.supported === false
          ? broker.plan.reason
          : undefined;
    return {
      supported: usable,
      ...(reason !== undefined ? { reason } : {}),
      changes: [],
      noop: false,
      carriesSecret: false,
      loss,
      requiresConfirmation: false,
      value: found.entry.value,
      source: { file: found.path, formatId: found.entry.provenance.formatId },
      plugin: broker,
    };
  }

  // Kind-level refusals come next. Whether a resource has a direct-write path
  // has nothing to do with which file the target keeps it in, and resolving
  // the store first would answer a kind question with a store-shaped reason.
  const kindReason = unsupportedKindReason(request.kind);
  if (kindReason !== null) {
    return {
      ...refuse(kindReason, loss),
      value: found.entry.value,
      source: { file: found.path, formatId: found.entry.provenance.formatId },
    };
  }

  // The one place that picks a write target: skips read-only stores and
  // stores whose `writeWhen` condition does not hold (Copilot's `.mcp.json`).
  const targetStore = await resolveWriteStore(
    getSurfaceFrom(registry, request.to),
    request.kind,
    request.scope,
    fs,
    opts.homeRoot,
    opts.platform,
  );
  if (!targetStore) {
    return {
      ...refuse(
        `${request.to} has no ${request.scope}-scope store for '${request.kind}' — use the agent prompt for this cell.`,
        loss,
      ),
      // The prompt still needs the value: a cell with no write path is
      // exactly the case the agent prompt exists to cover (AC-13).
      value: found.entry.value,
      source: { file: found.path, formatId: found.entry.provenance.formatId },
    };
  }
  const targetPath = storePath(fs, targetStore, opts);
  if (targetPath === null) {
    return {
      ...refuse(`${request.to}'s ${request.scope} store needs a project context.`, loss),
      value: found.entry.value,
    };
  }

  const written = await planStoreWrite(fs, targetStore, targetPath, {
    kind: request.kind,
    // Carry the SOURCE's display name so casing survives the copy.
    name: found.entry.name,
    value: found.entry.value,
  });
  const source = { file: found.path, formatId: found.entry.provenance.formatId };
  const target = { file: targetPath, formatId: targetStore.formatId };
  if (!written.supported) {
    return { ...refuse(written.reason, loss), value: found.entry.value, source, target };
  }

  // A change whose after equals its before is not a change.
  const changes = written.changes.filter((change) => change.after !== change.before);

  // Writing the entry or SKILL.md again would turn it back on without saying so.
  if (changes.length > 0 && request.scope === "user") {
    const descriptor = getSurfaceFrom(registry, request.to);
    if (await isSwitchedOff(fs, descriptor, request.kind, request.name, opts)) {
      return {
        ...refuse(`'${request.name}' is turned off in ${descriptor.label}. Turn it on there first.`, loss),
        value: found.entry.value,
        source,
        target,
      };
    }
  }

  // The engine refuses to write through a link; say so before Apply does.
  const root = targetStore.scope === "user" ? opts.homeRoot : opts.projectRoot!;
  for (const change of changes) {
    const link = await linkOnPath(fs, root, relativeTo(root, change.path));
    if (link !== null) {
      return {
        ...refuse(`${targetStore.scope === "user" ? "~/" : ""}${link} is a link to somewhere else, and Harness Kit does not write through links.`, loss),
        value: found.entry.value,
        source,
        target,
      };
    }
  }

  // AC-11's diff case. The target already holds this resource with DIFFERENT
  // content, so this is not a copy into empty space — it replaces the
  // target's version with the source's. That was deferred from M2 precisely
  // because a one-click copy would silently pick a winner; the user still
  // picks, but only after being told what they are overwriting, and the
  // confirmation gate is the same one capability loss uses.
  const existing = await findEntry(fs, request.to, request.kind, request.name, opts, registry);
  const overwrites =
    changes.length > 0 && existing !== null
      ? diffAgainstExisting(request.kind, existing.entry.value, found.entry.value)
      : null;

  const existingText =
    request.kind === "instructions" && existing !== null && isRecord(existing.entry.value)
      ? existing.entry.value.content
      : undefined;
  const targetInstructions =
    typeof existingText === "string" && existingText.trim() !== ""
      ? {
          hasBlock: findAnySyncBlock(existingText) !== null,
          hasOwnText: textOutsideSyncBlock(existingText).trim() !== "",
        }
      : null;

  // The matrix answers for a project compile. A writer that reached this point
  // has expressed the whole resource: instructions and SKILL.md are copied as
  // is, and a server with a transport or reference the target cannot hold is
  // refused.
  const writesWhole =
    request.kind === "mcp-server" || request.kind === "instructions" || request.kind === "skill";
  const leavesOut =
    request.kind === "skill" ? await besideSkillFile(fs, (found.entry.value as SkillStoreValue).skillPath) : [];
  const writeLoss = writesWhole && hasGenuineLoss(loss) ? null : loss;

  return {
    supported: true,
    changes,
    noop: changes.length === 0,
    carriesSecret: containsSecret(found.entry.value),
    value: found.entry.value,
    loss: writeLoss,
    ...(overwrites !== null ? { overwrites } : {}),
    ...(targetInstructions !== null ? { targetInstructions } : {}),
    ...(existing !== null && overwrites === null ? { alreadyPresent: true } : {}),
    ...(leavesOut.length > 0 ? { leavesOut } : {}),
    requiresConfirmation: hasGenuineLoss(writeLoss) || overwrites !== null,
    source,
    target,
  };
}

/** What a skill's folder holds besides SKILL.md. Empty when it cannot be listed. */
async function besideSkillFile(fs: FsProvider, skillPath: string): Promise<string[]> {
  try {
    const names = await fs.readDir(fs.dirname(skillPath));
    return names.filter((name) => name !== "SKILL.md" && name !== ".DS_Store").sort();
  } catch {
    return [];
  }
}

/**
 * The exact `harness-kit sync` invocation that reproduces one cell action.
 *
 * Shared by the CLI and the desktop drawer so the string the UI displays is
 * literally the string the CLI parses (AC-28) — two hand-written formatters
 * would drift the moment a flag changed.
 */
export function syncCliCommand(request: CellActionRequest): string {
  return [
    "harness-kit sync",
    `--from ${request.from}`,
    `--to ${request.to}`,
    `--only ${shellQuote(`${request.kind}:${request.name}`)}`,
    `--scope ${request.scope}`,
    "--yes",
  ].join(" ");
}

/**
 * Quote a value for a command line a human will paste into a shell.
 *
 * The name comes from a file another tool wrote — a plugin identity is an
 * arbitrary JSON key — and this string is printed as a runnable line by the
 * CLI and rendered with a Copy button in the drawer. Unquoted, an identity
 * containing `;` carries whatever follows it into the user's shell. That was
 * survivable while plugin rows planned as `unavailable`; this milestone makes
 * them `ready`, so the line is now presented as the action to take.
 *
 * Single quotes with the standard `'\''` escape: nothing inside them is
 * interpreted by any POSIX shell.
 */
function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * What the target currently holds that the source would replace.
 *
 * Compared on CANONICAL forms, not raw values: two surfaces store the same
 * MCP server in different native shapes, and a raw comparison would report
 * every cross-surface copy as an overwrite. Canonicalizing also placeholders
 * secrets, so a rotated token is not reported as a field about to be lost.
 *
 * Returns null when the forms agree — nothing is being replaced, even though
 * the native bytes differ.
 */
function diffAgainstExisting(
  kind: HarnessResourceKind,
  existingValue: unknown,
  incomingValue: unknown,
): FieldDelta[] | null {
  const canonical = (value: unknown): unknown =>
    normalizeResource({
      // The surface and name only affect fields this comparison ignores; the
      // canonicalizer is selected by KIND, which is what must be right.
      surface: "claude-code",
      kind,
      scope: "user",
      name: "comparison",
      value,
      provenance: { file: "", formatId: "json-generic" },
    }).canonicalForm;
  const deltas = diffCanonicalForms(canonical(existingValue), canonical(incomingValue));
  return deltas.length > 0 ? deltas : null;
}
