import { describe, it, expect } from "vitest";
import { SURFACES } from "../src/surfaces/registry.js";
import { homeReadScope, isReadableHomePath, detectionTargets } from "../src/surfaces/read-scope.js";
import { observeAllSurfaces } from "../src/observe/observe-surface.js";
import { resolveWriteStore } from "../src/write/write-store.js";
import type { FsProvider } from "../src/fs-provider.js";
import { MockFsProvider } from "./helpers/mock-fs.js";

const HOME = "/home/user";
const PLATFORMS = ["darwin", "linux", "win32"] as const;

/** Every user-scope file the registry names exists, so observation walks into all of it. */
function populatedHome(platform: (typeof PLATFORMS)[number]): MockFsProvider {
  const files: Record<string, string> = {};
  for (const surface of SURFACES) {
    for (const store of surface.stores) {
      if (store.scope !== "user") continue;
      const path = `${HOME}/${store.pathByPlatform?.[platform] ?? store.path}`;
      if (store.formatId === "skills-dir") files[`${path}/demo/SKILL.md`] = "---\nname: demo\ndescription: d\n---\n";
      else if (store.formatId === "dir-copilot-plugins") files[`${path}/mk/plug/plugin.json`] = "{}";
      else if (store.shape?.directory) files[`${path}/rule.md`] = "x";
      else files[path] = "{}";
    }
    for (const store of surface.stores) {
      const when = store.writeWhen;
      if (when?.scope === "user") files[`${HOME}/${when.pathByPlatform?.[platform] ?? when.file}`] = "{}";
      for (const source of store.enablement ?? []) if (source.scope === "user") files[`${HOME}/${source.path}`] = "{}";
    }
  }
  return new MockFsProvider(files, "/project", HOME);
}

/** Records every path an FsProvider is asked about. */
function recording(fs: FsProvider): { fs: FsProvider; touched: Set<string> } {
  const touched = new Set<string>();
  const proxy = new Proxy(fs, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (["readFile", "exists", "readDir", "readDirAll", "isDirectory", "isSymlink", "stat"].includes(String(key))) {
          if (typeof args[0] === "string") touched.add(args[0]);
        }
        return value.apply(target, args);
      };
    },
  });
  return { fs: proxy, touched };
}

describe("homeReadScope covers what observation reads (C2)", () => {
  it.each(PLATFORMS)("every home path machine observation touches on %s is inside the read scope", async (platform) => {
    const { fs, touched } = recording(populatedHome(platform));
    await observeAllSurfaces(fs, {
      projectRoot: null,
      homeRoot: HOME,
      platform,
      hasAppBundle: async () => false,
      which: async () => null,
    });
    for (const surface of SURFACES) {
      for (const kind of ["mcp-server", "skill", "instructions"] as const) {
        for (const scope of ["user", "project"] as const) {
          await resolveWriteStore(surface, kind, scope, fs, HOME, platform);
        }
      }
    }
    const scope = homeReadScope(platform);
    const outside = [...touched]
      .filter((p) => p.startsWith(`${HOME}/`))
      .map((p) => p.slice(HOME.length + 1))
      .filter((p) => !isReadableHomePath(p, scope));
    expect(outside).toEqual([]);
    // Observation never reaches outside home once app bundles go through the hook.
    expect([...touched].filter((p) => !p.startsWith(`${HOME}/`))).toEqual([]);
  });

  it.each(PLATFORMS)("every user-scope store path of every surface is inside the read scope on %s", (platform) => {
    const scope = homeReadScope(platform);
    for (const surface of SURFACES) {
      for (const store of surface.stores) {
        if (store.scope !== "user") continue;
        if (store.platforms && !store.platforms.includes(platform)) continue;
        const path = store.pathByPlatform?.[platform] ?? store.path;
        expect(isReadableHomePath(path, scope), `${surface.id}: ${path}`).toBe(true);
      }
    }
  });

  it("includes read-only stores: Devin's legacy Windsurf file is readable though never writable", () => {
    const scope = homeReadScope("darwin");
    expect(isReadableHomePath(".codeium/windsurf/mcp_config.json", scope)).toBe(true);
  });

  it("grants nothing broader than the registry: no bare home, no parent of a store", () => {
    const scope = homeReadScope("darwin");
    expect(isReadableHomePath("", scope)).toBe(false);
    expect(isReadableHomePath(".ssh/id_ed25519", scope)).toBe(false);
    expect(isReadableHomePath(".config", scope)).toBe(false);
    expect(isReadableHomePath(".claude.json.bak", scope)).toBe(false);
  });
});

describe("detectionTargets", () => {
  it("lists every app bundle and required binary the registry names", () => {
    const { appBundles, binaries } = detectionTargets();
    expect(appBundles).toContain("Grok Build.app");
    expect(appBundles).toContain("Devin.app");
    expect(binaries).toContain("grok");
    expect(binaries).toContain("agy");
    expect(binaries).not.toContain("agent");
  });
});
