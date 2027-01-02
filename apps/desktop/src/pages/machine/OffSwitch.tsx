import { useCallback, useEffect, useRef, useState } from "react";
import { Button, ErrorNotice } from "@harness-kit/ui";
import type { GridRow, OffSwitchPlan, SurfaceId } from "@harness-kit/core";
import { useToast } from "../../components/ToastProvider";
import { useRegisterCommands } from "../../lib/commands";
import { errorDetails } from "../../lib/error-details";
import { surfaceLabel } from "../../lib/surface-labels";
import { applyHomePlan } from "./cell-actions";
import { buildOffSwitch, changedLines, describeOffSwitch, switchFor } from "./off-switch";

/**
 * Turn off / Turn on for one tool's copy, in the drawer: the button plans the
 * change and shows it, Apply writes it. Settings › Activity can undo it.
 */
export function OffSwitch({
  row,
  surface,
  detected,
  onApplied,
}: {
  row: GridRow;
  surface: SurfaceId;
  detected: readonly SurfaceId[];
  onApplied?: () => void;
}) {
  const state = switchFor(row, row.cells[surface]);
  const on = state !== null && "on" in state ? state.on : null;
  const [plan, setPlan] = useState<OffSwitchPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ title: string; details: string } | null>(null);
  const toast = useToast();
  const label = surfaceLabel(surface);
  const verb = on ? "Turn on" : "Turn off";

  // A rescan or another row makes the plan stale, including one still being built.
  const current = useRef(row);
  useEffect(() => {
    current.current = row;
    setPlan(null);
    setFailure(null);
  }, [row]);

  const preview = useCallback(async () => {
    if (on === null) return;
    setFailure(null);
    try {
      const next = await buildOffSwitch(row, surface, on, detected);
      if (current.current === row) setPlan(next);
    } catch (error) {
      setFailure({ title: "Couldn't plan this change", details: errorDetails(error) });
    }
  }, [row, surface, on, detected]);

  const apply = async () => {
    if (!plan || on === null) return;
    setBusy(true);
    setFailure(null);
    try {
      const applied = await applyHomePlan(plan, { surface, kind: row.kind, name: row.name }, { offSwitch: true });
      const title = `Turned ${on ? "on" : "off"} ${row.name} in ${label}`;
      toast(
        applied.ledgerError
          ? {
              title,
              message: `Not added to the rollback list (${applied.ledgerError}). The backup is still on disk.`,
              variant: "warning",
            }
          : { title, message: `Restart ${label} if it is open. Undo is in Settings › Activity.`, variant: "success" },
      );
      setPlan(null);
      onApplied?.();
    } catch (error) {
      setFailure({ title: `Couldn't turn ${on ? "on" : "off"} ${row.name} in ${label}`, details: errorDetails(error) });
    } finally {
      setBusy(false);
    }
  };

  useRegisterCommands(
    on === null
      ? []
      : [
          {
            id: `machine.row.switch.${surface}`,
            title: `${verb} ${row.name} in ${label}`,
            group: "Machine",
            keywords: ["enable", "disable", "on", "off"],
            run: preview,
          },
        ],
    [on, row.name, label, preview],
  );

  if (state === null) return null;
  if (on === null) {
    return <p className="hk-scan-note">Only in this project, so it can't be turned off here: its files are shared.</p>;
  }

  const lines = plan?.supported ? changedLines(plan) : null;
  return (
    <div style={{ marginTop: 6 }}>
      {plan === null ? (
        <Button variant="ghost" size="sm" aria-label={`${verb} in ${label}`} onClick={() => void preview()}>
          {verb}
        </Button>
      ) : (
        <div role="group" aria-label={`${verb} in ${label}: preview`} style={{ display: "grid", gap: 8 }}>
          <p role="status" style={{ margin: 0, fontSize: 11.5, color: "var(--fg-base)", overflowWrap: "anywhere" }}>
            {!plan.supported
              ? plan.reason
              : plan.noop
                ? "Already done. Scan again to refresh."
                : describeOffSwitch(plan, on, surface)}
          </p>
          {lines && (
            <pre className="hk-switch-lines" tabIndex={0} aria-label="Changed lines">
              {lines.removed.map((line, index) => (
                <span key={`-${index}`} data-change="removed">{`- ${line}\n`}</span>
              ))}
              {lines.added.map((line, index) => (
                <span key={`+${index}`} data-change="added">{`+ ${line}\n`}</span>
              ))}
            </pre>
          )}
          <div style={{ display: "flex", gap: 6 }}>
            {plan.supported && !plan.noop && (
              <Button variant="primary" size="sm" disabled={busy} onClick={() => void apply()}>
                {verb}
              </Button>
            )}
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPlan(null)}>
              {plan.supported && !plan.noop ? "Cancel" : "Close"}
            </Button>
          </div>
        </div>
      )}
      {failure && <ErrorNotice title={failure.title} details={failure.details} />}
    </div>
  );
}
