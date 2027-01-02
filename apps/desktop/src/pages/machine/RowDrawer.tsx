import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, ErrorNotice } from "@harness-kit/ui";
import { ArrowRight, X } from "lucide-react";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import type { GridRow, MachineDiff, MachineGap, SurfaceId } from "@harness-kit/core";
import { getSurface, isDisplayOnlyKind } from "@harness-kit/core";
import { surfaceLabel } from "../../lib/surface-labels";
import { errorDetails } from "../../lib/error-details";
import { useToast } from "../../components/ToastProvider";
import { useRegisterCommands } from "../../lib/commands";
import { KIND_LABELS, shortDigest } from "./machine-view-model";
import {
  applyCellActionViaTauri,
  buildCellAction,
  divergentTargets,
  leavesOutText,
  missingTargets,
  presentSources,
} from "./cell-actions";
import type { CellActionView } from "./cell-actions";
import { rowBaselineSource } from "./cell-state";
import { baselineCompileCommand } from "./team-baseline";
import { OffSwitch } from "./OffSwitch";
import { ScanSection } from "./ScanFindings";
import { UpdatesSection } from "./SkillUpdates";
import type { SkillUpdatesState } from "./useSkillUpdates";
import type { ItemScan } from "./installed-scan";
import { deprecatedAfterFor, docLabels, formatVerifiedDate, writesToTrustGatedStore } from "./surface-facts";

/**
 * Side drawer for one grid row: per-surface entries (scope + provenance),
 * cross-surface FieldDeltas rendered verbatim (paths are display-only per
 * core's contract), and the three sync actions (AC-11).
 */

