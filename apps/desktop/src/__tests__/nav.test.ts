import { describe, it, expect } from "vitest";
import { NAV, SETTINGS, shortcutPaths } from "../nav";

describe("nav declaration", () => {
  it("has the five destinations in order, Settings pinned separately", () => {
    expect(NAV.map((e) => e.label)).toEqual(["Machine", "Profile", "Claude Code", "Marketplace"]);
    expect(SETTINGS.path).toBe("/preferences");
  });
  it("numbers shortcuts 1..4 in sidebar order", () => {
    expect(shortcutPaths(NAV)).toEqual(["/machine", "/harness/file", "/harness/claude-md", "/marketplace"]);
  });
  it("Profile and Claude Code list their children in order", () => {
    const profile = NAV.find((e) => e.id === "profile");
    const claudeCode = NAV.find((e) => e.id === "claude-code");
    expect(profile?.children?.map((c) => c.path)).toEqual(["/harness/file", "/harness/file/compile"]);
    expect(claudeCode?.children?.map((c) => c.path)).toEqual([
      "/harness/claude-md", "/harness/mcp", "/harness/plugins", "/harness/hooks", "/harness/permissions", "/observatory",
    ]);
  });
});
