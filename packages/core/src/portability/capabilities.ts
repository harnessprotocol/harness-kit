import type { CompileSurfaceId, SurfaceId } from "../types.js";
import { TARGETS } from "../adapters/target-metadata.js";
import { isCompileSurface } from "../surfaces/types.js";
import { SURFACES } from "../surfaces/registry.js";
import { getSurfaceFrom } from "../surfaces/resolve.js";
import type { SurfaceDescriptor } from "../surfaces/types.js";
import { hasProjectMcpStore } from "../compile/mcp-servers.js";
import { HARNESS_RESOURCE_KINDS } from "./types.js";
import type {
  CapabilityLevel,
  HarnessResource,
  HarnessResourceKind,
  HarnessScope,
  LifecycleOperation,
  LossReport,
  TargetResourceCapability,
} from "./types.js";

/** Kinds the grid lists and nothing copies: each tool has its own events, tool names and models for them. */
const DISPLAY_ONLY_KINDS: ReadonlySet<HarnessResourceKind> = new Set(["hook", "subagent"]);

/** Whether a kind is only shown, never copied between tools. */
export function isDisplayOnlyKind(kind: HarnessResourceKind): boolean {
  return DISPLAY_ONLY_KINDS.has(kind);
}

/** The capability matrix's rows: every kind that can move between tools. */
export const PORTABLE_RESOURCE_KINDS: readonly HarnessResourceKind[] = HARNESS_RESOURCE_KINDS.filter(
  (kind) => !isDisplayOnlyKind(kind),
);

const ALL_OPERATIONS: readonly LifecycleOperation[] = ["capture", "apply", "reconcile", "rollback"];
const ALL_SCOPES: readonly HarnessScope[] = ["organization", "personal", "project", "session"];

function operationRecord(
  capture: CapabilityLevel,
  apply: CapabilityLevel,
): Record<LifecycleOperation, CapabilityLevel> {
  return {
    capture,
    apply,
    reconcile: apply === "unsupported" && capture === "unsupported" ? "unsupported" : "native",
    rollback: apply === "unsupported" ? "source-only" : "native",
  };
}

function scopeRecord(project: CapabilityLevel, personal: CapabilityLevel = "translated"): Record<HarnessScope, CapabilityLevel> {
  return {
    organization: personal,
    personal,
    project,
    session: project === "unsupported" ? "unsupported" : "source-only",
  };
}

/**
 * Legacy compile-surface derivation, unchanged from the pre-re-key matrix.
 * These cell values are pinned byte-identical by the
 * `fixtures/legacy-capability-matrix.json` snapshot test — do not adjust
 * without a deliberate capability-policy change.
 */
function legacyCompileCapability(target: CompileSurfaceId, resource: HarnessResourceKind): TargetResourceCapability {
  const targetMeta = TARGETS.find((entry) => entry.id === target);
  if (!targetMeta) throw new Error(`Unknown compile target: ${target}`);
  let capture: CapabilityLevel = "source-only";
  let apply: CapabilityLevel = "source-only";
  let note: string | undefined;

  switch (resource) {
    case "instructions":
      capture = "native";
      apply = "native";
      break;
    case "skill":
      capture = "native";
      apply = "native";
      break;
    case "plugin":
      capture = "source-only";
      apply = target === "claude-code" ? "source-only" : "translated";
      note = target === "claude-code"
        ? "plugin installation remains managed by the native marketplace"
        : "plugin-contained portable resources are translated individually";
      break;
    case "mcp-server":
      // The same predicate compile uses, so the matrix cannot claim less than compile writes.
      capture = hasProjectMcpStore(target) ? "native" : "source-only";
      apply = hasProjectMcpStore(target) ? "native" : "source-only";
      note = hasProjectMcpStore(target) ? undefined : "no project-scoped native MCP file is managed for this target";
      break;
    case "permissions":
      capture = target === "claude-code" ? "native" : "source-only";
      apply = target === "claude-code" ? "native" : "translated";
      note = target === "claude-code" ? undefined : "permission intent is preserved in instructions when native enforcement is unavailable";
      break;
    case "architectural-constraints":
      capture = "source-only";
      apply = "translated";
      note = "constraints compile into portable agent instructions";
      break;
    case "env":
      capture = "source-only";
      apply = "source-only";
      note = "only declarations and provider references are portable; values remain local";
      break;
    case "policy":
    case "extends":
      capture = "source-only";
      apply = "source-only";
      note = "Harness Kit resolves this resource before native export";
      break;
    case "native-extension":
      capture = "source-only";
      apply = "source-only";
      note = "native extension blocks only apply to their originating target";
      break;
  }

  return {
    target,
    resource,
    operations: operationRecord(capture, apply),
    scopes: scopeRecord(apply, resource === "skill" ? "native" : "translated"),
    ...(note ? { note } : {}),
  };
}

