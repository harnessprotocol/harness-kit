import { describe, it, expect } from "vitest";
import { observeSurface } from "../src/observe/observe-surface.js";
import type { ObserveOptions } from "../src/observe/observe-surface.js";
import { getSurface } from "../src/surfaces/registry.js";
import { staleSurfaces } from "../src/surfaces/resolve.js";
import { SURFACES } from "../src/surfaces/registry.js";
import { MockFsProvider } from "./helpers/mock-fs.js";

const HOME = "/home/user";
const OPTS: ObserveOptions = { projectRoot: null, homeRoot: HOME, platform: "darwin" };

describe("detection from apps, directories and binaries (AC-5, AC-15)", () => {
  it("detects grok-build from Cursor.app", async () => {
    const fs = new MockFsProvider({ "/Applications/Cursor.app/Contents/Info.plist": "x" }, "/project", HOME);
    expect((await observeSurface(fs, getSurface("grok-build"), OPTS)).detected).toBe(true);
  });

  it("detects grok-build from ~/Applications/Grok Build.app", async () => {
    const fs = new MockFsProvider({ [`${HOME}/Applications/Grok Build.app/Contents/Info.plist`]: "x" }, "/project", HOME);
    expect((await observeSurface(fs, getSurface("grok-build"), OPTS)).detected).toBe(true);
  });

  it("does not look for .app bundles off macOS", async () => {
    const fs = new MockFsProvider({ "/Applications/Cursor.app/Contents/Info.plist": "x" }, "/project", HOME);
    const obs = await observeSurface(fs, getSurface("grok-build"), { ...OPTS, platform: "linux" });
    expect(obs.detected).toBe(false);
  });

  it("detects devin from Windsurf.app", async () => {
    const fs = new MockFsProvider({ "/Applications/Windsurf.app/Contents/Info.plist": "x" }, "/project", HOME);
    expect((await observeSurface(fs, getSurface("devin"), OPTS)).detected).toBe(true);
  });

  it("detects devin from ~/.codeium/windsurf", async () => {
    const fs = new MockFsProvider({ [`${HOME}/.codeium/windsurf/mcp_config.json`]: "{}" }, "/project", HOME);
    expect((await observeSurface(fs, getSurface("devin"), OPTS)).detected).toBe(true);
  });

  it("any listed binary counts (grok absent, agent present detects grok-cli)", async () => {
    const fs = new MockFsProvider({}, "/project", HOME);
    const which = async (c: string) => (c === "agent" ? "/usr/local/bin/agent" : null);
    expect((await observeSurface(fs, getSurface("grok-cli"), { ...OPTS, which })).detected).toBe(true);
  });

  it("does not require cursor-agent for grok-cli", async () => {
    const fs = new MockFsProvider({}, "/project", HOME);
    const asked: string[] = [];
    const which = async (c: string) => {
      asked.push(c);
      return c === "grok" ? "/usr/local/bin/grok" : null;
    };
    expect((await observeSurface(fs, getSurface("grok-cli"), { ...OPTS, which })).detected).toBe(true);
    expect(asked).not.toContain("cursor-agent");
  });

  it("is undetected when no binary is found and no which is injected", async () => {
    const fs = new MockFsProvider({}, "/project", HOME);
    expect((await observeSurface(fs, getSurface("grok-cli"), OPTS)).detected).toBe(false);
    expect((await observeSurface(fs, getSurface("grok-cli"), { ...OPTS, which: async () => null })).detected).toBe(false);
  });
});

describe("staleSurfaces (AC-24)", () => {
  it("reports a surface verified 121 days ago and not one verified 120 days ago", () => {
    const verified = SURFACES[0].verifiedAt;
    const base = new Date(`${verified}T00:00:00Z`).getTime();
    const day = 86_400_000;
    const at121 = staleSurfaces(new Date(base + 121 * day));
    expect(at121.find((s) => s.id === SURFACES[0].id)).toEqual({
      id: SURFACES[0].id,
      verifiedAt: verified,
      ageDays: 121,
    });
    const at120 = staleSurfaces(new Date(base + 120 * day));
    expect(at120.find((s) => s.id === SURFACES[0].id)).toBeUndefined();
  });

  it("honours a custom maxAgeDays", () => {
    const verified = SURFACES[0].verifiedAt;
    const now = new Date(new Date(`${verified}T00:00:00Z`).getTime() + 11 * 86_400_000);
    const id = SURFACES[0].id;
    expect(staleSurfaces(now, 10).some((s) => s.id === id)).toBe(true);
    expect(staleSurfaces(now, 30).some((s) => s.id === id)).toBe(false);
  });
});
