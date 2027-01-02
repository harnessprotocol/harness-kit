import type { FsProvider } from "../fs-provider.js";
import type { ObserveOptions } from "../observe/observe-surface.js";
import { linkOnPath } from "../portability/transaction.js";
import type { InstalledFolder } from "../security/installed.js";
import { SURFACES } from "../surfaces/registry.js";
import { getSurfaceFrom } from "../surfaces/resolve.js";
import type { SurfaceDescriptor, SurfaceId } from "../surfaces/types.js";
import { relativeTo } from "../utils/relative-to.js";
import { storePath } from "../write/plan-cell-action.js";
import { isSwitchedOff } from "../write/plan-off-switch.js";
import { resolveWriteStore } from "../write/write-store.js";
import type { PlannedFileChange } from "../write/write-store.js";
import { unwritableReason } from "./skill-sources.js";

/**
 * - `install`: written by this change.
 * - `shared`: another chosen tool reads the same folder, so one write serves both.
 * - `same`: the tool already holds these files.
 * - `differs`: it holds other content under this name; left alone until `replace`.
 * - `refused`: cannot be written; `reason` says why.
 */
export interface SkillInstallItem {
  surface: SurfaceId;
  outcome: "install" | "shared" | "same" | "differs" | "refused";
  reason?: string;
  /** Files only the installed copy has. They stay. */
  keeps?: string[];
  /** Files an earlier version of the skill wrote and this one no longer has. They are removed. */
  removes?: string[];
}

export interface SkillInstallPlan {
  items: SkillInstallItem[];
  changes: PlannedFileChange[];
  /** Files of the skill that are not written, and why. */
  leftOut: Array<{ path: string; why: string }>;
  /** Why the skill cannot be installed at all. `items` and `changes` are empty then. */
  refused?: string;
}

/** Plan writing one skill from a Git source into tools' user skill folders. Reads only. */
export async function planSkillInstall(
  fs: FsProvider,
  skill: { name: string; folder: InstalledFolder },
  request: {
    to: readonly SurfaceId[];
    replace: boolean;
    /** Files an earlier install of this skill wrote for a tool. */
    wrote?: (surface: SurfaceId) => readonly string[];
  },
  opts: ObserveOptions,
  registry: readonly SurfaceDescriptor[] = SURFACES,
): Promise<SkillInstallPlan> {
  const { name, folder } = skill;
  const leftOut: SkillInstallPlan["leftOut"] = [];
  const files = new Map<string, string>();
  const spelled = new Map<string, string>();
  const stop = (refused: string): SkillInstallPlan => ({ items: [], changes: [], leftOut, refused });
  for (const file of folder.files) {
    const why = unwritableReason(file);
    if (why !== null) {
      leftOut.push({ path: file.path, why });
      continue;
    }
    // macOS and Windows would write both to one file, so the second would replace what was reviewed.
    const key = file.path.normalize("NFC").toLowerCase();
    if (spelled.has(key)) return stop(`${spelled.get(key)} and ${file.path} are the same file on some computers.`);
    spelled.set(key, file.path);
    files.set(file.path, file.text!);
  }
  if (folder.unlisted > 0) return stop("It holds too many files.");
  if (!files.has("SKILL.md")) return stop("Its SKILL.md cannot be read as text.");

  const items: SkillInstallItem[] = [];
  const changes: PlannedFileChange[] = [];
  const planned = new Map<string, SkillInstallItem["outcome"]>();
  for (const surface of request.to) {
    const refuse = (reason: string) => items.push({ surface, outcome: "refused", reason });
    const descriptor = getSurfaceFrom(registry, surface);
    const store = await resolveWriteStore(descriptor, "skill", "user", fs, opts.homeRoot, opts.platform);
    const root = store && storePath(fs, store, opts);
    if (!root) {
      refuse("it has no skills folder Harness Kit can write");
      continue;
    }
    const dir = fs.joinPath(root, name);
    const earlier = planned.get(dir);
    if (earlier !== undefined) {
      items.push({ surface, outcome: earlier === "install" ? "shared" : earlier });
      continue;
    }
    if (await isSwitchedOff(fs, descriptor, "skill", name, opts)) {
      refuse(`'${name}' is turned off there. Turn it on or remove it first`);
      continue;
    }
    const link = await firstLink(fs, opts.homeRoot, dir, files.keys());
    if (link !== null) {
      refuse(`~/${link} is a link to somewhere else, and Harness Kit does not write through links`);
      continue;
    }

    const existed = await fs.exists(dir);
    const here: PlannedFileChange[] = [];
    let unreadable: string | undefined;
    for (const [path, after] of files) {
      const target = fs.joinPath(dir, path);
      let before: string | null = null;
      if (existed && (await fs.exists(target))) {
        before = await fs.readFile(target).catch(() => null);
        // Undo could not put back bytes that did not decode.
        if (before === null || before.includes("\uFFFD")) unreadable = path;
      }
      if (before !== after) here.push({ path: target, before, after });
    }
    if (unreadable !== undefined) {
      refuse(`its ${unreadable} cannot be read as text, so it could not be put back`);
      continue;
    }
    const extra = existed ? (await listFiles(fs, dir)).filter((path) => !files.has(path)) : [];
    const wrote = new Set(request.wrote?.(surface));
    const removes: string[] = [];
    for (const path of extra) {
      if (!wrote.has(path)) continue;
      const target = fs.joinPath(dir, path);
      if (await fs.isSymlink?.(target)) continue;
      const before = await fs.readFile(target).catch(() => null);
      if (before === null || before.includes("\uFFFD")) continue;
      removes.push(path);
      here.push({ path: target, before, after: null });
    }
    const keeps = extra.filter((path) => !removes.includes(path));
    const outcome = here.length === 0 ? "same" : existed && !request.replace ? "differs" : "install";
    planned.set(dir, outcome);
    if (outcome === "install") changes.push(...here);
    items.push({
      surface,
      outcome,
      ...(keeps.length > 0 && outcome !== "same" ? { keeps } : {}),
      ...(removes.length > 0 ? { removes } : {}),
    });
  }
  return { items, changes, leftOut };
}

