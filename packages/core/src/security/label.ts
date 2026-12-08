import type { SecurityReport } from "@harness-kit/shared";

type LabelInput = Pick<
  SecurityReport,
  "scan_status" | "critical_count" | "warning_count" | "scanned_files" | "total_files"
>;

/**
 * One-line scan result for users. Never says "passed" or "safe": a scan finds known
 * patterns, it does not prove a folder is harmless, so the label also states how many
 * files the rules could read.
 */
export function scanLabel(report: LabelInput): string {
  if (report.scan_status === "not_scanned") return "Not scanned";

  const coverage = `${report.scanned_files} of ${report.total_files} files scanned`;
  let result: string;
  if (report.critical_count > 0) {
    result = `${report.critical_count} critical finding${report.critical_count === 1 ? "" : "s"}`;
  } else if (report.warning_count > 0) {
    result = `${report.warning_count} warning${report.warning_count === 1 ? "" : "s"}`;
  } else {
    result = "No known patterns found";
  }
  return `${result} · ${coverage}`;
}
