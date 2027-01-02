import { Fragment, useState, type CSSProperties, type ReactNode } from "react";
import { Button, Tooltip } from "@harness-kit/ui";
import { Square, SquareCheck, Store } from "lucide-react";
import type { GridCell, GridRow, MachineInventory, SurfaceId } from "@harness-kit/core";
import { surfaceLabel } from "../../lib/surface-labels";
import { KIND_LABELS, familyGroups, shortDigest } from "./machine-view-model";
import {
  BASELINE_LEGEND_VARIANTS,
  CELL_VARIANTS,
  LEGEND_VARIANTS,
  rowCellVariants,
  type CellVariant,
} from "./cell-state";
import type { BaselineCellState } from "./team-baseline";
import { RowFindingLine } from "./ScanFindings";
import type { RowFinding } from "./scan-view";

/**
 * The cross-surface Machine grid: 11 surface columns grouped by product
 * family, resource rows grouped by kind, engine emission order preserved.
 * Pure presentational — all data comes from core's MachineInventory.
 */

/** Tooltip for a cell: provenance for present copies, an explanation otherwise. */
function cellTitle(cell: GridCell, kind: GridRow["kind"], variant: CellVariant): string {
  switch (variant) {
    case "present-user":
    case "present-project":
    case "differs":
    case "off":
      return cell.entries
        .map((entry) => `${shortDigest(entry.digest)} · ${entry.provenance.file} (${entry.scope}${entry.off ? ", off" : ""})`)
        .join("\n");
    case "none":
      return `No concept of ${KIND_LABELS[kind] ?? kind}`;
    case "unmanaged":
      // Distinct from both "—" (no such concept) and blank (could hold this,
      // does not): the harness HAS the concept, but keeps no store HarnessKit
      // reads or writes here, so nothing can be copied in either direction.
      return `${KIND_LABELS[kind] ?? kind} are not managed locally on this surface — Harness Kit reads no store for them here, so this is not a gap.`;
    case "unknown":
      return "Needs confirmation — this surface is installed but its config store may be hidden (e.g. editor profiles), so presence can't be determined.";
    default:
      return CELL_VARIANTS[variant].label;
  }
}

function CellChip({
  cell,
  kind,
  variant,
}: {
  cell: GridCell;
  kind: GridRow["kind"];
  variant: CellVariant;
}) {
  const chip = CELL_VARIANTS[variant].chip;
  // absent — deliberately empty: the surface could hold this and does not.
  if (chip === null) return null;
  return (
    <Tooltip content={cellTitle(cell, kind, variant)}>
      <span
        className="hk-cell"
        data-variant={variant}
        aria-label={variant === "unmanaged" ? "unmanaged locally" : undefined}
      >
        {chip}
      </span>
    </Tooltip>
  );
}

const RESOURCE_COL_WIDTH = 180;
// Wide enough for a cell chip (46px + padding) and a short label; longer
// labels truncate. Below RESOURCE + this × columns the grid scrolls.
const SURFACE_COL_MIN_WIDTH = 84;
// The Team baseline column holds "missing here", the longest chip.
const BASELINE_COL_WIDTH = 104;

const BASELINE_VARIANT: Record<BaselineCellState, CellVariant> = {
  required: "required",
  "missing-here": "baseline-missing",
};

// Surface-header badges. Shared with the legend, which shows a sample of each.
const HEADER_BADGE_STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minWidth: 14,
  height: 14,
  padding: "0 3px",
  borderRadius: 7,
  background: "var(--bg-elevated)",
  fontSize: 9,
  fontWeight: 650,
};
const SKIPPED_BADGE_STYLE: CSSProperties = {
  ...HEADER_BADGE_STYLE,
  color: "var(--warning, var(--fg-muted))",
};
const MARKETPLACE_BADGE_STYLE: CSSProperties = {
  ...HEADER_BADGE_STYLE,
  gap: 2,
  color: "var(--fg-muted)",
};

/** Key to the chips and the header badges, under the grid (AC-13). */
function GridLegend({ withBaseline }: { withBaseline: boolean }) {
  const variants = withBaseline ? [...LEGEND_VARIANTS, ...BASELINE_LEGEND_VARIANTS] : LEGEND_VARIANTS;
  return (
    <div className="hk-grid-legend" data-testid="machine-grid-legend">
      {variants.map((variant) => (
        <span key={variant} className="hk-grid-legend-item">
          <span className="hk-cell" data-variant={variant} aria-hidden="true">
            {CELL_VARIANTS[variant].chip}
          </span>
          {CELL_VARIANTS[variant].label}
        </span>
      ))}
      <span className="hk-grid-legend-item">
        <span style={SKIPPED_BADGE_STYLE} aria-hidden="true">
          n
        </span>
        entries skipped, see diagnostics
      </span>
      <span className="hk-grid-legend-item">
        <span style={MARKETPLACE_BADGE_STYLE} aria-hidden="true">
          <Store size={11} strokeWidth={1.7} />n
        </span>
        plugin marketplaces registered
      </span>
    </div>
  );
}

