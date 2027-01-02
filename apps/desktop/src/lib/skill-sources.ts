import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import {
  SKILL_SOURCES_FILE,
  formatSkillSources,
  installedDigest,
  parseHarness,
  parseSkillSources,
  resolveExtends,
  skillSourceLabel,
  skillSourceRefusal,
  skillSourceUrl,
  sourceSkill,
  validateHarness,
  withSeen,
} from "@harness-kit/core";
import type { HarnessPolicy, InstalledFolder, SkillSource, SourceSkill } from "@harness-kit/core";
import { errorDetails } from "./error-details";
import { TauriFsProvider } from "./harness-fs";
import { TauriSurfaceFsProvider } from "./surface-fs";
import { readHarnessFile } from "./tauri";

/** What `skill_sources.rs` found in one download of a repository. */
interface RawListing {
  commit: string;
  skills: Array<{ path: string; manifest: string }>;
  unlisted: number;
}

export interface SourceListing {
  commit: string;
  skills: SourceSkill[];
  /** Skills left out because the repository holds too many. */
  unlisted: number;
}

export interface SourceView {
  source: SkillSource;
  /** Null when there is no download to read. */
  listing: SourceListing | null;
}

const toListing = (url: string, raw: RawListing): SourceListing => ({
  commit: raw.commit,
  skills: raw.skills.map(({ path, manifest }) => sourceSkill(url, path, manifest)),
  unlisted: raw.unlisted,
});

const download = async (url: string) => toListing(url, await invoke<RawListing>("fetch_skill_source", { url }));
const paths = (listing: SourceListing) => listing.skills.map((skill) => skill.path);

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

/** The sources and what their downloads hold. No network. */
export async function loadSources(): Promise<SourceView[]> {
  const sources = parseSkillSources((await openFile()).text);
  return Promise.all(
    sources.map(async (source) => {
      // A download that cannot be read is replaced by the next check.
      const raw = await invoke<RawListing | null>("list_skill_source", { url: source.url }).catch(() => null);
      return { source, listing: raw && toListing(source.url, raw) };
    }),
  );
}

/** Download a repository and add it. Its skills of today are not new. */
export async function addSource(input: string): Promise<SourceView> {
  const url = skillSourceUrl(input);
  const known = async () => parseSkillSources((await openFile()).text).some((entry) => entry.url === url);
  if (await known()) throw new Error("This repository is already in your list.");
  const listing = await download(url);
  const forget = () => invoke("forget_skill_source", { url }).catch(() => undefined);
  if (listing.skills.length === 0) {
    await forget();
    throw new Error("This repository holds no skills: no folder in it has a SKILL.md.");
  }
  const source: SkillSource = { url, addedAt: new Date().toISOString(), seen: paths(listing) };
  try {
    await change((sources) => [...sources.filter((entry) => entry.url !== url), source]);
  } catch (error) {
    await forget();
    throw error;
  }
  return { source, listing };
}

/** Download the newest commit of a source. Skills it did not hold when last seen are new. */
export async function checkSource(url: string): Promise<SourceView> {
  const listing = await download(url);
  return { source: await saveSeen(url, listing, []), listing };
}

/** Record that the user has seen these skills of a source. */
export function markSeen(url: string, listing: SourceListing, opened: readonly string[]): Promise<SkillSource> {
  return saveSeen(url, listing, opened);
}

async function saveSeen(url: string, listing: SourceListing, opened: readonly string[]): Promise<SkillSource> {
  const sources = await change((all) => all.map((entry) => (entry.url === url ? withSeen(entry, paths(listing), opened) : entry)));
  const source = sources.find((entry) => entry.url === url);
  if (!source) throw new Error(`${skillSourceLabel(url)} is no longer in your list.`);
  return source;
}

/** Take a source off the list and delete its download. Skills installed from it stay. */
export async function removeSource(url: string): Promise<void> {
  await change((sources) => sources.filter((entry) => entry.url !== url));
  // What stays behind is only a cache, and adding the source again replaces it.
  await invoke("forget_skill_source", { url }).catch(() => undefined);
}

// ── one skill ───────────────────────────────────────────────────

/** A skill's files at the commit that was listed. No network. */
export const readSourceSkill = (url: string, commit: string, path: string) =>
  invoke<InstalledFolder>("read_source_skill", { url, commit, path });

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
