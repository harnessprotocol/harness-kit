import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, EmptyState, ErrorNotice } from "@harness-kit/ui";
import { ChevronRight, RotateCw, ScanSearch } from "lucide-react";
import type { GridRow, InstalledItem, MachineInventory, SurfaceDescriptor, SurfaceId } from "@harness-kit/core";
import { errorDetails } from "../../lib/error-details";
import { surfaceLabel } from "../../lib/surface-labels";
import { useProjectDir } from "../../lib/project-dir";
import { useRegisterCommands } from "../../lib/commands";
import { filterRows } from "./machine-view-model";
import { loadMachineInventory } from "./machine-data";
import {
  NO_TEAM_BASELINE,
  buildTeamBaselineView,
  readTeamBaseline,
  withSyntheticRows,
  type TeamBaselineState,
} from "./team-baseline";
import { MachineGrid } from "./MachineGrid";
import { useInstalledScan } from "./useInstalledScan";
import { findingsByRow, scanStatusText } from "./scan-view";
import {
  MachineFilterStatus,
  MachineSummary,
  useFilterFocusHandoff,
  useMachineFilter,
} from "./MachineSummary";
import { MACHINE_VIEW_PANEL_ID, MachineViewToggle, machineViewTabId } from "./MachineViewToggle";
import { useMachineView } from "./useMachineView";
import { BulkCopyPanel } from "./BulkCopyPanel";
import { bulkSources } from "./bulk-copy";
import { RowDrawer } from "./RowDrawer";
import { UpdatesStatus } from "./SkillUpdates";
import { useSkillUpdates } from "./useSkillUpdates";
import { FirstHarnessStep } from "./FirstHarnessStep";
import DriftPage from "../drift/DriftPage";

/**
 * Machine (Task 14): cross-surface inventory of this machine, whose row
 * drawer applies changes between surfaces. The project comes from the title
 * bar's selector (AC-17, lib/project-dir.ts). The last project chosen is
 * restored at launch and adds project-scope stores to the scan; with none
 * chosen the scan is machine-only. Every change of project starts a new scan
 * with nothing selected.
 *
 * Two views share the page head and summary strip (spec AC-18, design D6):
 * the surface grid and Drift against harness.yaml, chosen by `?view=`
 * (legacy `?drift=1` still selects Drift). See useMachineView.
 */