/** The tools that hold something under this name in their user skills folder, switched on or off. */
export async function skillHolders(
  fs: FsProvider,
  name: string,
  surfaces: readonly SurfaceId[],
  opts: ObserveOptions,
  registry: readonly SurfaceDescriptor[] = SURFACES,
): Promise<SurfaceId[]> {
  const out: SurfaceId[] = [];
  for (const surface of surfaces) {
    const descriptor = registry.find((entry) => entry.id === surface);
    const store = descriptor && (await resolveWriteStore(descriptor, "skill", "user", fs, opts.homeRoot, opts.platform));
    const root = store && storePath(fs, store, opts);
    // A folder that lost its files, such as after Undo, holds no skill.
    if (root && (await listFiles(fs, fs.joinPath(root, name))).length > 0) out.push(surface);
  }
  return out;
}

async function firstLink(fs: FsProvider, home: string, dir: string, paths: Iterable<string>): Promise<string | null> {
  // Each folder once; a skill can hold hundreds of files in a few folders.
  const above = await linkOnPath(fs, home, relativeTo(home, dir));
  if (above !== null) return above;
  if (!fs.isSymlink || !(await fs.exists(dir))) return null;
  const checked = new Set<string>();
  for (const path of paths) {
    const parts = path.split("/");
    for (let end = 1; end <= parts.length; end += 1) {
      const part = parts.slice(0, end).join("/");
      if (checked.has(part)) continue;
      checked.add(part);
      const target = fs.joinPath(dir, part);
      if (await fs.isSymlink(target)) return relativeTo(home, target);
    }
  }
  return null;
}

/** Files under `dir`, to name the ones a replacement leaves. Links are not entered. */
async function listFiles(fs: FsProvider, dir: string, prefix = "", depth = 0): Promise<string[]> {
  const out: string[] = [];
  const names = await fs.readDir(prefix ? fs.joinPath(dir, prefix) : dir).catch((): string[] => []);
  for (const name of names.sort()) {
    if (name === ".DS_Store") continue;
    const path = prefix ? `${prefix}/${name}` : name;
    const full = fs.joinPath(dir, path);
    if (depth < 8 && !(await fs.isSymlink?.(full)) && (await fs.isDirectory(full))) out.push(...(await listFiles(fs, dir, path, depth + 1)));
    else out.push(path);
  }
  return out;
}
