import { useCallback, useState } from "react";
import type { GridRow, SurfaceId } from "@harness-kit/core";
import { MachineGrid } from "../machine/MachineGrid";
import {
  MachineFilterStatus,
  MachineSummary,
  useFilterFocusHandoff,
  useMachineFilter,
} from "../machine/MachineSummary";
import { MACHINE_VIEW_PANEL_ID, MachineViewToggle, machineViewTabId } from "../machine/MachineViewToggle";
import { useMachineView } from "../machine/useMachineView";
import { RowDrawer } from "../machine/RowDrawer";
import { DriftView } from "../drift/DriftView";
import { summarizeDrift } from "../drift/drift-data";
import { DRIFT_FIXTURE_ENTRIES } from "./drift-fixture-data";
import { MACHINE_FIXTURE_INVENTORY, MACHINE_FIXTURE_SCANS, MACHINE_FIXTURE_UPDATES } from "./machine-fixture-data";
import { findingsByRow, scanStatusText } from "../machine/scan-view";

const FIXTURE_FINDINGS = findingsByRow(MACHINE_FIXTURE_SCANS);
const FIXTURE_UPDATE_ROWS = new Set(MACHINE_FIXTURE_UPDATES.available.map((copy) => copy.row));
const FIXTURE_SCANNED = [...MACHINE_FIXTURE_SCANS.values()].flat().length;

/** The Drift fixture's entries, summarised as if Drift had scanned them. */
const DRIFT_FIXTURE_SUMMARY = summarizeDrift(DRIFT_FIXTURE_ENTRIES, new Set());

/**
 * Dev-only screenshot harness for the Machine grid — renders the grid,
 * totals strip, and row drawer with static fixture data so Playwright can
 * capture layout/CSS without a live Tauri/core backend. `?view=drift` shows
 * the Drift view instead, from the Drift fixture's entries (the strip's
 * Drift cell counts them, as if Drift had scanned; `harness=` narrows both).
 * View switching, the Drift cell and the drawer rules come from
 * useMachineView, the page's own hook. Not linked from any nav; reachable
 * only by direct URL, and only in dev builds (see App.tsx).
 */
export default function MachineFixture() {
  const inventory = MACHINE_FIXTURE_INVENTORY;
  const [selectedRow, setSelectedRow] = useState<GridRow | null>(
    inventory.rows.find((row) => row.key === "mcp-server:github") ?? null,
  );
  const [clickedSurface, setClickedSurface] = useState<SurfaceId | null>(null);
  const clearSelection = useCallback(() => setSelectedRow(null), []);
  const { view, setView, drift, drawerRow, regionRef, harness } = useMachineView({
    selectedRow,
    clearSelection,
    initialDriftSummary: DRIFT_FIXTURE_SUMMARY,
  });
  const { filter, setFilter, variants, shownRows } = useMachineFilter(
    inventory,
    selectedRow?.key ?? null,
    clearSelection,
    FIXTURE_FINDINGS,
  );
  const shownFilter = view === "grid" ? filter : "all";
  const { stripRef, changeFilter } = useFilterFocusHandoff(shownFilter, setFilter);
  const driftEntries = harness
    ? DRIFT_FIXTURE_ENTRIES.filter((entry) => entry.item.adapter === harness)
    : DRIFT_FIXTURE_ENTRIES;

  return (
    <div className="hk-page" data-drawer-open={drawerRow ? "" : undefined}>
      <div className="hk-page-head">
        <div>
          <h1 className="hk-page-title">Machine</h1>
          <p className="hk-page-subtitle">
            Every AI-harness resource on this machine, across all supported surfaces.
          </p>
        </div>
      </div>
      <MachineSummary
        inventory={inventory}
        variants={variants}
        filter={shownFilter}
        onFilterChange={changeFilter}
        stripRef={stripRef}
        drift={drift}
        scan={{ findings: FIXTURE_FINDINGS, complete: true }}
      />
      <div ref={regionRef} data-testid="machine-view-region">
        <MachineViewToggle view={view} onChange={setView} />
        <section role="tabpanel" id={MACHINE_VIEW_PANEL_ID} aria-labelledby={machineViewTabId(view)}>
          {view === "drift" ? (
            <div style={{ marginTop: 20 }} data-testid="machine-drift-view">
              <DriftView
                embedded
                entries={DRIFT_FIXTURE_ENTRIES}
                filteredEntries={driftEntries}
                acknowledged={new Set()}
                loading={false}
                error={null}
                harnessFilter={harness}
                showAcknowledged={false}
                onToggleShowAcknowledged={() => {}}
                onFixAll={() => {}}
                onFixOne={() => {}}
                onAcknowledge={() => {}}
                onUnacknowledge={() => {}}
                onRescan={() => {}}
              />
            </div>
          ) : (
            <>
              <p className="hk-machine-filter-status" style={{ margin: 0 }}>
                {scanStatusText(MACHINE_FIXTURE_SCANS, FIXTURE_SCANNED, FIXTURE_SCANNED)}
              </p>
              <MachineFilterStatus
                filter={shownFilter}
                shownCount={shownRows.length}
                totalCount={inventory.rows.length}
                onFilterChange={changeFilter}
              />
              <div style={{ marginTop: 20 }}>
                <MachineGrid
                  inventory={{ ...inventory, rows: shownRows }}
                  variants={variants}
                  findings={FIXTURE_FINDINGS}
                  updates={FIXTURE_UPDATE_ROWS}
                  selectedRowKey={selectedRow?.key ?? null}
                  onRowClick={(row, surface) => {
                    setSelectedRow(row);
                    setClickedSurface(surface ?? null);
                  }}
                />
              </div>
            </>
          )}
        </section>
      </div>
      {drawerRow && (
        <RowDrawer
          row={drawerRow}
          diffs={inventory.diffs.filter((diff) => diff.row === drawerRow.key)}
          gaps={inventory.gaps}
          surfaceOrder={inventory.surfaces.map((surface) => surface.id)}
          initialTarget={clickedSurface ?? undefined}
          updates={MACHINE_FIXTURE_UPDATES}
          scans={MACHINE_FIXTURE_SCANS.get(drawerRow.key)}
          onClose={() => setSelectedRow(null)}
        />
      )}
    </div>
  );
}