function renderValue(value: unknown): string {
  if (value === undefined) return "—";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export interface RowDrawerProps {
  row: GridRow;
  diffs: MachineDiff[];
  /** The engine's gaps for this inventory — what is actually closable. */
  gaps: MachineGap[];
  /** The grid's column order: orders the selects and breaks baseline ties. */
  surfaceOrder: SurfaceId[];
  /** Surfaces in use here; a folder only an unused one would share is not shared. Defaults to all. */
  detected?: readonly SurfaceId[];
  onClose: () => void;
  /** Re-scan after a successful apply so the grid reflects the write. */
  onApplied?: () => void;
  /**
   * The surface of the grid cell that was clicked (AC-57): the first choice
   * for "To". Ignored when that surface cannot receive a copy from the chosen
   * source (it holds the same content, or cannot take this resource).
   */
  initialTarget?: SurfaceId;
  /**
   * Set for a row that exists only because the team baseline declares it
   * (AC-26): the machine has no source surface to copy from, so the drawer
   * offers the CLI that compiles the baseline instead of Apply.
   */
  baselineMissing?: { projectDir: string };
  /** This row's security scan results, one per installed copy. */
  scans?: readonly ItemScan[];
  /** True while copies of this row may still be scanned. */
  scanPending?: boolean;
  /** Newer versions of installed skills. */
  updates?: SkillUpdatesState;
}

const NO_SCANS: readonly ItemScan[] = [];

export function RowDrawer({
  row,
  diffs,
  gaps,
  surfaceOrder,
  detected = surfaceOrder,
  onClose,
  onApplied,
  initialTarget,
  baselineMissing,
  scans = NO_SCANS,
  scanPending = false,
  updates,
}: RowDrawerProps) {
  const presentSurfaces = Object.entries(row.cells).filter(
    ([, cell]) => cell.status === "present",
  );

  // Escape closes the drawer, unless something above it (the title-bar
  // project menu, which stays usable while the drawer is open) already
  // handled that Escape.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // Focus moves into the drawer on open and returns to the cell that opened
  // it on close (AC-61). Not a trap: the drawer is not modal.
  const drawerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    drawerRef.current?.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      const leftInDrawer = !active || active === document.body || (drawerRef.current?.contains(active) ?? false);
      if (leftInDrawer && opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <aside
      ref={drawerRef}
      tabIndex={-1}
      data-testid="machine-row-drawer"
      aria-label={`${row.name} details`}
      style={{
        // Starts below the title bar so its project selector stays visible
        // and clickable while the drawer is open.
        position: "fixed",
        top: "var(--titlebar-height)",
        right: 0,
        bottom: 0,
        width: "var(--hk-drawer-width)",
        zIndex: 60,
        outline: "none", // focus lands here on open (tabIndex -1), not a tab stop
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-surface)",
        boxShadow: "var(--shadow-lg)",
        overflowY: "auto",
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: "16px 18px 12px",
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              fontSize: 10,
              fontWeight: 650,
              letterSpacing: "0.05em",
              textTransform: "uppercase",
              color: "var(--fg-subtle)",
            }}
          >
            {KIND_LABELS[row.kind] ?? row.kind}
          </div>
          <h2
            style={{
              margin: "2px 0 0",
              fontSize: 15,
              fontWeight: 600,
              letterSpacing: "-0.2px",
              color: "var(--fg-base)",
              overflowWrap: "anywhere",
            }}
          >
            {row.name}
          </h2>
        </div>
        <button
          type="button"
          className="hk-reset-btn"
          onClick={onClose}
          aria-label="Close details"
          style={{
            width: 24,
            height: 24,
            borderRadius: 6,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            background: "var(--bg-elevated)",
            color: "var(--fg-muted)",
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          <X size={13} strokeWidth={1.7} aria-hidden="true" />
        </button>
      </div>

      {/* Per-surface entries */}
      <div style={{ padding: "0 18px 14px" }}>
        <div
          style={{
            fontSize: 10,
            fontWeight: 650,
            letterSpacing: "0.05em",
            textTransform: "uppercase",
            color: "var(--fg-subtle)",
            marginBottom: 6,
          }}
        >
          Where it lives
        </div>
        {presentSurfaces.length === 0 && (
          <p style={{ margin: 0, fontSize: 11.5, color: "var(--fg-muted)" }}>
            Not present on any detected surface.
          </p>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {presentSurfaces.map(([surfaceId, cell]) => (
            <div
              key={surfaceId}
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                background: "var(--bg-elevated)",
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--fg-base)" }}>
                {surfaceLabel(surfaceId as Parameters<typeof surfaceLabel>[0])}
              </div>
              {cell.entries.map((entry, entryIndex) => (
                <div
                  key={entryIndex}
                  style={{
                    marginTop: 3,
                    fontSize: 10.5,
                    color: "var(--fg-muted)",
                    display: "flex",
                    gap: 6,
                    alignItems: "baseline",
                    flexWrap: "wrap",
                  }}
                >
                  <span
                    className="hk-table-mono"
                    style={{ color: "var(--accent-text)", fontSize: 9.5 }}
                  >
                    {entry.scope}
                    {entry.linked ? ", link" : ""}
                    {entry.off ? ", off" : ""}
                  </span>
                  <span
                    className="hk-table-mono"
                    style={{ overflowWrap: "anywhere", fontSize: 10 }}
                  >
                    {entry.provenance.file}
                  </span>
                  <span className="hk-table-mono" style={{ color: "var(--fg-subtle)", fontSize: 9.5 }}>
                    {shortDigest(entry.digest)}
                  </span>
                  {(() => {
                    const removed = deprecatedAfterFor(
                      surfaceId as SurfaceId,
                      entry.scope,
                      entry.provenance.file,
                    );
                    return removed ? (
                      <span
                        style={{
                          padding: "1px 6px",
                          borderRadius: 4,
                          fontSize: 9.5,
                          fontWeight: 600,
                          background: "var(--warning-light)",
                          color: "color-mix(in srgb, var(--warning) 50%, var(--fg-base))",
                        }}
                      >
                        Deprecated format, removed {removed}
                      </span>
                    ) : null;
                  })()}
                </div>
              ))}
              <OffSwitch row={row} surface={surfaceId as SurfaceId} detected={detected} onApplied={onApplied} />
              <SurfaceVerification surfaceId={surfaceId as SurfaceId} />
            </div>
          ))}
        </div>
      </div>

      {updates && <UpdatesSection row={row.key} updates={updates} />}

      <ScanSection scans={scans} pending={scanPending} />

      {/* Cross-surface differences */}
      {diffs.length > 0 && (
        <div style={{ padding: "0 18px 14px" }}>
          <div
            style={{
              fontSize: 10,
              fontWeight: 650,
              letterSpacing: "0.05em",
              textTransform: "uppercase",
              color: "var(--fg-subtle)",
              marginBottom: 6,
            }}
          >
            Differences
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {diffs.map((diff, diffIndex) => (
              <div
                key={diffIndex}
                data-testid="machine-diff"
                style={{
                  padding: "8px 10px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                }}
              >
                <div style={{ fontSize: 11, fontWeight: 600, color: "var(--fg-base)" }}>
                  {surfaceLabel(diff.surfaces[0])} vs {surfaceLabel(diff.surfaces[1])}
                </div>
                <div style={{ marginTop: 4, display: "flex", flexDirection: "column", gap: 3 }}>
                  {diff.delta.map((delta, deltaIndex) => (
                    <div key={deltaIndex} style={{ fontSize: 10.5, lineHeight: 1.5 }}>
                      <span className="hk-table-mono" style={{ color: "var(--fg-base)" }}>
                        {delta.path}
                      </span>{" "}
                      <span style={{ color: "var(--fg-subtle)" }}>({delta.kind})</span>
                      <div
                        className="hk-table-mono"
                        style={{ color: "var(--fg-muted)", fontSize: 10, overflowWrap: "anywhere" }}
                      >
                        {renderValue(delta.left)} → {renderValue(delta.right)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Keyed by row and clicked cell: another row's source and target choices
          must not carry over, and a click on another cell of this row starts
          over with that cell as the target. */}
      {baselineMissing ? (
        <BaselineMissingActions row={row} projectDir={baselineMissing.projectDir} />
      ) : isDisplayOnlyKind(row.kind) ? (
        <p style={{ margin: 0, padding: "0 18px 18px", fontSize: 12, color: "var(--fg-muted)" }}>
          {KIND_LABELS[row.kind]} are listed here, not copied, because each tool writes them its own way. To
          change one, edit its file.
        </p>
      ) : (
        <RowActions
          key={`${row.key}|${initialTarget ?? ""}`}
          row={row}
          gaps={gaps}
          surfaceOrder={surfaceOrder}
          onApplied={onApplied}
          initialTarget={initialTarget}
        />
      )}
    </aside>
  );
}

/** "Verified <date>" and the vendor docs it was checked against, opened outside the app. */
function SurfaceVerification({ surfaceId }: { surfaceId: SurfaceId }) {
  const { verifiedAt, docs } = getSurface(surfaceId);
  const labels = docLabels(docs);
  return (
    <div
      style={{
        marginTop: 6,
        fontSize: 10,
        color: "var(--fg-subtle)",
        display: "flex",
        gap: 8,
        alignItems: "baseline",
        flexWrap: "wrap",
      }}
    >
      <span>Verified {formatVerifiedDate(verifiedAt)}</span>
      {docs.map((url, index) => (
        <a
          key={url}
          href={url}
          onClick={(event) => {
            event.preventDefault();
            void openExternal(url);
          }}
          style={{ color: "var(--accent-text)", textDecoration: "underline", textUnderlineOffset: 2 }}
        >
          {labels[index]}
        </a>
      ))}
    </div>
  );
}

/** `ids` in `order`; ids `order` does not name keep their relative order at the end. */
function inSurfaceOrder(ids: SurfaceId[], order: SurfaceId[]): SurfaceId[] {
  const rank = (id: SurfaceId) => {
    const index = order.indexOf(id);
    return index === -1 ? order.length : index;
  };
  return [...ids].sort((a, b) => rank(a) - rank(b));
}

const selectStyle = { minWidth: 0 } as const;

/**
 * A row the team baseline declares and this machine has nowhere (AC-26).
 * There is no source surface, so there is no copy and no direct apply: the
 * way to close it is compiling the baseline with the CLI.
 */
function BaselineMissingActions({ row, projectDir }: { row: GridRow; projectDir: string }) {
  const [status, setStatus] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const command = baselineCompileCommand(projectDir);
  const copy = useCallback(async () => {
    setFailure(null);
    try {
      await navigator.clipboard.writeText(command);
      setStatus("CLI command copied.");
    } catch (error) {
      setStatus(null);
      setFailure(errorDetails(error));
    }
  }, [command]);
  return (
    <div
      data-testid="baseline-missing-actions"
      style={{ padding: "0 18px 18px", display: "flex", flexDirection: "column", gap: 8 }}
    >
      <div
        style={{
          fontSize: 10,
          fontWeight: 650,
          letterSpacing: "0.05em",
          textTransform: "uppercase",
          color: "var(--fg-subtle)",
        }}
      >
        Team baseline
      </div>
      <p style={{ fontSize: 12, margin: 0 }}>
        The team baseline declares {row.name}, and this machine has it on no surface, so there is
        nothing to copy from. Compile the baseline to add it:
      </p>
      <code style={{ fontSize: 11, opacity: 0.8, wordBreak: "break-all" }}>{command}</code>
      <div>
        <Button variant="ghost" size="sm" onClick={copy}>
          Copy CLI command
        </Button>
      </div>
      {failure && <ErrorNotice title="Couldn't copy" details={failure} />}
      {status && (
        <p style={{ fontSize: 12, margin: 0 }} role="status">
          {status}
        </p>
      )}
    </div>
  );
}

/**
 * The three action surfaces for one row (AC-11, AC-28). The displayed CLI
 * string comes from core's own builder, so it is literally the string the CLI
 * parses rather than a second hand-written formatter that could drift.
 */
function RowActions({
  row,
  gaps,
  surfaceOrder,
  onApplied,
  initialTarget,
}: {
  row: GridRow;
  gaps: MachineGap[];
  surfaceOrder: SurfaceId[];
  onApplied?: () => void;
  initialTarget?: SurfaceId;
}) {
  const sources = inSurfaceOrder(presentSources(row), surfaceOrder);
  // AC-15: default to the copy holding the row's baseline digest, the one the
  // grid does NOT mark "differs". The first present surface can be the odd
  // one out, and copying from it would spread the outlier.
  const defaultSource = rowBaselineSource(row, surfaceOrder) ?? sources[0];
  // Choices are derived, not synced by effects: a stored pick that is no
  // longer valid (a rescan changed the row, or a new source changed the
  // target list) falls back to the default on the same render.
  const [chosenSource, setSource] = useState<SurfaceId | null>(null);
  const source =
    chosenSource !== null && sources.includes(chosenSource) ? chosenSource : defaultSource;
  // Engine gaps, not raw "absent" cells: a target that cannot receive this
  // resource (a plugin from a marketplace it has not registered) is absent
  // but not offerable.
  // Gap targets (nothing there) and diff targets (something different there)
  // are different actions: the second replaces content, so it is listed
  // separately and gated on an explicit acknowledgement below.
  const gapTargets = inSurfaceOrder(missingTargets(row, gaps), surfaceOrder);
  const diffTargets =
    source === undefined ? [] : inSurfaceOrder(divergentTargets(row, source), surfaceOrder);
  const targets = [...gapTargets, ...diffTargets];
  const [chosenTarget, setTarget] = useState<SurfaceId | null>(initialTarget ?? null);
  const target: SurfaceId | "" =
    chosenTarget !== null && targets.includes(chosenTarget) ? chosenTarget : (targets[0] ?? "");
  // Whether ANY source has something to copy. A source whose digest is
  // unknown has no diff targets of its own; picking it must not replace the
  // selects with "nothing to sync" and strand the user without a way back.
  const anyTargets =
    gapTargets.length > 0 || sources.some((id) => divergentTargets(row, id).length > 0);
  const [view, setView] = useState<CellActionView | null>(null);
  const sourceId = useId();
  const targetId = useId();
  const [status, setStatus] = useState<string | null>(null);
  // A failed plan or apply (AC-20). No action of its own: changing the
  // selects plans again, and Apply is right above it.
  const [failure, setFailure] = useState<{ title: string; details: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmedLoss, setConfirmedLoss] = useState(false);
  const [spent, setSpent] = useState(false);
  // The surface a trust-gated write landed on; set by a successful apply and
  // kept through the rescan that follows it. Cleared when the user picks a
  // different source or target.
  const [trustNote, setTrustNote] = useState<SurfaceId | null>(null);

  useEffect(() => {
    setConfirmedLoss(false);
    setStatus(null);
    setFailure(null);
    // Drop the old plan first: planning does file I/O, and until it resolves
    // Apply must not run the previous from → to pair under the new selects.
    setView(null);
    setSpent(false);
    if (!source || !target) return;
    let cancelled = false;
    buildCellAction(row, source, target as SurfaceId)
      .then((next) => {
        if (!cancelled) setView(next);
      })
      .catch((error: unknown) => {
        if (!cancelled) setFailure({ title: "Couldn't plan this change", details: errorDetails(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [row, source, target]);

  const copy = useCallback(async (text: string, label: string) => {
    await navigator.clipboard.writeText(text);
    setStatus(`${label} copied.`);
  }, []);

  const toast = useToast();
  const apply = useCallback(async () => {
    if (!view) return;
    setBusy(true);
    setFailure(null);
    try {
      const applied = await applyCellActionViaTauri(view, confirmedLoss);
      setStatus(
        applied.ledgerError
          ? `Applied, but this change was not added to the rollback list (${applied.ledgerError}). The backup is still on disk.`
          : "Applied.",
      );
      // The rescan below replaces this row and clears the status line, so
      // the toast is what the user sees (AC-16). Named from the request that
      // ran, not the selects, which the rescan may re-default.
      const surface = surfaceLabel(view.request.to);
      const title =
        view.plan.plugin !== undefined
          ? `Installed ${view.request.name} on ${surface}`
          : `Copied ${view.request.name} to ${surface}`;
      toast(
        applied.ledgerError
          ? {
              title,
              message: `Not added to the rollback list (${applied.ledgerError}). The backup is still on disk.`,
              variant: "warning",
            }
          : { title, variant: "success" },
      );
      // Spent: the drawer stays open through the rescan, and a second click
      // on this plan would write again. Apply stays off until the rescanned
      // row rebuilds the plan; the CLI and prompt stay usable, including when
      // the rescan fails and the row never changes.
      setSpent(true);
      setConfirmedLoss(false);
      if (writesToTrustGatedStore(
          view.request.to,
          view.request.kind,
          view.request.scope,
          view.plan.changes.map((change) => change.path),
        )) {
        setTrustNote(view.request.to);
      }
      onApplied?.();
    } catch (error) {
      setStatus(null);
      setFailure({
        title:
          view.plan.plugin !== undefined
            ? `Couldn't install ${view.request.name} on ${surfaceLabel(view.request.to)}`
            : `Couldn't copy ${view.request.name} to ${surfaceLabel(view.request.to)}`,
        details: errorDetails(error),
      });
    } finally {
      setBusy(false);
    }
  }, [view, onApplied, confirmedLoss, toast]);

  // ⌘K (spec AC-21): the drawer's "Copy CLI command", disabled while the
  // plan is still being built, as the button is. Absent when the drawer
  // offers no actions.
  const hasActions = anyTargets && source !== undefined;
  useRegisterCommands(
    hasActions
      ? [
          {
            id: "machine.row.copy-cli",
            title: `Copy CLI command for ${row.name}`,
            group: "Machine",
            keywords: ["cli", "copy", "sync"],
            disabled: !view,
            run: () => (view ? copy(view.cli, "CLI command") : undefined),
          },
        ]
      : [],
    [hasActions, view === null, row.name],
  );

  if (!anyTargets || !source) {
    return (
      <div style={{ marginTop: "auto", padding: "14px 18px 18px", fontSize: 12, opacity: 0.7 }}>
        {sources.length === 0 && Object.values(row.cells).some((cell) => cell.off)
          ? "Turned off everywhere it is installed. Turn it on to copy it."
          : !anyTargets
          ? "Present on every surface that supports it — nothing to copy."
          : "Not present on any surface — nothing to copy from."}
      </div>
    );
  }

  const lossBlocked = view?.plan.requiresConfirmation === true && !confirmedLoss;

  return (
    <div style={{ marginTop: "auto", padding: "14px 18px 18px", display: "grid", gap: 10 }}>
      {/* AC-15: from → to. The source stays a select (disabled) when there is
          only one, so the row does not change shape between rows. */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)",
          alignItems: "end",
          gap: 8,
          fontSize: 12,
        }}
      >
        <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
          <label className="hk-label" htmlFor={sourceId}>
            From
          </label>
          <select
            id={sourceId}
            value={source}
            onChange={(event) => {
              setTrustNote(null);
              setSource(event.target.value as SurfaceId);
            }}
            disabled={sources.length < 2}
            className="hk-select"
            style={selectStyle}
          >
            {sources.map((id) => (
              <option key={id} value={id}>
                {surfaceLabel(id)}
              </option>
            ))}
          </select>
        </div>
        <ArrowRight
          size={13}
          strokeWidth={1.7}
          aria-hidden="true"
          style={{ color: "var(--fg-subtle)", marginBottom: 10 }}
        />
        <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
          <label className="hk-label" htmlFor={targetId}>
            To
          </label>
          <select
            id={targetId}
            value={target}
            onChange={(event) => {
              setTrustNote(null);
              setTarget(event.target.value as SurfaceId);
            }}
            disabled={targets.length === 0}
            className="hk-select"
            style={selectStyle}
          >
            {targets.length === 0 && <option value="">Nothing differs from this source</option>}
            {gapTargets.length > 0 && diffTargets.length > 0 ? (
              <>
                <optgroup label="Missing">
                  {gapTargets.map((id) => (
                    <option key={id} value={id}>
                      {surfaceLabel(id)}
                    </option>
                  ))}
                </optgroup>
                {/* Replaces content: the overwrite acknowledgement below applies. */}
                <optgroup label="Has a different version">
                  {diffTargets.map((id) => (
                    <option key={id} value={id}>
                      {surfaceLabel(id)}
                    </option>
                  ))}
                </optgroup>
              </>
            ) : (
              targets.map((id) => (
                <option key={id} value={id}>
                  {surfaceLabel(id)}
                </option>
              ))
            )}
          </select>
        </div>
      </div>

      {view?.plan.carriesSecret && (
        <p style={{ fontSize: 12, margin: 0 }} data-testid="secret-badge">
          Contains a secret value, copied literally to this machine only.
        </p>
      )}

      {view?.plan.leavesOut && !view.plan.noop && (
        <p style={{ fontSize: 12, margin: 0 }}>{leavesOutText(view.plan.leavesOut)}</p>
      )}

      {view?.plan.requiresConfirmation && (
        <label style={{ fontSize: 12, display: "flex", gap: 6, alignItems: "flex-start" }}>
          <input
            type="checkbox"
            checked={confirmedLoss}
            onChange={(event) => setConfirmedLoss(event.target.checked)}
            aria-label={
              view.plan.overwrites === undefined
                ? "Acknowledge capability loss"
                : row.kind === "instructions"
                  ? "Acknowledge updating the Harness Kit block"
                  : "Acknowledge overwriting the target's version"
            }
          />
          {view.plan.overwrites === undefined ? (
            <span>
              {surfaceLabel(target as SurfaceId)} cannot fully express this:{" "}
              {view.plan.loss?.losses.map((item) => item.detail).join("; ")}
            </span>
          ) : (
            // AC-11 diff case. The target already has this resource with
            // different content; naming each field is the whole point — the
            // action was deferred from M2 because a one-click copy would
            // silently pick a winner.
            <span data-testid="overwrite-warning">
              {row.kind === "instructions" ? (
                <>
                  {view.plan.targetInstructions?.hasBlock
                    ? view.plan.targetInstructions.hasOwnText
                      ? `${surfaceLabel(target as SurfaceId)} already has a Harness Kit block and text of its own outside it. Applying updates the block; the text outside it stays, so the two will still differ.`
                      : `${surfaceLabel(target as SurfaceId)} already has a Harness Kit block with different content. Applying updates that block.`
                    : `${surfaceLabel(target as SurfaceId)} already has its own instructions. Applying adds a Harness Kit block; its text stays, so the two will still differ.`}
                </>
              ) : (
                <>
                  {surfaceLabel(target as SurfaceId)} already has this. Applying replaces its
                  version:{" "}
                  {view.plan.overwrites
                    .map((delta) => `${delta.path} (${delta.kind})`)
                    .join(", ")}
                </>
              )}
            </span>
          )}
        </label>
      )}

      {view && !view.plan.supported && (
        <p style={{ fontSize: 12, margin: 0 }}>{view.plan.reason}</p>
      )}

      {view && (
        <code style={{ fontSize: 11, opacity: 0.8, wordBreak: "break-all" }}>{view.cli}</code>
      )}

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <Button
          variant="primary"
          size="sm"
          disabled={
            !view ||
            !view.plan.supported ||
            view.plan.noop ||
            lossBlocked ||
            busy ||
            spent
          }
          onClick={apply}
        >
          {view?.plan.noop ? "Up to date" : "Apply"}
        </Button>
        <Button variant="ghost" size="sm" disabled={!view} onClick={() => view && copy(view.cli, "CLI command")}>
          Copy CLI command
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!view}
          onClick={() => view && copy(view.prompt, "Agent prompt")}
        >
          Copy prompt
        </Button>
      </div>

      {failure && <ErrorNotice title={failure.title} details={failure.details} />}

      {status && (
        <p style={{ fontSize: 12, margin: 0 }} role="status">
          {status}
        </p>
      )}

      {trustNote && (
        <p style={{ fontSize: 12, margin: 0, color: "var(--fg-muted)" }}>
          Project file loads only after you trust the folder in {surfaceLabel(trustNote)}
        </p>
      )}
    </div>
  );
}
