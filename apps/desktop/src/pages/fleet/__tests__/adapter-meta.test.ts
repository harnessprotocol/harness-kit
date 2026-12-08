import { describe, expect, it } from "vitest";
import { ADAPTER_META, harnessParam, versionForAdapter } from "../adapter-meta";

describe("adapter meta", () => {
  it("names the renamed adapter Grok Build", () => {
    expect(ADAPTER_META["grok-build"]).toMatchObject({ name: "Grok Build", monogram: "GB" });
    expect((ADAPTER_META as Record<string, unknown>).cursor).toBeUndefined();
  });

  it("reads a CLI version through the id detect_harnesses reports", () => {
    const harnesses = [{ id: "grok-cli", version: "1.2.3" }] as Parameters<typeof versionForAdapter>[1];
    // The CLI's version belongs on the Grok Build CLI row, never the desktop app's.
    expect(versionForAdapter("grok-cli", harnesses)).toBe("1.2.3");
    expect(versionForAdapter("grok-build", harnesses)).toBeUndefined();
  });

  it("resolves a legacy harness= param to the canonical adapter id", () => {
    expect(harnessParam(new URLSearchParams("harness=cursor"))).toBe("grok-build");
    expect(harnessParam(new URLSearchParams("harness=grok-build"))).toBe("grok-build");
    expect(harnessParam(new URLSearchParams("harness=claude-code"))).toBe("claude-code");
    expect(harnessParam(new URLSearchParams("harness=agents-md"))).toBe("agents-md");
    expect(harnessParam(new URLSearchParams(""))).toBeNull();
  });
});
