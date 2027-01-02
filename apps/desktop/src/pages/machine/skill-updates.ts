import { homeDir } from "@tauri-apps/api/path";
import { invoke } from "@tauri-apps/api/core";
import {
  DEFAULT_INDEX_URL,
  SKILLS_CLI_LOCK,
  SKILL_PINS_FILE,
  asSwitchedOn,
  checkSkillUpdate,
  fetchSkillVersion,
  harnessSkills,
  installedDigest,
  parseSkillPins,
  setSkillPin,
  skillsCliSkills,
} from "@harness-kit/core";
import type {
  InstalledFolder,
  InstalledItem,
  SkillFiles,
  SkillPin,
  SkillUpdate,
  SurfaceId,
  TrackedSkill,
} from "@harness-kit/core";
import type { DiffLine } from "@harness-kit/ui";
import { errorDetails } from "../../lib/error-details";
import { TauriFsProvider } from "../../lib/harness-fs";
import { readHarnessSource } from "../../lib/harness-source";
import { TauriSurfaceFsProvider } from "../../lib/surface-fs";
import { collapseToHunks, lineDiff } from "../drift/line-diff";

/** One installed skill folder whose source is on record. Tools that share the folder share the copy. */
export interface SkillCopy {
  row: string;
  dir: string;
  scope: "user" | "project";
  surfaces: SurfaceId[];
  skill: TrackedSkill;
  /** The folder is a link, so its files are updated where they really are. */
  linked?: true;
}

export type CopyCheck = { update: SkillUpdate } | { failed: string };

const index = { indexUrl: DEFAULT_INDEX_URL };
/** Skills looked up at once. The index runs on a small database. */
const CONCURRENCY = 3;

/** Installed skills whose source harness.yaml or the `skills` CLI records. Reads local files only. */
export async function findSkillCopies(items: readonly InstalledItem[], projectDir: string | null): Promise<SkillCopy[]> {
  const fs = new TauriFsProvider(await homeDir());
  // A record that cannot be read tracks nothing; Profile and Compile report the file itself.
  const attempt = async (read: () => Promise<TrackedSkill[]>) => read().catch((): TrackedSkill[] => []);
  const harness = (dir: string | null) => async () => harnessSkills((await readHarnessSource(dir)).content ?? "");
  const [personal, project, cli] = await Promise.all([
    attempt(harness(null)),
    projectDir ? attempt(harness(projectDir)) : [],
    attempt(async () => skillsCliSkills(await fs.readFile(fs.joinPath(await homeDir(), SKILLS_CLI_LOCK)))),
  ]);
  const copies = new Map<string, SkillCopy>();
  // The `skills` CLI links each tool's folder to one real copy. Real copies go
  // first, so a link to one joins it instead of showing the same update twice.
  const ordered = [...items.filter((item) => !item.linked), ...items.filter((item) => item.linked)];
  for (const { kind, source, scope, row, surface, linked } of ordered) {
    if (kind !== "skill" || source.type !== "folder") continue;
    const known = copies.get(source.dir);
    if (known) {
      if (!known.surfaces.includes(surface)) known.surfaces.push(surface);
      continue;
    }
    const name = source.dir.split(/[\\/]/).at(-1);
    const skill = (scope === "project" ? project : [...personal, ...cli]).find((entry) => entry.name === name);
    if (!skill) continue;
    const real =
      linked && skill.from === "skills-cli"
        ? [...copies.values()].find((copy) => !copy.linked && copy.row === row && copy.skill === skill)
        : undefined;
    if (real) {
      if (!real.surfaces.includes(surface)) real.surfaces.push(surface);
      continue;
    }
    copies.set(source.dir, {
      row,
      dir: source.dir,
      scope: scope === "project" ? "project" : "user",
      surfaces: [surface],
      skill,
      ...(linked ? { linked: true as const } : {}),
    });
  }
  return [...copies.values()];
}

const readCopy = async (dir: string) => asSwitchedOn(await invoke<InstalledFolder>("read_installed_item", { path: dir }));

/** Ask the marketplace about every copy. Sends each skill's source (owner, repository and path), nothing else about it. */
export async function checkCopies(
  copies: readonly SkillCopy[],
  onResult: (dir: string, check: CopyCheck) => void,
  signal: AbortSignal,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < copies.length && !signal.aborted) {
      const copy = copies[next++]!;
      let check: CopyCheck;
      try {
        check = { update: await checkSkillUpdate(copy.skill, installedDigest(await readCopy(copy.dir)), { ...index, signal }) };
      } catch (error) {
        check = { failed: errorDetails(error) };
      }
      if (!signal.aborted) onResult(copy.dir, check);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}

// ── diff ────────────────────────────────────────────────────────

export interface FileDiff {
  path: string;
  change: "added" | "removed" | "changed";
  /** Null when the change cannot be shown as text. */
  lines: DiffLine[] | null;
}

/** lineDiff's table has one cell per pair of lines. */
const MAX_CELLS = 4_000_000;
const MAX_SHOWN = 400;

/** The changed hunks of a file, or null when it is too large to compare or show. */
export function diffText(before: string, after: string): DiffLine[] | null {
  const count = (text: string) => text.split("\n").length;
  if (count(before) * count(after) > MAX_CELLS) return null;
  const lines = collapseToHunks(lineDiff(before, after));
  return lines.length > MAX_SHOWN ? null : lines;
}

export function diffFolder(installed: InstalledFolder, version: SkillFiles): FileDiff[] {
  const mine = new Map(installed.files.map((file) => [file.path, file]));
  const out: FileDiff[] = [];
  for (const path of [...new Set([...mine.keys(), ...version.keys()])].sort()) {
    const file = mine.get(path);
    const after = version.get(path);
    if (!file) out.push({ path, change: "added", lines: after == null ? null : diffText("", after) });
    else if (after === undefined) out.push({ path, change: "removed", lines: file.text === undefined ? null : diffText(file.text, "") });
    else if (file.text === undefined || after === null) out.push({ path, change: "changed", lines: null });
    else if (file.text !== after) out.push({ path, change: "changed", lines: diffText(file.text, after) });
  }
  return out;
}

/** What changes if this copy becomes that version. Downloads the version from GitHub and verifies it. */
export async function compareCopy(copy: SkillCopy, digest: string): Promise<FileDiff[]> {
  const [installed, version] = await Promise.all([readCopy(copy.dir), fetchSkillVersion(copy.skill.itemId, digest, index)]);
  return diffFolder(installed, version);
}

// ── pins ────────────────────────────────────────────────────────

async function pinsFile() {
  const home = await homeDir();
  const fs = new TauriSurfaceFsProvider(home);
  const path = fs.joinPath(home, SKILL_PINS_FILE);
  return { fs, path, text: (await fs.exists(path)) ? await fs.readFile(path) : null };
}

export async function readPins(): Promise<SkillPin[]> {
  return parseSkillPins((await pinsFile()).text);
}

export const pinKey = (copy: SkillCopy) => ({ itemId: copy.skill.itemId, name: copy.skill.name, scope: copy.scope });

export async function writePin(copy: SkillCopy, pinned: boolean): Promise<SkillPin[]> {
  const { fs, path, text } = await pinsFile();
  const next = setSkillPin(text, pinKey(copy), pinned, new Date().toISOString());
  await fs.atomicWriteFile(path, next, { replaces: text });
  return parseSkillPins(next);
}
