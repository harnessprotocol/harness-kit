import type { TransactionRoot } from "../portability/transaction.js";
import { SURFACES } from "./registry.js";
import { storeAppliesOn } from "./types.js";
import type { ConfigStore, PlatformPathOverrides, SurfaceDescriptor } from "./types.js";
import { OFF_SERVERS_FILE, SETTINGS_KEYS } from "./off-switch.js";
import { SKILL_SOURCES_FILE } from "../sources/skill-sources.js";
import { SKILL_PINS_FILE } from "../updates/pins.js";
import { isWritableStore } from "../write/write-store.js";

type Platform = keyof PlatformPathOverrides;

/**
 * The set of home-relative paths HarnessKit may write, derived from the
 * surface registry's user-scope config stores.
 *
 * This is what bounds a user-scope apply: the blast radius is exactly the
 * user-scope files this build can actually WRITE, and it moves with the
 * descriptors rather than with code (AC-31).
 *
 * Writability is the gate, not mere declaration. A store the registry
 * declares for reading only — plugin enumeration reads
 * `.claude/plugins/installed_plugins.json`, which the PluginBroker will
 * never edit by hand — must not become writable as a side effect of
 * teaching the engine to read it.
 */
export interface HomeWriteScope {
  /** Exact home-relative paths of single-file stores. */
  files: ReadonlySet<string>;
  /** Home-relative directory stores; anything beneath one is writable. */
  directories: readonly string[];
}

/** A store whose path names a directory of files rather than one file. */
function isDirectoryStore(store: ConfigStore): boolean {
  return store.formatId === "skills-dir" || store.shape?.directory === true;
}

function normalize(path: string): string {
  const slashed = path.replace(/\\/g, "/");
  // Trailing slashes are trimmed by slicing rather than /\/+$/, which is
  // polynomial-backtracking on a long run of slashes (CodeQL
  // js/polynomial-redos) — and this runs on caller-supplied paths.
  let end = slashed.length;
  while (end > 0 && slashed[end - 1] === "/") end -= 1;
  return slashed.slice(0, end);
}

/**
 * Build the write scope for a platform from every surface's user-scope stores.
 *
 * `registry` is the registry IN FORCE, which may have come from a verified
 * definitions bundle (AC-26). Passing the compiled-in table while observation
 * reads a bundle's is not a security hole — the allowlist only ever gets
 * narrower that way — but it breaks the feature: the tool can then SEE a
 * moved config file and never write it, because the moved path is not in the
 * scope. Callers holding a resolved registry must pass the same one they
 * observed with.
 */
export function homeWriteScope(
  platform: Platform,
  registry: readonly SurfaceDescriptor[] = SURFACES,
): HomeWriteScope {
  const files = new Set<string>([OFF_SERVERS_FILE, SKILL_PINS_FILE, SKILL_SOURCES_FILE]);
  const directories = new Set<string>();
  for (const surface of registry) {
    for (const store of surface.stores) {
      if (store.scope !== "user") continue;
      if (!isWritableStore(store)) continue;
      if (!storeAppliesOn(store, platform)) continue;
      const path = normalize(store.pathByPlatform?.[platform] ?? store.path);
      if (path.length === 0) continue;
      if (isDirectoryStore(store)) directories.add(path);
      else files.add(path);
    }
  }
  return { files, directories: [...directories].sort() };
}

/**
 * The set of project-relative paths HarnessKit may write into a project root,
 * derived from the registry's project-scope stores by the same rule as
 * `homeWriteScope` (writable formats only). The desktop's guarded fs commands
 * embed this list, so a granted project root is not a license to write any
 * file inside it. Project paths do not vary by platform.
 */
export function projectWriteScope(
  registry: readonly SurfaceDescriptor[] = SURFACES,
): HomeWriteScope {
  const files = new Set<string>();
  const directories = new Set<string>();
  for (const surface of registry) {
    for (const store of surface.stores) {
      if (store.scope !== "project") continue;
      if (!isWritableStore(store)) continue;
      const path = normalize(store.path);
      if (path.length === 0) continue;
      if (isDirectoryStore(store)) directories.add(path);
      else files.add(path);
    }
  }
  return { files, directories: [...directories].sort() };
}

/**
 * Whether a home-relative path may be written.
 *
 * Matching is path-segment aware in both directions: `.claude.json.bak` is not
 * `.claude.json`, and `.claude/skillsets/x` is not inside `.claude/skills`.
 */
export function isWritableHomePath(path: string, scope: HomeWriteScope): boolean {
  const candidate = normalize(path);
  if (candidate.length === 0) return false;
  // Traversal and absolute forms are the transaction guard's job too, but a
  // scope check that quietly returned true for them would be a trap.
  if (candidate.startsWith("/") || candidate.startsWith("~")) return false;
  if (candidate.split("/").some((segment) => segment === "..")) return false;

  if (scope.files.has(candidate)) return true;
  return scope.directories.some((directory) => candidate.startsWith(`${directory}/`));
}

/**
 * A `home` transaction root bounded to the registry's declared user-scope
 * stores. Pass to `applyFileTransaction` as `roots.home`.
 */
export function createHomeTransactionRoot(
  absolutePath: string,
  platform: Platform,
  /** The registry in force (AC-26) — see `homeWriteScope`. */
  registry: readonly SurfaceDescriptor[] = SURFACES,
  /** Also allow the settings files an off switch edits. Only for a plan from `planOffSwitch`. */
  options: { offSwitch?: boolean } = {},
): TransactionRoot {
  const scope = homeWriteScope(platform, registry);
  return {
    absolutePath,
    allowPath: (path) =>
      isWritableHomePath(path, scope) || (options.offSwitch === true && Object.hasOwn(SETTINGS_KEYS, path)),
  };
}