export default function MachinePage() {
  const [inventory, setInventory] = useState<MachineInventory | null>(null);
  // What the last scan found installed; the security scan runs over it.
  const [items, setItems] = useState<InstalledItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [projectDir] = useProjectDir();
  const [selectedRow, setSelectedRow] = useState<GridRow | null>(null);
  // The cell clicked to open the drawer: its surface is the drawer's first "To" choice (AC-57).
  const [clickedSurface, setClickedSurface] = useState<SurfaceId | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);
  const [projectDegraded, setProjectDegraded] = useState(false);
  // The project's committed harness.yaml (AC-26), read with each scan, and the
  // registry that scan used, which baseline coverage must share.
  const [teamBaseline, setTeamBaseline] = useState<TeamBaselineState>(NO_TEAM_BASELINE);
  const [registry, setRegistry] = useState<SurfaceDescriptor[] | undefined>(undefined);

  /**
   * `keepSelection` (after an apply) refreshes whatever row is selected WHEN
   * THE SCAN LANDS to the new inventory's row with the same key, closing the
   * drawer if that row is gone. Read at landing, not at the call: the user may
   * have closed the drawer or picked another row while the scan ran. Every
   * other caller starts over with nothing selected.
   *
   * Only the latest scan lands. Scans can overlap (the title bar's project
   * selector is live while one runs, and an apply starts its own), and a slow
   * older one must not overwrite a newer result.
   */
  const loadSeq = useRef(0);
  const load = useCallback(async (dir: string | null, keepSelection = false) => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    if (!keepSelection) setSelectedRow(null);
    try {
      const result = await loadMachineInventory(dir);
      const baseline = await readTeamBaseline(dir);
      if (seq !== loadSeq.current) return;
      setInventory(result.inventory);
      setItems(result.items);
      setTeamBaseline(baseline);
      setRegistry(result.registry);
      setProjectDegraded(result.projectDegraded);
      if (keepSelection) {
        setSelectedRow((current) =>
          current ? (result.inventory.rows.find((row) => row.key === current.key) ?? null) : null,
        );
      }
    } catch (err) {
      if (seq === loadSeq.current) {
        setError(errorDetails(err));
        // The baseline belongs to the project this scan was for; a failed scan
        // must not leave the previous project's column on the grid.
        setTeamBaseline(NO_TEAM_BASELINE);
      }
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, []);

  // The first scan, and a new one whenever the project changes.
  useEffect(() => {
    load(projectDir);
  }, [projectDir, load]);

  const skippedSurfaces = useMemo(
    () => (inventory ? inventory.surfaces.filter((surface) => surface.skipped.length > 0) : []),
    [inventory],
  );
  const totalSkipped = skippedSurfaces.reduce((total, surface) => total + surface.skipped.length, 0);

  const clearSelection = useCallback(() => setSelectedRow(null), []);
  const { view, setView, drift, onDriftSummary, drawerRow, regionRef } = useMachineView({
    selectedRow,
    clearSelection,
    // The strip arrives with the first scan, above the view region.
    layoutSettled: !(loading && !inventory),
  });
  const baselineView = useMemo(
    () =>
      inventory && teamBaseline.status === "ready"
        ? buildTeamBaselineView(inventory, teamBaseline.config, registry)
        : null,
    [inventory, teamBaseline, registry],
  );
  // A row that only the baseline declares is not in the inventory, so the
  // filter hook must not treat it as a vanished selection.
  const selectedBaselineOnly =
    selectedRow !== null &&
    baselineView?.cells.get(selectedRow.key) === "missing-here" &&
    !(inventory?.rows.some((row) => row.key === selectedRow.key) ?? false);
  const scan = useInstalledScan(items);
  const updates = useSkillUpdates(items, projectDir);
  const updateRows = useMemo(() => new Set(updates.available.map((copy) => copy.row)), [updates.available]);
  const findings = useMemo(() => findingsByRow(scan.byRow), [scan.byRow]);
  const scanComplete = scan.done === scan.total;
  const scanStatus = scanStatusText(scan.byRow, scan.done, scan.total);
  const { filter, setFilter, variants, shownRows } = useMachineFilter(
    inventory,
    selectedRow && !selectedBaselineOnly ? selectedRow.key : null,
    clearSelection,
    findings,
  );
  // The grid's filter is not in force while Drift shows: no cell reads as
  // pressed, no status line claims a filter, and choosing Gaps or Differs
  // returns to the grid with that filter (useMachineFilter) in one URL update.
  const shownFilter = view === "grid" ? filter : "all";
  const { stripRef, changeFilter } = useFilterFocusHandoff(shownFilter, setFilter);

  // ⌘K (spec AC-21): the page's own controls, in step with their disabled
  // states. The filter commands are listed once the inventory loads; Gaps and
  // Differs stay listed but disabled while their count is 0 (the strip shows
  // no button then), and all three set rather than toggle the filter.
  const filterCounts = useMemo(
    () =>
      inventory
        ? {
            gaps: filterRows(inventory.rows, variants, "gaps").length,
            differs: filterRows(inventory.rows, variants, "differs").length,
            findings: filterRows(inventory.rows, variants, "findings", findings).length,
          }
        : null,
    [inventory, variants, findings],
  );
  useRegisterCommands(
    [
      {
        id: "machine.rescan",
        title: "Rescan this machine",
        group: "Machine",
        keywords: ["refresh", "scan"],
        disabled: loading,
        run: () => load(projectDir),
      },
      {
        id: "machine.check-updates",
        title: "Check skills for updates",
        group: "Machine",
        keywords: ["version", "upgrade", "marketplace"],
        disabled: !updates.copies || updates.checking,
        run: updates.check,
      },
      {
        id: "machine.view.grid",
        title: "Show resources",
        group: "Machine",
        keywords: ["grid", "view"],
        disabled: view === "grid",
        run: () => setView("grid"),
      },
      {
        // The palette's app-wide "Open Drift" navigates to /machine?view=drift;
        // on Machine this switches the tab instead, keeping the other params.
        id: "open-drift",
        title: "Show drift vs harness.yaml",
        group: "Machine",
        keywords: ["drift", "view"],
        disabled: view === "drift",
        run: () => setView("drift"),
      },
      ...(filterCounts
        ? [
            {
              id: "machine.filter.gaps",
              title: "Filter: gaps",
              group: "Machine",
              disabled: filterCounts.gaps === 0 || shownFilter === "gaps",
              run: () => changeFilter("gaps"),
            },
            {
              id: "machine.filter.differs",
              title: "Filter: differs",
              group: "Machine",
              disabled: filterCounts.differs === 0 || shownFilter === "differs",
              run: () => changeFilter("differs"),
            },
            {
              id: "machine.filter.findings",
              title: "Filter: security findings",
              group: "Machine",
              keywords: ["security", "scan"],
              disabled: filterCounts.findings === 0 || shownFilter === "findings",
              run: () => changeFilter("findings"),
            },
            {
              id: "machine.filter.all",
              title: "Filter: show all",
              group: "Machine",
              disabled: shownFilter === "all",
              run: () => changeFilter("all"),
            },
          ]
        : []),
    ],
    [loading, view, filterCounts, shownFilter, updates.copies, updates.checking],
  );

  // Baseline-only rows are not gaps or differs, so a filter hides them.
  const gridRows = useMemo(
    () =>
      baselineView && shownFilter === "all"
        ? withSyntheticRows(shownRows, baselineView.syntheticRows)
        : shownRows,
    [baselineView, shownFilter, shownRows],
  );

  // Rows ticked for a copy to several tools. Null outside select mode, which
  // belongs to the grid, as the drawer does.
  const [ticked, setTicked] = useState<ReadonlySet<string> | null>(null);
  const selecting = view === "grid" && ticked !== null;
  useEffect(() => {
    if (view !== "grid") setTicked(null);
  }, [view]);
  const startSelecting = useCallback(() => {
    clearSelection();
    setTicked(new Set());
  }, [clearSelection]);
  const stopSelecting = useCallback(() => setTicked(null), []);
  const installedSurfaces = useMemo(
    () => (inventory?.surfaces ?? []).filter((surface) => surface.detected).map((surface) => surface.id),
    [inventory],
  );
  const selectable = useMemo(
    () =>
      new Set(
        (inventory?.rows ?? [])
          .filter((row) => bulkSources(row).some((id) => installedSurfaces.includes(id)))
          .map((row) => row.key),
      ),
    [inventory, installedSurfaces],
  );
  // From the inventory, so a row a rescan drops leaves the selection. A filter does not drop one.
  const tickedRows = useMemo(
    () => (inventory?.rows ?? []).filter((row) => ticked?.has(row.key) && selectable.has(row.key)),
    [inventory, ticked, selectable],
  );
  useRegisterCommands(
    [
      {
        id: "machine.select-rows",
        title: "Copy several resources",
        group: "Machine",
        keywords: ["select", "bulk", "sync", "multiple"],
        disabled: view !== "grid" || selecting || selectable.size === 0,
        run: startSelecting,
      },
    ],
    [view, selecting, selectable, startSelecting],
  );

  const rowDiffs = useMemo(
    () =>
      inventory && selectedRow
        ? inventory.diffs.filter((diff) => diff.row === selectedRow.key)
        : [],
    [inventory, selectedRow],
  );

  const detectedCount = inventory?.surfaces.filter((surface) => surface.detected).length ?? 0;

  return (
    // AC-19: while the drawer is open the page reserves its width (app.css),
    // so no grid column sits under it; the grid scrolls instead.
    <div className="hk-page" data-drawer-open={drawerRow || selecting ? "" : undefined}>
      <div className="hk-page-head">
        <div>
          <h1 className="hk-page-title">Machine</h1>
          <p className="hk-page-subtitle">
            What each AI coding tool on this machine has, side by side.
          </p>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <Button
            variant="ghost"
            onClick={updates.check}
            disabled={!updates.copies || updates.checking}
            title="Sends each skill's source, such as owner/repo, to the Harness Kit marketplace"
          >
            {updates.checking ? "Checking…" : "Check for updates"}
          </Button>
          {/* A rescan is routine, not the page's main action, so it stays quiet. */}
          <Button
            variant="ghost"
            onClick={() => load(projectDir)}
            disabled={loading}
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            <RotateCw size={13} strokeWidth={1.8} aria-hidden="true" />
            {loading ? "Scanning…" : "Rescan"}
          </Button>
        </div>
      </div>

      {error && (
        <ErrorNotice
          title="Couldn't scan this machine"
          details={error}
          action={{ label: "Retry", onClick: () => load(projectDir) }}
        />
      )}

      {projectDegraded && (
        <div
          data-testid="project-degraded-notice"
          style={{
            marginBottom: 12,
            padding: "6px 10px",
            borderRadius: 6,
            background: "var(--warning-light)",
            color: "var(--warning-text)",
            fontSize: 11.5,
          }}
        >
          Project directory could not be scanned — showing machine-only results.
        </div>
      )}

      {teamBaseline.status === "unavailable" && (
        <div
          data-testid="team-baseline-notice"
          style={{
            marginBottom: 12,
            padding: "6px 10px",
            borderRadius: 6,
            background: "var(--warning-light)",
            color: "var(--warning-text)",
            fontSize: 11.5,
          }}
        >
          Team baseline not shown: this project&apos;s harness.yaml could not be read ({teamBaseline.message}).
        </div>
      )}

      <FirstHarnessStep
        toolCount={
          inventory
            ? // The columns the grid shows by default: installed tools.
            detectedCount
            : null
        }
        hasGaps={(filterCounts?.gaps ?? 0) > 0}
        onShowGaps={() => changeFilter("gaps")}
      />

      {inventory && (
        <MachineSummary
          inventory={inventory}
          variants={variants}
          filter={shownFilter}
          onFilterChange={changeFilter}
          stripRef={stripRef}
          drift={drift}
          scan={{ findings, complete: scanComplete }}
        />
      )}

      {/* The tabs render here whether or not the strip has: before the first
          scan lands, after it fails (Drift does not need the inventory), and
          after. One tree position, so focus on them survives the strip
          arriving. */}
      <div ref={regionRef} data-testid="machine-view-region">
        <MachineViewToggle view={view} onChange={setView} />
        <section
          role="tabpanel"
          id={MACHINE_VIEW_PANEL_ID}
          aria-labelledby={machineViewTabId(view)}
        >
          {view === "drift" ? (
            /*
              AC-37 / AC-18: Drift is a view of Machine, rendered as the existing
              page rather than reimplemented. The M2 attempt to "absorb" Drift
              routed /drift at this view and DELETED the acknowledge/fix workflow,
              which is why it was reverted. Drift compares harness.yaml against
              compiled output; the grid compares surfaces against each other. Two
              different questions, one screen.

              Mounted only in this view, and that is behavioural rather than
              cosmetic: Drift scans every scope's harness.yaml and compiled output
              on mount. The grid reads only the stores for the title bar's project
              (none by default), so nothing about drift runs until someone picks
              this view.
            */
            <div style={{ marginTop: 20 }} data-testid="machine-drift-view">
              <DriftPage embedded onSummary={onDriftSummary} />
            </div>
          ) : (
            <>
              {inventory && (
                <MachineFilterStatus
                  filter={shownFilter}
                  shownCount={shownRows.length}
                  totalCount={inventory.rows.length}
                  onFilterChange={changeFilter}
                />
              )}
              {inventory && scanStatus && (
                <p className="hk-machine-filter-status" data-testid="machine-scan-status" style={{ margin: 0 }}>
                  {scanStatus}
                </p>
              )}
              {inventory && (
                <UpdatesStatus
                  updates={updates}
                  onOpen={(key) => {
                    setTicked(null);
                    setSelectedRow(inventory.rows.find((row) => row.key === key) ?? null);
                  }}
                />
              )}
              {loading && !inventory && (
                <div style={{ padding: "40px 0", textAlign: "center", color: "var(--fg-subtle)", fontSize: 12.5 }}>
                  Scanning this machine…
                </div>
              )}

              {inventory && (
                <>
                  {inventory.rows.length === 0 && gridRows.length === 0 ? (
                    <div style={{ marginTop: 20 }}>
                      <EmptyState
                        icon={<ScanSearch size={28} strokeWidth={1.5} />}
                        title={detectedCount === 0 ? "No AI coding tools found" : "Nothing set up yet"}
                        description={
                          detectedCount === 0
                            ? "Harness Kit looks for Claude Code, Codex, Copilot, Grok Build and others. Install one, open it once, then rescan. To see a project's own config, choose it in the title bar."
                            : "Your tools are installed but have no instructions, MCP servers or skills yet. Add some from the Marketplace, or choose a project in the title bar to see its config."
                        }
                      />
                    </div>
                  ) : (
                    <div style={{ marginTop: 20 }}>
                      <MachineGrid
                        inventory={{ ...inventory, rows: gridRows }}
                        baselineCells={baselineView?.cells}
                        variants={variants}
                        findings={findings}
                        updates={updateRows}
                        selection={
                          selecting
                            ? {
                                selected: ticked,
                                selectable,
                                onToggle: (row) =>
                                  setTicked((current) => {
                                    const next = new Set(current);
                                    if (!next.delete(row.key)) next.add(row.key);
                                    return next;
                                  }),
                              }
                            : undefined
                        }
                        actions={
                          selecting ? (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() =>
                                  setTicked(
                                    (current) =>
                                      new Set([
                                        ...(current ?? []),
                                        ...gridRows.filter((row) => selectable.has(row.key)).map((row) => row.key),
                                      ]),
                                  )
                                }
                              >
                                Select all shown
                              </Button>
                              <Button variant="ghost" size="sm" disabled={tickedRows.length === 0} onClick={startSelecting}>
                                Clear
                              </Button>
                            </>
                          ) : selectable.size > 0 ? (
                            <Button variant="ghost" size="sm" onClick={startSelecting}>
                              Copy several…
                            </Button>
                          ) : undefined
                        }
                        selectedRowKey={selectedRow?.key ?? null}
                        onRowClick={(row, surface) => {
                          setSelectedRow(row);
                          setClickedSurface(surface ?? null);
                        }}
                      />
                    </div>
                  )}

                  {/* Skipped diagnostics — collapsible per-surface list */}
                  {totalSkipped > 0 && (
                    <div style={{ marginTop: 24 }}>
                      <button
                        type="button"
                        className="hk-reset-btn"
                        data-testid="skipped-toggle"
                        onClick={() => setShowSkipped((visible) => !visible)}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          padding: "5px 10px",
                          borderRadius: 6,
                          background: "var(--bg-elevated)",
                          color: "var(--fg-muted)",
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        <ChevronRight
                          size={10}
                          strokeWidth={1.7}
                          aria-hidden="true"
                          style={{ transform: showSkipped ? "rotate(90deg)" : "none", transition: "transform 0.15s ease" }}
                        />
                        Skipped diagnostics
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            minWidth: 16,
                            height: 16,
                            padding: "0 4px",
                            borderRadius: 8,
                            background: "var(--bg-base)",
                            color: "var(--warning, var(--fg-muted))",
                            fontSize: 9.5,
                            fontWeight: 650,
                          }}
                        >
                          {totalSkipped}
                        </span>
                      </button>

                      {showSkipped && (
                        <div
                          data-testid="skipped-list"
                          style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 8 }}
                        >
                          {skippedSurfaces.map((surface) => (
                            <div
                              key={surface.id}
                              style={{ padding: "8px 12px", borderRadius: 8, background: "var(--bg-elevated)" }}
                            >
                              <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--fg-base)" }}>
                                {surfaceLabel(surface.id)}
                              </div>
                              {surface.skipped.map((entry, entryIndex) => (
                                <div
                                  key={entryIndex}
                                  style={{ marginTop: 3, fontSize: 10.5, color: "var(--fg-muted)" }}
                                >
                                  <span className="hk-table-mono" style={{ overflowWrap: "anywhere" }}>
                                    {entry.file}
                                  </span>
                                  {" — "}
                                  {entry.reason}
                                </div>
                              ))}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </section>
      </div>

      {selecting && (
        <BulkCopyPanel
          rows={tickedRows}
          targets={installedSurfaces}
          findings={findings}
          onClose={stopSelecting}
          onApplied={() => {
            stopSelecting();
            void load(projectDir);
          }}
        />
      )}

      {drawerRow && !selecting && (
        <RowDrawer
          row={drawerRow}
          diffs={rowDiffs}
          gaps={inventory?.gaps ?? []}
          surfaceOrder={inventory?.surfaces.map((surface) => surface.id) ?? []}
          detected={inventory?.surfaces.filter((surface) => surface.detected).map((surface) => surface.id)}
          initialTarget={clickedSurface ?? undefined}
          baselineMissing={selectedBaselineOnly && projectDir ? { projectDir } : undefined}
          updates={updates}
          scans={scan.byRow.get(drawerRow.key)}
          scanPending={!scanComplete && (items?.some((item) => item.row === drawerRow.key) ?? false)}
          onClose={() => setSelectedRow(null)}
          onApplied={() => load(projectDir, true)}
        />
      )}
    </div>
  );
}
