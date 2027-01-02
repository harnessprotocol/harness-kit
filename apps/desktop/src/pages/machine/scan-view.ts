import { findingName } from "@harness-kit/core";
import type { SurfaceId } from "@harness-kit/core";
import type { SecurityFinding, SecurityReport } from "@harness-kit/shared";
import type { ItemScan } from "./installed-scan";

/** What the grid shows for one row: each finding's name once, critical first. */
export interface RowFinding {
  name: string;
  severity: "critical" | "warning";
}

/** Critical and warning findings of a row, by name. Information is for the drawer only. */
export function rowFindings(scans: readonly ItemScan[]): RowFinding[] {
  const worst = new Map<string, RowFinding["severity"]>();
  for (const scan of scans) {
    if (!("report" in scan)) continue;
    for (const finding of scan.report.findings) {
      if (finding.severity === "info") continue;
      const name = findingName(finding);
      if (finding.severity === "critical" || !worst.has(name)) worst.set(name, finding.severity);
    }
  }
  const named = [...worst].map(([name, severity]) => ({ name, severity }));
  return [...named.filter((f) => f.severity === "critical"), ...named.filter((f) => f.severity === "warning")];
}

/** Rows with at least one critical or warning finding. */
export function findingsByRow(byRow: ReadonlyMap<string, ItemScan[]>): Map<string, RowFinding[]> {
  const out = new Map<string, RowFinding[]>();
  for (const [row, scans] of byRow) {
    const findings = rowFindings(scans);
    if (findings.length > 0) out.set(row, findings);
  }
  return out;
}

export interface ScanGroup {
  surfaces: SurfaceId[];
  /** An MCP server: only its config entry was scanned. */
  isServer: boolean;
  /** The folder, or the config file of a server or an unread plugin. */
  path: string;
  outcome: { report: SecurityReport } | { notScanned: string };
}

/** A row's results for the drawer: tools that share one folder are one entry. */
export function scanGroups(scans: readonly ItemScan[]): ScanGroup[] {
  const groups = new Map<string, ScanGroup>();
  scans.forEach((scan, index) => {
    const { item } = scan;
    const path = item.source.type === "folder" ? item.source.dir : item.file;
    const key = item.source.type === "folder" ? path : `${path}#${index}`;
    const group = groups.get(key);
    if (group) {
      if (!group.surfaces.includes(item.surface)) group.surfaces.push(item.surface);
      return;
    }
    groups.set(key, {
      surfaces: [item.surface],
      isServer: item.kind === "mcp-server",
      path,
      outcome: "report" in scan ? { report: scan.report } : { notScanned: scan.notScanned },
    });
  });
  return [...groups.values()];
}

const RANK: Record<SecurityFinding["severity"], number> = { critical: 0, warning: 1, info: 2 };

export function bySeverity(findings: readonly SecurityFinding[]): SecurityFinding[] {
  return [...findings].sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}

/** The line over the grid. Says what a scan is, so no row without findings reads as vouched for. */
export function scanStatusText(byRow: ReadonlyMap<string, ItemScan[]>, done: number, total: number): string | null {
  if (total === 0) return null;
  if (done < total) return `Scanning installed items for risky patterns, ${done} of ${total}`;
  const notScanned = [...byRow.values()].flat().filter((scan) => "notScanned" in scan).length;
  const scanned = `Scanned ${total - notScanned} of ${total} installed items for known risky patterns.`;
  return `${scanned} An item with no findings is not proven safe.`;
}