function allLevels(level: CapabilityLevel): {
  operations: Record<LifecycleOperation, CapabilityLevel>;
  scopes: Record<HarnessScope, CapabilityLevel>;
} {
  return {
    operations: { capture: level, apply: level, reconcile: level, rollback: level },
    scopes: { organization: level, personal: level, project: level, session: level },
  };
}

/** Cell for a surface that captures a kind from a native store but cannot yet write it. */
function captureOnlyCapability(
  descriptor: SurfaceDescriptor,
  resource: HarnessResourceKind,
): TargetResourceCapability {
  const hasUserStore = descriptor.stores.some((s) => s.kind === resource && s.scope === "user");
  const hasProjectStore = descriptor.stores.some((s) => s.kind === resource && s.scope === "project");
  return {
    target: descriptor.id,
    resource,
    operations: { capture: "native", apply: "source-only", reconcile: "source-only", rollback: "source-only" },
    scopes: {
      organization: hasUserStore ? "native" : "source-only",
      personal: hasUserStore ? "native" : "source-only",
      project: hasProjectStore ? "native" : "source-only",
      session: "source-only",
    },
    note: "captured from the native store; write support (apply) arrives in M2",
  };
}

/**
 * One cell of the surfaces × kinds matrix. Derivation rules, in order:
 *
 * 1. A kind listed in the surface descriptor's `notApplicable` — the harness
 *    has no concept of it at all — is `not-applicable` for every operation
 *    and scope.
 * 2. The 8 legacy compile surfaces keep their pre-re-key cells verbatim
 *    (`legacyCompileCapability`), so compile/capture/apply/loss-report
 *    behavior for them is byte-identical to before the re-key.
 * 3. The remaining surfaces (claude-desktop, copilot-cli, pi) derive from
 *    the surface registry: a kind with at least one config store is
 *    `native` to capture (readers shipped in Tasks 7–8) and `source-only`
 *    to apply until write support lands in M2; a kind with no store — and
 *    not `notApplicable` — is `unsupported` (no locally managed store).
 */
function capabilityFor(
  target: SurfaceId,
  resource: HarnessResourceKind,
  registry: readonly SurfaceDescriptor[],
): TargetResourceCapability {
  const descriptor = getSurfaceFrom(registry, target); // throws on genuinely unknown ids
  if (descriptor.notApplicable.includes(resource)) {
    return {
      target,
      resource,
      ...allLevels("not-applicable"),
      note: "this harness has no concept of this resource kind",
    };
  }
  if (isCompileSurface(target)) return legacyCompileCapability(target, resource);
  if (descriptor.stores.some((s) => s.kind === resource)) {
    return captureOnlyCapability(descriptor, resource);
  }
  return {
    target,
    resource,
    ...allLevels("unsupported"),
    note: "unmanaged locally: this surface has no local store for this resource",
  };
}

/**
 * Derive the capability matrix for a registry (AC-26).
 *
 * The matrix is DERIVED from surface descriptors, not transmitted: a cell for
 * a non-legacy surface is `native`/`source-only`/`unsupported` purely by
 * whether that surface declares a store for the kind. So when a bundle moves
 * or removes a store, the matrix has to follow — `plan-cell-action` asks it
 * what a target loses (AC-34), and a matrix describing stores that are no
 * longer there reports the wrong loss.
 *
 * NOTE — `DefinitionsBundle.capabilityMatrix` is NOT used for this, and
 * nothing reads that field today. Deriving is deliberate: a bundle carrying
 * both a surface list and a matrix can carry the two disagreeing, and the
 * disagreement is security-relevant, since capability decides whether a write
 * is offered at all. Derivation makes that class of inconsistency
 * unrepresentable. The field should probably be dropped at the next format
 * bump rather than wired up.
 *
 * SCOPE — the definitions registry reaches the SURFACE GRID path only:
 * observe → grid → plan → apply → rollback. The legacy compile/portability
 * flow (`reconcile.ts`, `apply.ts`, `portability-common.ts`, the desktop
 * portability panel in the desktop's Settings › Activity) still reads `TARGET_CAPABILITY_MATRIX`, because that flow
 * compiles a harness.yaml and never resolves definitions at all. AC-26 is
 * scoped to "next inventory", so this line is deliberate — but it means a
 * bundle that changes a capability is visible to `sync` and not to `apply`.
 * Written down because the same asymmetry, left implicit, is exactly what
 * made the grid and the planner disagree.
 *
 * LIMIT — this only moves cells for the THREE non-legacy surfaces
 * (claude-desktop, copilot-cli, pi). The 8 compile surfaces take
 * `legacyCompileCapability` verbatim and ignore their descriptor's stores, by
 * the design decision recorded above (keeping compile behaviour
 * byte-identical through the re-key). So a definitions update can move where
 * those 8 are READ, but cannot change what the engine believes they support.
 * Pinned by test in definitions-registry.test.ts.
 */
