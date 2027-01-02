import { Tooltip } from "@harness-kit/ui";
import { findingName, scanLabel } from "@harness-kit/core";
import type { SecurityFinding } from "@harness-kit/shared";
import { surfaceLabel } from "../../lib/surface-labels";
import type { ItemScan } from "./installed-scan";
import { bySeverity, scanGroups, type RowFinding } from "./scan-view";

/** Under a row's name in the grid: the worst finding by name, and how many other kinds. */
export function RowFindingLine({ findings }: { findings: RowFinding[] }) {
  const [first] = findings;
  if (!first) return null;
  return (
    <Tooltip content={findings.map((f) => `${f.severity === "critical" ? "Critical" : "Warning"}: ${f.name}`).join("\n")}>
      <span className="hk-row-finding" data-severity={first.severity} data-testid="row-finding">
        <span className="hk-row-finding-name">{first.name}</span>
        {findings.length > 1 && <span>+{findings.length - 1}</span>}
      </span>
    </Tooltip>
  );
}

/** Findings listed before the rest go behind "more". */
const SHOWN = 8;

function Finding({ finding }: { finding: SecurityFinding }) {
  const where = finding.file_path && `${finding.file_path}${finding.line_number ? `:${finding.line_number}` : ""}`;
  return (
    <li className="hk-finding" data-severity={finding.severity}>
      <div className="hk-finding-name">
        {findingName(finding)}
        <span className="hk-finding-severity">{finding.severity === "info" ? "note" : finding.severity}</span>
      </div>
      <div>{finding.message}</div>
      {where && <div className="hk-finding-code">{where}</div>}
      {finding.code_snippet && <div className="hk-finding-code">{finding.code_snippet}</div>}
      {finding.recommendation && <div className="hk-finding-advice">{finding.recommendation}</div>}
    </li>
  );
}

function FindingList({ findings }: { findings: SecurityFinding[] }) {
  return (
    <ul className="hk-finding-list">
      {findings.map((finding) => (
        <Finding key={finding.id} finding={finding} />
      ))}
    </ul>
  );
}

/** Findings by severity; notes, and what follows the first eight, behind "more". */
export function Findings({ findings }: { findings: readonly SecurityFinding[] }) {
  const sorted = bySeverity(findings);
  const main = sorted.filter((f) => f.severity !== "info");
  const rest = [...main.slice(SHOWN), ...sorted.filter((f) => f.severity === "info")];
  return (
    <>
      {main.length > 0 && <FindingList findings={main.slice(0, SHOWN)} />}
      {rest.length > 0 && (
        <details>
          <summary className="hk-scan-more">
            {main.length > SHOWN ? `${rest.length} more` : `${rest.length} ${rest.length === 1 ? "note" : "notes"}`}
          </summary>
          <FindingList findings={rest} />
        </details>
      )}
    </>
  );
}

/** The drawer's "Security scan" section: every installed copy, its findings and what was read. */
export function ScanSection({ scans, pending }: { scans: readonly ItemScan[]; pending: boolean }) {
  const groups = scanGroups(scans);
  if (groups.length === 0 && !pending) return null;
  return (
    <section style={{ padding: "0 18px 14px" }} data-testid="machine-scan" aria-label="Security scan">
      <h3 className="hk-drawer-heading">Security scan</h3>
      {groups.length === 0 && <p className="hk-scan-note">Waiting to be scanned…</p>}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {groups.map((group, index) => (
          <div key={`${group.path}-${index}`} className="hk-scan-group">
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--fg-base)" }}>
              {group.surfaces.map((id) => surfaceLabel(id)).join(", ")}
            </div>
            <div className="hk-finding-code">{group.path}</div>
            <p className="hk-scan-note">
              {"report" in group.outcome
                ? group.isServer
                  ? "Its config entry was scanned. The server's own code was not read."
                  : scanLabel(group.outcome.report)
                : `Not scanned. ${group.outcome.notScanned}`}
            </p>
            {"report" in group.outcome && <Findings findings={group.outcome.report.findings} />}
          </div>
        ))}
      </div>
    </section>
  );
}