export interface MachineGridProps {
  inventory: MachineInventory;
  selectedRowKey: string | null;
  /**
   * `surface` is the clicked cell's column (AC-57); undefined for a click on
   * the row's name or its keyboard activation.
   */
  onRowClick: (row: GridRow, surface?: SurfaceId) => void;
  /** Precomputed variants by row key (see `inventoryVariants`). Computed per row when omitted. */
  variants?: Map<string, Record<SurfaceId, CellVariant>>;
  /**
   * The Team baseline column (AC-26): shown when given. A row key maps to
   * "required" or "missing here"; a row not in the map shows an empty cell.
   */
  baselineCells?: Map<string, BaselineCellState>;
  /** Named security findings by row key, shown under the row's name. */
  findings?: ReadonlyMap<string, RowFinding[]>;
  /** Rows with a newer version of an installed skill. */
  updates?: ReadonlySet<string>;
  /**
   * Set while rows are being selected for a copy: a click ticks the row instead
   * of opening it. A row not in `selectable` cannot be ticked.
   */
  selection?: {
    selected: ReadonlySet<string>;
    selectable: ReadonlySet<string>;
    onToggle: (row: GridRow) => void;
  };
  /** Buttons for the line above the grid. */
  actions?: ReactNode;
}

export function MachineGrid({
  inventory,
  selectedRowKey,
  onRowClick,
  variants: variantsByRow,
  baselineCells,
  findings,
  updates,
  selection,
  actions,
}: MachineGridProps) {
  const withBaseline = baselineCells !== undefined;
  const baselineWidth = withBaseline ? BASELINE_COL_WIDTH : 0;
  const leadColumns = withBaseline ? 2 : 1;
  // AC-59: surfaces that are not installed are hidden until asked for. With
  // none installed, hiding them would leave an empty grid, so all show.
  const [showAll, setShowAll] = useState(false);
  const installedCount = inventory.surfaces.filter((surface) => surface.detected).length;
  const hasHidden = installedCount > 0 && installedCount < inventory.surfaces.length;
  const shownSurfaces =
    showAll || !hasHidden ? inventory.surfaces : inventory.surfaces.filter((surface) => surface.detected);
  const groups = familyGroups(shownSurfaces);
  const surfaceOrder: SurfaceId[] = shownSurfaces.map((surface) => surface.id);
  const detectedById = new Map(inventory.surfaces.map((surface) => [surface.id, surface.detected]));
  const skippedById = new Map(
    inventory.surfaces.map((surface) => [surface.id, surface.skipped.length]),
  );
  // Registered plugin marketplaces per surface (AC-4). The badge is present
  // iff HarnessKit can READ this surface's marketplaces — so a badge reading
  // "0" means "we looked and there are none", while no badge at all means
  // "we cannot say". Collapsing those two into an absent badge would repeat
  // the absent/unknown mistake AC-2 exists to prevent.
  const marketplacesById = new Map(
    inventory.surfaces.map((surface) => [
      surface.id,
      surface.marketplacesReadable
        ? [...new Set(surface.marketplaces.map((m) => m.id))]
        : null,
    ]),
  );

  const headCellStyle: React.CSSProperties = {
    padding: "6px 8px",
    fontSize: 10.5,
    fontWeight: 600,
    color: "var(--fg-muted)",
    textAlign: "center",
    whiteSpace: "nowrap",
  };

  return (
    <div>
      {(hasHidden || actions) && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 8,
            marginBottom: 8,
            fontSize: 11.5,
            color: "var(--fg-muted)",
          }}
        >
          {actions && <div style={{ display: "flex", gap: 6, marginRight: "auto" }}>{actions}</div>}
          {hasHidden && !showAll && (
            <span>
              {installedCount} of {inventory.surfaces.length} surfaces installed
            </span>
          )}
          {hasHidden && (
            <Button variant="ghost" size="sm" onClick={() => setShowAll((value) => !value)}>
              {showAll ? "Hide not installed" : `Show all ${inventory.surfaces.length}`}
            </Button>
          )}
        </div>
      )}
      <div style={{ overflowX: "auto" }}>
        <table
          data-testid="machine-grid"
          // Fixed layout: every surface column gets the same width, and a label
          // that does not fit is cut with an ellipsis (full name in the
          // tooltip) instead of being clipped mid-glyph at narrow widths.
          style={{
            borderCollapse: "collapse",
            tableLayout: "fixed",
            width: "100%",
            minWidth: RESOURCE_COL_WIDTH + baselineWidth + SURFACE_COL_MIN_WIDTH * surfaceOrder.length,
          }}
        >
          <colgroup>
            <col style={{ width: RESOURCE_COL_WIDTH }} />
            {withBaseline && <col style={{ width: BASELINE_COL_WIDTH }} />}
            {surfaceOrder.map((id) => (
              <col key={id} />
            ))}
          </colgroup>
          <thead>
            {/* Product-family group header row */}
            <tr>
              <th aria-hidden="true" style={{ padding: 0 }} />
              {withBaseline && <th aria-hidden="true" style={{ padding: 0 }} />}
              {groups.map((group) => (
                <th
                  key={group.family}
                  colSpan={group.surfaces.length}
                  scope="colgroup"
                  data-testid={`family-group-${group.family}`}
                  style={{
                    padding: "4px 8px",
                    fontSize: 9.5,
                    fontWeight: 650,
                    letterSpacing: "0.06em",
                    textTransform: "uppercase",
                    color: "var(--fg-subtle)",
                    textAlign: "center",
                  }}
                >
                  {group.family}
                </th>
              ))}
            </tr>
            {/* Surface column header row */}
            <tr>
              <th
                scope="col"
                style={{ ...headCellStyle, textAlign: "left", minWidth: 180 }}
              >
                Resource
              </th>
              {withBaseline && (
                <Tooltip content="Declared by this project's committed harness.yaml">
                  <th
                    scope="col"
                    data-testid="baseline-col"
                    className="hk-baseline-col"
                    style={{ ...headCellStyle, color: "var(--accent-text)" }}
                  >
                    Team baseline
                  </th>
                </Tooltip>
              )}
              {surfaceOrder.map((id) => {
                const detected = detectedById.get(id) ?? false;
                const skipped = skippedById.get(id) ?? 0;
                const marketplaces = marketplacesById.get(id) ?? null;
                return (
                  <Tooltip content={surfaceLabel(id)} key={id}>
                    <th
                      scope="col"
                      data-testid={`surface-col-${id}`}
                      data-detected={detected ? "true" : "false"}
                      style={{
                        ...headCellStyle,
                        overflow: "hidden",
                        ...(detected ? {} : { opacity: 0.45 }),
                      }}
                    >
                      {/* The label owns its line, so a narrow column never cuts it to
                          make room for the badges; they sit on their own line below. */}
                      <div
                        data-testid={`surface-label-${id}`}
                        style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                      >
                        {surfaceLabel(id)}
                      </div>
                      <div
                        style={{
                          display: skipped > 0 || marketplaces !== null ? "flex" : "none",
                          alignItems: "center",
                          justifyContent: "center",
                          flexWrap: "wrap",
                          gap: 4,
                          marginTop: 2,
                        }}
                      >
                        {skipped > 0 && (
                          <Tooltip content={`${skipped} skipped ${skipped === 1 ? "entry" : "entries"} — see diagnostics below`}>
                            <span
                              style={SKIPPED_BADGE_STYLE}
                            >
                              {skipped}
                            </span>
                          </Tooltip>
                        )}
                        {marketplaces !== null && (
                          <Tooltip content={marketplaces.length === 0
                                ? "no plugin marketplaces registered"
                                : `${marketplaces.length} plugin ${marketplaces.length === 1 ? "marketplace" : "marketplaces"}: ${marketplaces.join(", ")}`}>
                            <span
                              data-testid={`surface-marketplaces-${id}`}
                              style={MARKETPLACE_BADGE_STYLE}
                            >
                              <Store size={11} strokeWidth={1.7} aria-hidden="true" />
                              {marketplaces.length}
                            </span>
                          </Tooltip>
                        )}
                      </div>
                      {!detected && (
                        <div
                          style={{
                            fontSize: 8.5,
                            fontWeight: 500,
                            color: "var(--fg-subtle)",
                            marginTop: 1,
                          }}
                        >
                          not installed
                        </div>
                      )}
                    </th>
                  </Tooltip>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {inventory.rows.map((row, index) => {
              const previous = index > 0 ? inventory.rows[index - 1] : null;
              const newKind = !previous || previous.kind !== row.kind;
              const selectable = selection?.selectable.has(row.key) ?? false;
              const ticked = selection?.selected.has(row.key) ?? false;
              const selected = selection ? ticked : row.key === selectedRowKey;
              const activate = (surface?: SurfaceId) => {
                if (selection) {
                  if (selectable) selection.onToggle(row);
                } else if (surface) onRowClick(row, surface);
                else onRowClick(row);
              };
              const variants =
                variantsByRow?.get(row.key) ??
                // Every surface, shown or not: a hidden copy still sets the baseline.
                rowCellVariants(
                  row,
                  inventory.gaps,
                  inventory.surfaces.map((surface) => surface.id),
                );
              const rowFindings = findings?.get(row.key);
              const baselineState = baselineCells?.get(row.key);
              const baselineVariant = baselineState ? BASELINE_VARIANT[baselineState] : undefined;
              return (
                <Fragment key={row.key}>
                  {newKind && (
                    <tr>
                      <td
                        colSpan={surfaceOrder.length + leadColumns}
                        style={{
                          padding: "12px 8px 4px",
                          fontSize: 10,
                          fontWeight: 650,
                          letterSpacing: "0.05em",
                          textTransform: "uppercase",
                          color: "var(--fg-subtle)",
                        }}
                      >
                        {KIND_LABELS[row.kind] ?? row.kind}
                      </td>
                    </tr>
                  )}
                  <tr
                    data-testid={`machine-row-${row.key}`}
                    role={selection ? "checkbox" : "button"}
                    aria-checked={selection ? ticked : undefined}
                    aria-disabled={selection && !selectable ? true : undefined}
                    tabIndex={0}
                    aria-label={`${selection ? `Select ${row.name}` : `${row.name} details`}${
                      rowFindings ? `, security findings: ${rowFindings.map((f) => f.name).join(", ")}` : ""
                    }${updates?.has(row.key) ? ", update available" : ""}`}
                    onClick={() => activate()}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        activate();
                      }
                    }}
                    style={{
                      cursor: selection && !selectable ? "default" : "pointer",
                      ...(selection && !selectable ? { opacity: 0.5 } : {}),
                      background: selected ? "var(--accent-light)" : "transparent",
                      borderRadius: 6,
                    }}
                  >
                    <td
                      style={{
                        padding: "6px 8px",
                        fontSize: 12.5,
                        color: "var(--fg-base)",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        maxWidth: 260,
                      }}
                    >
                      {selectable &&
                        (ticked ? (
                          <SquareCheck size={13} className="hk-row-check" aria-hidden="true" />
                        ) : (
                          <Square size={13} className="hk-row-check" aria-hidden="true" />
                        ))}
                      {/* A hook's name holds its whole command, which the column cuts off. */}
                      {row.kind === "hook" ? (
                        <Tooltip content={row.name}>
                          <span>{row.name}</span>
                        </Tooltip>
                      ) : (
                        row.name
                      )}
                      {rowFindings && <RowFindingLine findings={rowFindings} />}
                      {updates?.has(row.key) && <span className="hk-row-update">Update available</span>}
                    </td>
                    {withBaseline && (
                      <td
                        data-testid={`baseline-${row.key}`}
                        data-variant={baselineVariant}
                        className="hk-baseline-col"
                        style={{ padding: "6px 8px", textAlign: "center" }}
                      >
                        {baselineVariant && (
                          <Tooltip content={CELL_VARIANTS[baselineVariant].label}>
                            <span
                              className="hk-cell"
                              data-variant={baselineVariant}
                            >
                              {CELL_VARIANTS[baselineVariant].chip}
                            </span>
                          </Tooltip>
                        )}
                      </td>
                    )}
                    {surfaceOrder.map((id) => {
                      const detected = detectedById.get(id) ?? false;
                      return (
                        <td
                          key={id}
                          data-testid={`cell-${row.key}-${id}`}
                          data-status={row.cells[id]?.status}
                          data-variant={variants[id]}
                          onClick={(event) => {
                            event.stopPropagation();
                            activate(id);
                          }}
                          style={{
                            padding: "6px 8px",
                            textAlign: "center",
                            ...(detected ? {} : { opacity: 0.45 }),
                          }}
                        >
                          {row.cells[id] && (
                            <CellChip cell={row.cells[id]} kind={row.kind} variant={variants[id]} />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <GridLegend withBaseline={withBaseline} />
    </div>
  );
}
