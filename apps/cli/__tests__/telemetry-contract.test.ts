import { describe, it, expect } from "vitest";
import { TELEMETRY_FIELDS } from "@harness-kit/core";
import { telemetryCommand } from "../src/commands/telemetry.js";

describe("telemetry status names every field", () => {
  it("prints each TELEMETRY_FIELDS name in the status output", () => {
    const lines: string[] = [];
    telemetryCommand("status", {
      env: {},
      statePath: "/nonexistent-dir-for-test/telemetry.json",
      releaseBuild: true,
      out: (s) => lines.push(s),
    });
    const text = lines.join("\n");
    for (const f of TELEMETRY_FIELDS) expect(text).toMatch(new RegExp(`\\b${f}\\b`));
  });
});
