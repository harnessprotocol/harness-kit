import { homeDir } from "@tauri-apps/api/path";
import {
  applyCellAction,
  applyPluginCellAction,
  buildAgentPrompt,
  createHomeTransactionRoot,
  planCellAction,
  recordAppliedTransaction,
  syncCliCommand,
} from "@harness-kit/core";
import type {
  CellActionPlan,
  CellActionRequest,
  GridRow,
  MachineGap,
  SurfaceId,
} from "@harness-kit/core";
import { TauriFsProvider } from "../../lib/harness-fs";
import { TauriProcessRunner } from "../../lib/process-runner";
import { TauriSurfaceFsProvider } from "../../lib/surface-fs";
import { TauriTransactionLedger } from "../../lib/state-ledger";
import { detectDesktopPlatform } from "./machine-data";
import { resolveDesktopDefinitions } from "../../lib/definitions";

/**
 * The three action surfaces for one grid cell (AC-11).
 *
 * Planning runs the same core engine the CLI runs, in the webview. Only the
 * WRITE crosses into Rust, through apply_surface_transaction — which
 * re-validates every path against its own embedded allowlist rather than
 * trusting anything the webview computed here (AC-36).
 */
export interface CellActionView {
  request: CellActionRequest;
  plan: CellActionPlan;
  cli: string;
  prompt: string;
}

/**
 * Surfaces this row is missing from, as action targets.
 *
 * Prefer the ENGINE's gap list when one is supplied: an "absent" cell is not
 * automatically a closable gap. A plugin whose marketplace the target has
 * never registered is absent and unreachable, and offering it as a copy
 * target would propose an action that cannot succeed. Falling back to cell
 * status keeps this usable for callers that only hold a row.
 */
export function missingTargets(row: GridRow, gaps?: MachineGap[]): SurfaceId[] {
  const absent = (Object.entries(row.cells) as Array<[SurfaceId, GridRow["cells"][SurfaceId]]>)
    .filter(([, cell]) => cell.status === "absent")
    .map(([id]) => id);
  if (gaps === undefined) return absent;
  const gap = gaps.find((entry) => entry.row === row.key);
  if (gap === undefined) return [];
  const reachable = new Set(gap.missingOn);
  return absent.filter((id) => reachable.has(id));
}

/**
 * Surfaces that HAVE this row but with different content — the AC-11 diff
 * case. Distinct from `missingTargets`: copying here replaces what is
 * already there, so the drawer must present it as an overwrite and require
 * an explicit confirmation, never as an ordinary gap-closing copy.
 */
export function divergentTargets(row: GridRow, from: SurfaceId): SurfaceId[] {
  const source = row.cells[from];
  if (source?.status !== "present" || source.effectiveDigest === undefined) return [];
  return (Object.entries(row.cells) as Array<[SurfaceId, GridRow["cells"][SurfaceId]]>)
    .filter(
      ([id, cell]) =>
        id !== from &&
        cell.status === "present" &&
        !cell.off &&
        cell.effectiveDigest !== undefined &&
        cell.effectiveDigest !== source.effectiveDigest,
    )
    .map(([id]) => id);
}

/** Surfaces this row is present on, as action sources. One that is turned off is not copied from. */
export function presentSources(row: GridRow): SurfaceId[] {
  return (Object.entries(row.cells) as Array<[SurfaceId, GridRow["cells"][SurfaceId]]>)
    .filter(([, cell]) => cell.status === "present" && !cell.off)
    .map(([id]) => id);
}

/** A skill copy carries SKILL.md alone; this names what stays behind. */
export function leavesOutText(names: readonly string[]): string {
  const shown = names.slice(0, 3).join(", ");
  const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
  return `Copies SKILL.md only. ${shown}${more} in the same folder ${names.length === 1 ? "is" : "are"} not copied.`;
}

export async function buildCellAction(
  row: GridRow,
  from: SurfaceId,
  to: SurfaceId,
  scope: "user" | "project" = "user",
): Promise<CellActionView> {
  const home = await homeDir();
  const fs = new TauriFsProvider(home);
  const request: CellActionRequest = { kind: row.kind, name: row.name, from, to, scope };
  // AC-26: the SAME registry the Machine view observed with. Planning against
  // the compiled-in table while the grid read a bundle's makes the two
  // disagree — the grid shows a moved file as present and the plan refuses it
  // with "nothing to copy".
  const { surfaces } = await resolveDesktopDefinitions();
  const plan = await planCellAction(
    fs,
    request,
    {
      projectRoot: null,
      homeRoot: home,
      platform: detectDesktopPlatform(),
    },
    surfaces,
  );
  return {
    request,
    plan,
    cli: syncCliCommand(request),
    prompt: buildAgentPrompt(plan, request, {}, surfaces),
  };
}

/**
 * Apply a planned action through core's transaction engine.
 *
 * The engine runs in the webview (design D3: one TS engine, Rust is OS
 * plumbing), so the desktop gets what the CLI gets — preimage verification,
 * so an edit made since the drawer opened raises `user-modified-outside`
 * rather than being clobbered (AC-17); preimage backups; and a rollback
 * manifest on disk.
 *
 * An earlier version sent `{path, content}` straight to Rust and had none of
 * those: no stale-edit check, no backup, and nothing applied from the desktop
 * could ever be rolled back.
 *
 * After the apply commits, a ledger row is recorded through
 * `TauriTransactionLedger` (the `record_transaction` command). That row is
 * what Settings › Activity lists under Changes, where Undo restores the
 * previous content, and it is what makes Rust write the audit entry for the
 * copy. A failed record comes back as `ledgerError` below; the files are
 * already changed and the manifest is on disk.
 */
