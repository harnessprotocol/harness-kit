import { describe, it, expect } from "vitest";
import { doctorCommand } from "../src/commands/doctor.js";

describe("harness doctor", () => {
  it("reports a surface verified 121 days ago and does not fail", async () => {
    const lines: string[] = [];
    const base = Date.parse("2026-12-07T00:00:00Z");
    const now = new Date(base + 121 * 86_400_000);
    const result = await doctorCommand({}, { now, log: (l) => lines.push(l) });
    const claude = lines.find((l) => l.includes("claude-code"));
    expect(claude).toContain("2026-12-07");
    expect(claude).toContain("121");
    expect(result.stale.length).toBeGreaterThan(0);
  });

  it("prints no stale line for a freshly verified registry", async () => {
    const lines: string[] = [];
    const now = new Date("2026-12-08T00:00:00Z");
    const result = await doctorCommand({}, { now, log: (l) => lines.push(l) });
    expect(result.stale).toEqual([]);
    expect(lines.join("\n")).not.toMatch(/verified .* days ago/);
  });
});
