import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import {
  SKILL_SOURCES_FILE,
  formatSkillSources,
  installedDigest,
  parseHarness,
  parseSkillSources,
  planSkillInstall,
  resolveExtends,
  sameSource,
  skillHolders,
  skillSourceLabel,
  skillSourceRefusal,
  sourceSkill,
  validateHarness,
  withInstalled,
  withSeen,
} from "@harness-kit/core";
import type { HarnessPolicy, InstalledFolder, InstalledFromSource, SkillSource, SourceSkill, SurfaceId } from "@harness-kit/core";
import { detectDesktopPlatform } from "../pages/machine/machine-data";
import { resolveDesktopDefinitions } from "./definitions";
import { errorDetails } from "./error-details";
import { TauriFsProvider } from "./harness-fs";
import { TauriSurfaceFsProvider } from "./surface-fs";
import { readHarnessFile } from "./tauri";

/** What names a source: its address, and a branch or tag unless it is the default branch. */
export type SourceId = Pick<SkillSource, "url" | "reference">;

/** What `skill_sources.rs` found in one download of a repository. */
interface RawListing {
  commit: string;
  skills: Array<{ path: string; tree: string; manifest: string }>;
  unlisted: number;
}

export interface SourceListing {
  commit: string;
  skills: SourceSkill[];
  /** Skills left out because the repository holds too many. */
  unlisted: number;
}

/**
 * - `installed`: every tool it was installed for has the repository's files.
 * - `update`: the repository has other files than the ones installed from it.
 * - `edited`: the repository has not changed since, but a tool's copy has.
 */
export interface InstallState {
  state: "installed" | "update" | "edited";
  surfaces: SurfaceId[];
  /** The tools whose copy is behind the repository. */
  behind: SurfaceId[];
}

export interface SourceView {
  source: SkillSource;
  /** Null when there is no download to read. */
  listing: SourceListing | null;
  /** By skill path, for skills installed from this source that are still there. */
  installs: ReadonlyMap<string, InstallState>;
  /** Names of installed skills that the repository no longer holds. */
  gone: string[];
}

export const sourceKey = ({ url, reference }: SourceId) => `${url}\n${reference ?? ""}`;
export const sourceTitle = ({ url, reference }: SourceId) => skillSourceLabel(url) + (reference ? ` (${reference})` : "");
/** Only what names the source: the command accepts no more. */
const named = ({ url, reference }: SourceId) => ({ source: { url, reference: reference ?? null } });

const toListing = (url: string, raw: RawListing): SourceListing => ({
  commit: raw.commit,
  skills: raw.skills.map((skill) => sourceSkill(url, skill)),
  unlisted: raw.unlisted,
});

const download = async (id: SourceId) => toListing(id.url, await invoke<RawListing>("fetch_skill_source", named(id)));
const forget = (id: SourceId) => invoke("forget_skill_source", named(id)).catch(() => undefined);
/** Stop a running download, which then fails with "Cancelled." */
export const cancelDownload = (id: SourceId) => invoke("cancel_skill_source", named(id)).catch(() => undefined);

// ── the list on disk ────────────────────────────────────────────

async function openFile() {
  const home = await homeDir();
  const fs = new TauriSurfaceFsProvider(home);
  const path = fs.joinPath(home, SKILL_SOURCES_FILE);
  return { fs, path, text: (await fs.exists(path)) ? await fs.readFile(path) : null };
}

let last: Promise<unknown> = Promise.resolve();

/** Change the list. One change at a time, each from what is on disk then. */
function change(edit: (sources: SkillSource[]) => SkillSource[]): Promise<SkillSource[]> {
  const run = async () => {
    const { fs, path, text } = await openFile();
    const sources = edit(parseSkillSources(text));
    const next = formatSkillSources(sources);
    if (next !== text) await fs.atomicWriteFile(path, next, { replaces: text });
    return sources;
  };
  const result = last.then(run, run);
  last = result;
  return result;
}

async function changeOne(id: SourceId, edit: (source: SkillSource) => SkillSource): Promise<SkillSource> {
  const sources = await change((all) => all.map((entry) => (sameSource(entry, id) ? edit(entry) : entry)));
  const source = sources.find((entry) => sameSource(entry, id));
  if (!source) throw new Error(`${sourceTitle(id)} is no longer in your list.`);
  return source;
}

async function toView(source: SkillSource, listing: SourceListing | null): Promise<SourceView> {
  return { source, listing, ...(await installStates(source, listing)) };
}

/** The sources and what their downloads hold. No network. */
export async function loadSources(): Promise<SourceView[]> {
  const sources = parseSkillSources((await openFile()).text);
  return Promise.all(
    sources.map(async (source) => {
      // A download that cannot be read is replaced by the next check.
      const raw = await invoke<RawListing | null>("list_skill_source", named(source)).catch(() => null);
      return toView(source, raw && toListing(source.url, raw));
    }),
  );
}

/** Download a repository and add it. Its skills of today are not new. */
export async function addSource(id: SourceId): Promise<SourceView> {
  if (parseSkillSources((await openFile()).text).some((entry) => sameSource(entry, id))) {
    throw new Error("This repository is already in your list.");
  }
  const listing = await download(id);
  if (listing.skills.length === 0) {
    await forget(id);
    throw new Error("This repository holds no skills: no folder in it has a SKILL.md.");
  }
  const now = new Date().toISOString();
  const source = withSeen({ ...id, addedAt: now, checkedAt: now, seen: [], installed: [] }, listing.skills, new Set(listing.skills.map((skill) => skill.path)));
  try {
    await change((sources) => [...sources.filter((entry) => !sameSource(entry, id)), source]);
  } catch (error) {
    await forget(id);
    throw error;
  }
  return toView(source, listing);
}

