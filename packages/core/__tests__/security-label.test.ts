import { describe, it, expect } from "vitest";
import { scanLabel } from "../src/security/label.js";

describe("scanLabel", () => {
  it("formats each status", () => {
    expect(
      scanLabel({ scan_status: "passed", critical_count: 0, warning_count: 0, scanned_files: 5, total_files: 5 }),
    ).toBe("No known patterns found · 5 of 5 files scanned");
    expect(
      scanLabel({ scan_status: "warnings", critical_count: 0, warning_count: 2, scanned_files: 3, total_files: 4 }),
    ).toBe("2 warnings · 3 of 4 files scanned");
    expect(
      scanLabel({ scan_status: "failed", critical_count: 1, warning_count: 2, scanned_files: 4, total_files: 4 }),
    ).toBe("1 critical finding · 4 of 4 files scanned");
    expect(
      scanLabel({ scan_status: "failed", critical_count: 3, warning_count: 0, scanned_files: 4, total_files: 4 }),
    ).toBe("3 critical findings · 4 of 4 files scanned");
    expect(
      scanLabel({ scan_status: "not_scanned", critical_count: 0, warning_count: 0, scanned_files: 0, total_files: 0 }),
    ).toBe("Not scanned");
  });

  it("uses singular for one warning", () => {
    expect(
      scanLabel({ scan_status: "warnings", critical_count: 0, warning_count: 1, scanned_files: 1, total_files: 1 }),
    ).toBe("1 warning · 1 of 1 files scanned");
  });

  it("never says passed or safe", () => {
    for (const status of ["passed", "warnings", "failed", "not_scanned"] as const) {
      const label = scanLabel({ scan_status: status, critical_count: 1, warning_count: 1, scanned_files: 1, total_files: 2 });
      expect(label).not.toMatch(/passed|safe/i);
    }
  });
});
