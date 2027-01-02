import { useEffect, useId, useRef, useState } from "react";
import { Button, DiffViewer, ErrorNotice } from "@harness-kit/ui";
import { X } from "lucide-react";
import type { BulkCopyPlan, GridRow, SurfaceId } from "@harness-kit/core";
import { useToast } from "../../components/ToastProvider";
import { errorDetails } from "../../lib/error-details";
import { surfaceLabel } from "../../lib/surface-labels";
import {
  MAX_FILES,
  applyBulkCopy,
  buildBulkCopy,
  bulkTitle,
  copied,
  describeItem,
  previewFiles,
  sourceChoices,
  type FilePreview,
} from "./bulk-copy";
import { RowFindingLine } from "./ScanFindings";
import type { RowFinding } from "./scan-view";
import { KIND_LABELS } from "./machine-view-model";

/** Copies the selected rows from one tool to several, as one change with one Undo. */
export function BulkCopyPanel({
  rows,
  targets,
  findings,
  onClose,
  onApplied,
}: {
  /** The selected rows. Keep the same array while the selection is the same: a new one plans again. */
  rows: readonly GridRow[];
  /** Tools in use here, in grid order. */
  targets: readonly SurfaceId[];
  /** Security findings by row key, named here so a risky item is not spread unseen. */
  findings?: ReadonlyMap<string, RowFinding[]>;
  onClose: () => void;
  onApplied: () => void;
}) {
  const fromId = useId();
  const toast = useToast();
  const sources = sourceChoices(rows, targets);
  const [chosenFrom, setChosenFrom] = useState<SurfaceId | null>(null);
  const from = sources.find((choice) => choice.id === chosenFrom)?.id ?? sources[0]?.id;
  const [checked, setChecked] = useState<ReadonlySet<SurfaceId>>(new Set());
  const to = targets.filter((id) => id !== from && checked.has(id));
  // The yes to replacing versions holds for the exact choice it was given for.
  const choice = JSON.stringify([rows.map((row) => row.key), from, to]);
  const [confirmedFor, setConfirmedFor] = useState<string | null>(null);
  const confirmed = confirmedFor === choice;

  const [preview, setPreview] = useState<{
    plan: BulkCopyPlan;
    files: FilePreview[];
    rows: readonly GridRow[];
    choice: string;
    confirmed: boolean;
  } | null>(null);
  // While a new plan is made the old one stays on screen, dimmed, so the
  // checkbox that asked for it keeps the focus. Only a current plan is applied.
  const current =
    preview !== null && preview.rows === rows && preview.choice === choice && preview.confirmed === confirmed;
  const [failure, setFailure] = useState<{ title: string; details: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setFailure(null);
    if (from === undefined || to.length === 0) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    (async () => {
      const plan = await buildBulkCopy(rows, from, to, confirmed);
      const files = await previewFiles(plan);
      if (!cancelled) setPreview({ plan, files, rows, choice, confirmed });
    })().catch((error: unknown) => {
      if (cancelled) return;
      setPreview(null);
      setFailure({ title: "Couldn't plan this copy", details: errorDetails(error) });
    });
    return () => {
      cancelled = true;
    };
    // `choice` stands for from and to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, choice, confirmed, attempt]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented && !busy) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, busy]);

  const apply = async () => {
    if (!preview || !current || from === undefined) return;
    setBusy(true);
    setFailure(null);
    try {
      const applied = await applyBulkCopy(preview.plan, from);
      const title = `Copied ${bulkTitle(preview.plan)}`;
      toast(
        applied.ledgerError
          ? {
              title,
              message: `Not added to the rollback list (${applied.ledgerError}). The backup is still on disk.`,
              variant: "warning",
            }
          : { title, message: "Undo is in Settings › Activity, as one change.", variant: "success" },
      );
      onApplied();
    } catch (error) {
      // Nothing was written: the transaction is all or nothing. Most often a
      // file changed since the preview, so the plan is stale either way.
      setPreview(null);
      setFailure({ title: "Nothing was copied", details: errorDetails(error) });
    } finally {
      setBusy(false);
    }
  };

  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus({ preventScroll: true }), []);

  const plan = preview?.plan;
  const files = preview?.files ?? [];
  const waiting = plan?.items.filter((item) => item.outcome === "needs-confirmation").length ?? 0;
  const tooMany = files.length > MAX_FILES || rows.length > MAX_FILES;

  return (
    <aside className="hk-bulk-panel" data-testid="bulk-copy-panel" aria-label="Copy several resources">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
        <div>
          <h2 ref={headingRef} tabIndex={-1} className="hk-bulk-title">
            Copy several resources
          </h2>
          <p className="hk-scan-note" role="status">
            {rows.length === 0 ? "Click rows in the grid to select them." : `${rows.length} selected`}
          </p>
        </div>
        <button type="button" className="hk-reset-btn hk-bulk-close" onClick={onClose} disabled={busy} aria-label="Stop selecting">
          <X size={13} strokeWidth={1.7} aria-hidden="true" />
        </button>
      </div>

      {from !== undefined && (
        <>
          <div style={{ display: "grid", gap: 4 }}>
            <label className="hk-label" htmlFor={fromId}>
              From
            </label>
            <select
              id={fromId}
              className="hk-select"
              value={from}
              disabled={busy || sources.length < 2}
              onChange={(event) => setChosenFrom(event.target.value as SurfaceId)}
            >
              {sources.map(({ id, count }) => (
                <option key={id} value={id}>
                  {surfaceLabel(id)} (has {count} of {rows.length})
                </option>
              ))}
            </select>
          </div>

          <fieldset className="hk-bulk-targets" disabled={busy}>
            <legend className="hk-label">To</legend>
            {targets
              .filter((id) => id !== from)
              .map((id) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={checked.has(id)}
                    onChange={(event) => {
                      const next = new Set(checked);
                      if (event.target.checked) next.add(id);
                      else next.delete(id);
                      setChecked(next);
                    }}
                  />
                  {surfaceLabel(id)}
                </label>
              ))}
          </fieldset>
        </>
      )}

      {plan && (
        <section aria-label="Preview" aria-busy={!current} className="hk-bulk-preview">
          <ul className="hk-bulk-items">
            {preview.rows.map((row) => (
              <li key={row.key} className="hk-scan-group">
                <div style={{ fontSize: 12, fontWeight: 600, overflowWrap: "anywhere" }}>
                  {row.name} <span className="hk-finding-severity">{KIND_LABELS[row.kind] ?? row.kind}</span>
                </div>
                {findings?.has(row.key) && <RowFindingLine findings={findings.get(row.key)!} />}
                {plan.items
                  .filter(({ request }) => request.kind === row.kind && request.name === row.name)
                  .map((item) => (
                    <p key={item.request.to} className="hk-scan-note" data-outcome={item.outcome}>
                      {surfaceLabel(item.request.to)}: {describeItem(item)}
                    </p>
                  ))}
              </li>
            ))}
          </ul>

          {(waiting > 0 || confirmed) && (
            <label style={{ fontSize: 12, display: "flex", gap: 6, alignItems: "flex-start" }}>
              <input
                type="checkbox"
                checked={confirmed}
                disabled={busy}
                onChange={(event) => setConfirmedFor(event.target.checked ? choice : null)}
              />
              <span>
                {confirmed
                  ? "Replace the versions that differ"
                  : `Replace the ${waiting === 1 ? "version that differs" : `${waiting} versions that differ`} too`}
              </span>
            </label>
          )}

          {files.length > 0 && (
            <div style={{ display: "grid", gap: 6 }} data-testid="bulk-files">
              <h3 className="hk-drawer-heading" style={{ margin: 0 }}>
                {files.length === 1 ? "1 file changes" : `${files.length} files change`}
              </h3>
              {files.map((file) => (
                <details key={file.path} open={files.length <= 3}>
                  <summary className="hk-finding-code" style={{ cursor: "pointer" }}>
                    {file.path}
                    {file.isNew ? " (new file)" : ""}
                  </summary>
                  {file.lines === null ? (
                    <p className="hk-scan-note">Too large to show here.</p>
                  ) : file.lines.length === 0 ? (
                    <p className="hk-scan-note">Only hidden values or formatting change.</p>
                  ) : (
                    <DiffViewer lines={file.lines} />
                  )}
                </details>
              ))}
            </div>
          )}
          {tooMany && (
            <p className="hk-scan-note">
              Undo can put back at most {MAX_FILES} files and resources in one step. Select fewer rows.
            </p>
          )}
        </section>
      )}

      {failure && (
        <ErrorNotice
          title={failure.title}
          details={failure.details}
          action={{ label: "Preview again", onClick: () => setAttempt((count) => count + 1) }}
        />
      )}

      {from !== undefined && (
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <Button
            variant="primary"
            size="sm"
            disabled={!plan || !current || plan.changes.length === 0 || tooMany || busy}
            onClick={() => void apply()}
          >
            {busy ? "Copying…" : plan && copied(plan).length > 0 ? `Copy ${bulkTitle(plan)}` : "Copy"}
          </Button>
          {to.length === 0 && <span className="hk-scan-note" style={{ margin: 0 }}>Choose at least one tool.</span>}
          {plan && plan.changes.length === 0 && (
            <span className="hk-scan-note" style={{ margin: 0 }}>Nothing to copy.</span>
          )}
        </div>
      )}
    </aside>
  );
}