export function buildCapabilityMatrix(
  registry: readonly SurfaceDescriptor[] = SURFACES,
): readonly TargetResourceCapability[] {
  return registry.flatMap((surface) =>
    PORTABLE_RESOURCE_KINDS.map((resource) => capabilityFor(surface.id, resource, registry)),
  );
}

/** Exhaustive: all 11 surfaces × every resource kind, with no implicit/unknown cell. */
export const TARGET_CAPABILITY_MATRIX: readonly TargetResourceCapability[] = buildCapabilityMatrix(SURFACES);

export function getTargetCapability(
  target: SurfaceId,
  resource: HarnessResourceKind,
  /** The matrix in force; defaults to the compiled-in one. */
  matrix: readonly TargetResourceCapability[] = TARGET_CAPABILITY_MATRIX,
): TargetResourceCapability {
  const capability = matrix.find(
    (entry) => entry.target === target && entry.resource === resource,
  );
  if (!capability) throw new Error(`capability matrix is incomplete for ${target}/${resource}`);
  return capability;
}

export function capabilityForResource(
  target: SurfaceId,
  resource: HarnessResource,
  operation: LifecycleOperation,
  /**
   * The matrix in force; defaults to the compiled-in one. `buildLossReport`
   * MUST forward its own matrix here: it previously took the loss DETAIL from
   * the caller's matrix and the GATE from the compiled-in one, so a
   * bundle-derived matrix was only half honoured.
   */
  matrix: readonly TargetResourceCapability[] = TARGET_CAPABILITY_MATRIX,
): CapabilityLevel {
  if (resource.identity.kind === "native-extension") {
    return resource.nativeTarget === target ? "native" : "source-only";
  }
  const capability = getTargetCapability(target, resource.identity.kind, matrix);
  const operationLevel = capability.operations[operation];
  const scopeLevel = capability.scopes[resource.scope];
  const rank: Record<CapabilityLevel, number> = {
    native: 0,
    translated: 1,
    "source-only": 2,
    unsupported: 3,
    "not-applicable": 4,
  };
  return rank[operationLevel] >= rank[scopeLevel] ? operationLevel : scopeLevel;
}

export function buildLossReport(
  target: SurfaceId,
  resources: HarnessResource[],
  operation: LifecycleOperation,
  /**
   * The matrix in force (AC-26). Callers holding a registry resolved from a
   * bundle MUST pass the matrix derived from that same registry: a loss
   * report built from the compiled-in matrix describes stores the surface may
   * no longer have.
   */
  capabilityMatrix: readonly TargetResourceCapability[] = TARGET_CAPABILITY_MATRIX,
): LossReport {
  const losses = resources.flatMap((resource) => {
    const capability = capabilityForResource(target, resource, operation, capabilityMatrix);
    if (capability === "native") return [];
    const matrix = getTargetCapability(target, resource.identity.kind, capabilityMatrix);
    return [
      {
        resource: resource.identity,
        target,
        operation,
        capability,
        detail:
          capability === "translated"
            ? matrix.note ?? "resource is translated into the closest native representation"
            : capability === "source-only"
              ? matrix.note ?? "resource remains in portable state but is not emitted natively"
              : capability === "not-applicable"
                ? matrix.note ?? "resource kind is not applicable to this target"
                : matrix.note ?? "operation is unsupported for this target",
        recoverable: capability !== "unsupported" && capability !== "not-applicable",
      },
    ];
  });
  return { target, losses, portable: losses.every((loss) => loss.recoverable) };
}

export function assertCapabilityMatrixComplete(
  matrix: readonly TargetResourceCapability[] = TARGET_CAPABILITY_MATRIX,
  registry: readonly SurfaceDescriptor[] = SURFACES,
): void {
  for (const target of registry.map((entry) => entry.id)) {
    for (const resource of PORTABLE_RESOURCE_KINDS) {
      const capability = getTargetCapability(target, resource, matrix);
      for (const operation of ALL_OPERATIONS) {
        if (!capability.operations[operation]) {
          throw new Error(`missing operation capability for ${target}/${resource}/${operation}`);
        }
      }
      for (const scope of ALL_SCOPES) {
        if (!capability.scopes[scope]) {
          throw new Error(`missing scope capability for ${target}/${resource}/${scope}`);
        }
      }
    }
  }
}