export interface CellApplyResult {
  written: string[];
  /**
   * Set when the apply succeeded but its rollback point was not recorded.
   * The caller MUST show this: the files changed, and the user would
   * otherwise believe the change is in `rollback --list` when it is not.
   */
  ledgerError?: string;
}

export async function applyCellActionViaTauri(
  view: CellActionView,
  /** The user's explicit acknowledgement of capability loss (AC-34). */
  confirmedLoss = false,
): Promise<CellApplyResult> {
  if (view.plan.plugin !== undefined) {
    // A plugin action drives the surface's own installer through the
    // allowlisted Rust bridge. No transaction, preimage or rollback point:
    // nothing HarnessKit owns is written. No `state` either — the desktop
    // does not record unpacks yet.
    const home = await homeDir();
    const outcome = await applyPluginCellAction(view.plan, {
      runner: new TauriProcessRunner(),
      fs: new TauriFsProvider(home),
      now: new Date().toISOString(),
      sourceSurface: view.request.from,
      homeRoot: home,
      surface: view.request.to,
      identity: view.request.name,
    });
    if (outcome.status === "refused" || outcome.status === "failed") {
      throw new Error(outcome.reason);
    }
    return { written: outcome.files };
  }
  return applyHomePlan(
    view.plan,
    { surfaces: [view.request.to], resources: [view.request], copiedFrom: view.request.from },
    { confirmed: confirmedLoss },
  );
}

/** Apply a user-scope plan through the transaction engine and record it, so Settings › Activity can undo it. */
export async function applyHomePlan(
  plan: CellActionPlan,
  /** What the change is, for the ledger. `copiedFrom` makes Rust write the audit entry (from, to, what, when). */
  subject: {
    surfaces: SurfaceId[];
    resources: ReadonlyArray<{ kind: GridRow["kind"]; name: string }>;
    copiedFrom?: SurfaceId;
  },
  options: { confirmed?: boolean; offSwitch?: boolean } = {},
): Promise<CellApplyResult> {
  const home = await homeDir();
  // Namespaced: the CLI mints ids from the same clock with the same format,
  // and record_transaction refuses a second, different row for an id
  // (ON CONFLICT DO NOTHING) — so a same-millisecond collision would fail the
  // second apply's record, and the two would share a backups/<ts>/ directory.
  const timestamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-app`;
  const prefix = home.endsWith("/") ? home : `${home}/`;
  // The drawer only ever applies at user scope, so every change is home-rooted
  // and the manifest anchors at home. That is an INVARIANT, not an assumption:
  // the CLI derives both from the change set, and hardcoding them is precisely
  // how the M2 ledger shipped with roots: [] and an unusable manifestRoot. If
  // a project-scope apply is ever added here, this must derive them too —
  // so it is asserted rather than assumed.
  const changes = plan.changes.map((change) => {
    if (!change.path.startsWith(prefix)) {
      throw new Error(
        `${change.path} is outside the home root; the ledger's root derivation needs updating`,
      );
    }
    return {
      root: "home" as const,
      path: change.path.slice(prefix.length),
      before: change.before,
      after: change.after,
    };
  });

  // The write allowlist is derived from the registry in force. Deriving it
  // from the compiled-in table while the plan targets a bundle's path means
  // the transaction root rejects the very path the plan chose.
  const { surfaces: applyRegistry } = await resolveDesktopDefinitions();
  const result = await applyCellAction(
    plan,
    {
      fs: new TauriSurfaceFsProvider(home),
      timestamp,
      roots: {
        home: createHomeTransactionRoot(home, detectDesktopPlatform(), applyRegistry, {
          offSwitch: options.offSwitch,
        }),
      },
    },
    // Not `true`: a disabled button is UX, not a boundary. The engine's own
    // gate must see the real acknowledgement.
    { homeRoot: home, confirmed: options.confirmed ?? false },
  );

  // A no-op apply has nothing to roll back, and applyFileTransaction anchors
  // an empty change set at the PROJECT root — recording manifestRoot: home
  // for it would point rollback at a path that does not exist.
  if (changes.length === 0) return { written: result.written };

  const outcome = await recordAppliedTransaction(
    result,
    changes,
    {
      transactionId: timestamp,
      appliedAt: new Date().toISOString(),
      manifestRoot: home,
      surfaces: subject.surfaces,
      kinds: [...new Set(subject.resources.map((resource) => resource.kind))],
      identityKeys: subject.resources.map((resource) => `${resource.kind}:${resource.name.toLowerCase()}`),
      ...(subject.copiedFrom ? { copiedFrom: subject.copiedFrom } : {}),
    },
    new TauriTransactionLedger(),
  );
  // Returned rather than logged. An earlier version console.warn'd here and
  // called that "surfaced" while the drawer still reported a plain "Applied."
  // — a warning only devtools sees is swallowing with extra steps.
  return {
    written: result.written,
    ...(outcome.error ? { ledgerError: outcome.error } : {}),
  };
}