/** Download the newest commit of a source. */
export async function checkSource(id: SourceId): Promise<SourceView> {
  const listing = await download(id);
  const checkedAt = new Date().toISOString();
  const source = await changeOne(id, (entry) => ({ ...withSeen(entry, listing.skills, new Set()), checkedAt }));
  return toView(source, listing);
}

/** Record that the user has seen these skills as they are now. */
export const markSeen = (id: SourceId, listing: SourceListing, opened: readonly string[]): Promise<SkillSource> =>
  changeOne(id, (entry) => withSeen(entry, listing.skills, new Set(opened)));

/** Put installs on record, and see how the source stands then. */
export async function recordInstalls(id: SourceId, listing: SourceListing, installs: readonly InstalledFromSource[]): Promise<SourceView> {
  return toView(await changeOne(id, (entry) => withInstalled(entry, installs)), listing);
}

/** Take a source off the list and delete its download. Skills installed from it stay. */
export async function removeSource(id: SourceId): Promise<void> {
  await change((sources) => sources.filter((entry) => !sameSource(entry, id)));
  // What stays behind is only a cache, and adding the source again replaces it.
  await forget(id);
}

// ── installed skills ────────────────────────────────────────────

async function planContext() {
  const home = await homeDir();
  const { surfaces } = await resolveDesktopDefinitions();
  return { fs: new TauriFsProvider(home), options: { projectRoot: null, homeRoot: home, platform: detectDesktopPlatform() }, surfaces };
}

/** The files an earlier install of this skill wrote for a tool. */
const wrote = (source: SkillSource, name: string) => (surface: SurfaceId) =>
  source.installed.find((item) => item.name === name && item.surface === surface)?.files ?? [];

/** What installing a skill for these tools would change. Reads only. */
export async function planInstall(source: SkillSource, name: string, folder: InstalledFolder, to: readonly SurfaceId[], replace: boolean) {
  const { fs, options, surfaces } = await planContext();
  return planSkillInstall(fs, { name, folder }, { to, replace, wrote: wrote(source, name) }, options, surfaces);
}

/** How the skills installed from a source compare with its download. What is on disk decides, so Undo and edits show. */
async function installStates(source: SkillSource, listing: SourceListing | null): Promise<Pick<SourceView, "installs" | "gone">> {
  const installs = new Map<string, InstallState>();
  const gone: string[] = [];
  if (source.installed.length === 0 || !listing) return { installs, gone };
  const { fs, options, surfaces } = await planContext();
  for (const name of new Set(source.installed.map((item) => item.name))) {
    const records = source.installed.filter((item) => item.name === name);
    const holders = await skillHolders(fs, name, records.map((item) => item.surface as SurfaceId), options, surfaces);
    if (holders.length === 0) continue;
    const same = listing.skills.filter((entry) => entry.name === name);
    // The repository may have moved it to another folder.
    const skill = same.find((entry) => records.some((item) => item.path === entry.path)) ?? (same.length === 1 ? same[0] : undefined);
    if (!skill) {
      gone.push(name);
      continue;
    }
    const folder = await readSourceSkill(source, listing.commit, skill.path).catch(() => null);
    if (!folder) continue;
    const { items } = await planInstall(source, name, folder, holders, false);
    const differs = items.filter((item) => item.outcome === "differs").map((item) => item.surface);
    const behind = differs.filter((id) => records.find((item) => item.surface === id)?.tree !== skill.tree);
    installs.set(skill.path, { state: behind.length > 0 ? "update" : differs.length > 0 ? "edited" : "installed", surfaces: holders, behind });
  }
  return { installs, gone };
}

// ── one skill ───────────────────────────────────────────────────

/** A skill's files at the commit that was listed. No network. */
export const readSourceSkill = (id: SourceId, commit: string, path: string) =>
  invoke<InstalledFolder>("read_source_skill", { ...named(id), commit, path });

/** The policy of the personal profile. Rejects when it cannot be read. */
async function personalPolicies(): Promise<HarnessPolicy[]> {
  const file = await readHarnessFile();
  if (!file.found || file.content === null) return [];
  const { config } = parseHarness(file.content);
  const validation = validateHarness(config);
  if (!validation.valid) {
    throw new Error(validation.errors.map((error) => `${error.path}: ${error.message}`).join("\n"));
  }
  const directory = `${(await homeDir()).replace(/\/$/, "")}/${file.legacy_claude_file ? ".claude" : ".harness"}`;
  const { policy } = await resolveExtends(config, new TauriFsProvider(directory), directory);
  return policy ? [policy] : [];
}

export interface Refusal {
  title: string;
  details: string;
}

/** Why the user's policy refuses this skill, or null. A policy that cannot be read refuses too. */
export async function policyRefusal(url: string, commit: string, path: string, folder: InstalledFolder): Promise<Refusal | null> {
  const repository = skillSourceLabel(url);
  let policies: HarnessPolicy[];
  try {
    policies = await personalPolicies();
  } catch (error) {
    return { title: "Fix your harness.yaml first: its policy can't be read", details: errorDetails(error) };
  }
  const details = skillSourceRefusal(
    { repository, source: path ? `${repository}/${path}` : repository, commit, digest: installedDigest(folder) ?? "" },
    policies,
  );
  return details === null ? null : { title: "Your policy does not allow this skill", details };
}
