import { SURFACES } from "./registry.js";
import { storeAppliesOn } from "./types.js";
import type { ConfigStore, PlatformPathOverrides, SurfaceDescriptor } from "./types.js";
import { OFF_SERVERS_FILE, SETTINGS_KEYS } from "./off-switch.js";
import { SKILL_SOURCES_FILE } from "../sources/skill-sources.js";
import { SKILL_PINS_FILE } from "../updates/pins.js";
import { SKILLS_CLI_LOCK } from "../updates/tracked.js";
import { isWritableHomePath } from "./write-scope.js";
import type { HomeWriteScope } from "./write-scope.js";

type Platform = keyof PlatformPathOverrides;

/**
 * The home-relative paths observation reads, derived from the surface
 * registry. The desktop emits exactly these as a generated Tauri capability
 * scoped to its read commands only (apps/desktop/scripts/generate-write-scope.mjs
 * writes src-tauri/capabilities/read-scope.json), so a new surface in the registry is visible in the Machine grid without a
 * hand-edited capability.
 *
 * Unlike the write scope, writability is not the gate: a read-only store
 * (Devin's legacy `~/.codeium/windsurf/mcp_config.json`, plugin install
 * records) still has to be read. Every user-scope item observation touches is
 * included:
 * - config stores (all kinds, read-only ones too) and their `siblingPaths`;
 * - detection probes;
 * - marketplace stores;
 * - `enablement` files (Claude Code's enabledPlugins settings);
 * - where switched-off resources are recorded (surfaces/off-switch.ts);
 * - skill pins, and the `skills` CLI's record of where skills came from (updates/);
 * - `writeWhen` condition files (VS Code's user settings.json).
 *
 * `files` are exact paths (a probe may name a directory; an exact grant still
 * answers `exists` for it). `directories` are read recursively: skills
 * directories, instruction-rule directories and the Copilot plugin tree,
 * whose contents observation lists.
 *
 * App bundles and binaries are not paths under home and are not here: the
 * desktop asks a Rust command for them (`detectionTargets`, emitted to
 * src-tauri/generated/detection.json).
 */
export type HomeReadScope = HomeWriteScope;

/** A store whose contents observation lists rather than reading one file. */
function isDirectoryStore(store: ConfigStore): boolean {
  return (
    store.formatId === "skills-dir" ||
    store.formatId === "dir-copilot-plugins" ||
    store.shape?.directory === true
  );
}

function normalize(path: string): string {
  const slashed = path.replace(/\\/g, "/");
  let end = slashed.length;
  while (end > 0 && slashed[end - 1] === "/") end -= 1;
  return slashed.slice(0, end);
}

/** Build the read scope for one platform from every surface's user-scope items. */
export function homeReadScope(
  platform: Platform,
  registry: readonly SurfaceDescriptor[] = SURFACES,
): HomeReadScope {
  const files = new Set<string>([OFF_SERVERS_FILE, SKILL_PINS_FILE, SKILL_SOURCES_FILE, SKILLS_CLI_LOCK, ...Object.keys(SETTINGS_KEYS)]);
  const directories = new Set<string>();
  const addFile = (path: string) => {
    const p = normalize(path);
    if (p.length > 0) files.add(p);
  };

  for (const surface of registry) {
    for (const store of surface.stores) {
      if (!storeAppliesOn(store, platform)) continue;
      // Condition and enablement files can sit at user scope even when the
      // store itself is a project store (VS Code's workspace `.mcp.json` is
      // gated on the user settings.json).
      for (const source of store.enablement ?? []) if (source.scope === "user") addFile(source.path);
      const when = store.writeWhen;
      if (when?.scope === "user") addFile(when.pathByPlatform?.[platform] ?? when.file);
      if (store.scope !== "user") continue;
      const path = normalize(store.pathByPlatform?.[platform] ?? store.path);
      if (path.length === 0) continue;
      if (isDirectoryStore(store)) directories.add(path);
      else files.add(path);
      for (const sibling of store.siblingPaths ?? []) addFile(sibling);
    }
    for (const probe of surface.detect) {
      if (probe.scope === "user") addFile(probe.pathByPlatform?.[platform] ?? probe.path);
    }
    for (const store of surface.marketplaces ?? []) {
      if (store.scope === "user") addFile(store.pathByPlatform?.[platform] ?? store.path);
    }
  }

  // A file inside a recursive directory is already covered.
  const dirs = [...directories].sort();
  const covered = (p: string) => dirs.some((d) => p === d || p.startsWith(`${d}/`));
  return { files: new Set([...files].filter((f) => !covered(f))), directories: dirs };
}

/** Whether observation may read a home-relative path under `scope`. */
export function isReadableHomePath(path: string, scope: HomeReadScope): boolean {
  return isWritableHomePath(path, scope) || scope.directories.includes(normalize(path));
}

/**
 * What detection looks up outside the fs scope: macOS `.app` bundle names and
 * `requiredBinary` names on PATH, deduplicated and sorted.
 */
export function detectionTargets(registry: readonly SurfaceDescriptor[] = SURFACES): {
  appBundles: string[];
  binaries: string[];
} {
  const appBundles = new Set<string>();
  const binaries = new Set<string>();
  for (const surface of registry) {
    for (const bundle of surface.appBundles ?? []) appBundles.add(bundle);
    for (const binary of [surface.requiredBinary ?? []].flat()) binaries.add(binary);
  }
  return { appBundles: [...appBundles].sort(), binaries: [...binaries].sort() };
}
