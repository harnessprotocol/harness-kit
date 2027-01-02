import { frontmatterDescription, frontmatterName } from "../import/read-skills.js";
import { isRecord } from "../utils/is-record.js";

/**
 * Git repositories the user added as skill sources, and which of their skills
 * the user has seen. Home-relative. Pure: reading a repository is the caller's
 * job (the desktop does it in Rust).
 */
export const SKILL_SOURCES_FILE = ".harness/skill-sources.json";

export interface SkillSource {
  url: string;
  /** A branch or tag; absent for the default branch. */
  reference?: string;
  addedAt: string;
  checkedAt: string;
  /** Skills already seen, with the content they had then. */
  seen: SeenSkill[];
  installed: InstalledFromSource[];
}

export interface SeenSkill {
  /** The skill's folder in the repository. */
  path: string;
  /** Git's id of the folder's content. */
  tree: string;
}

/** One skill written for one tool. */
export interface InstalledFromSource extends SeenSkill {
  name: string;
  surface: string;
  /** The files written, so an update can remove the ones the skill no longer has. */
  files: string[];
}

const strings = (entry: unknown, ...keys: string[]): entry is Record<string, unknown> =>
  isRecord(entry) && keys.every((key) => typeof entry[key] === "string");

/** Throws on a file that is not in the expected form, so a write never replaces what it cannot read. */
export function parseSkillSources(text: string | null): SkillSource[] {
  if (text === null || text.trim() === "") return [];
  const root: unknown = JSON.parse(text);
  const valid = (entry: unknown): boolean =>
    strings(entry, "url", "addedAt", "checkedAt") &&
    (entry.reference === undefined || typeof entry.reference === "string") &&
    Array.isArray(entry.seen) &&
    entry.seen.every((seen) => strings(seen, "path", "tree")) &&
    Array.isArray(entry.installed) &&
    entry.installed.every(
      (item) =>
        strings(item, "path", "tree", "name", "surface") &&
        usableName(item.name as string) &&
        Array.isArray(item.files) &&
        item.files.every((file) => typeof file === "string"),
    );
  if (!isRecord(root) || !Array.isArray(root.sources) || !root.sources.every(valid)) {
    throw new Error(`~/${SKILL_SOURCES_FILE} is not in the expected form`);
  }
  return root.sources as unknown as SkillSource[];
}

/** One address can be a source several times, each at another branch or tag. */
export const sameSource = (a: Pick<SkillSource, "url" | "reference">, b: Pick<SkillSource, "url" | "reference">): boolean =>
  a.url === b.url && (a.reference ?? "") === (b.reference ?? "");

export function formatSkillSources(sources: readonly SkillSource[]): string {
  return `${JSON.stringify({ version: 1, sources }, null, 2)}\n`;
}

/**
 * The source to add from what the user typed: `https://…`, or `owner/repo` for
 * GitHub, and a branch or tag. The address of a branch's page on GitHub works
 * too. Throws with a message for the user. The Rust command checks both again
 * before git sees them.
 */
export function skillSourceFrom(input: string, branch = ""): { url: string; reference?: string } {
  const text = input.trim();
  const url = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/.test(text) ? `https://github.com/${text}` : text;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Enter a repository address that starts with https://, or owner/repo for GitHub.");
  }
  if (parsed.protocol !== "https:") throw new Error("Only https:// addresses work here.");
  if (parsed.username || parsed.password) {
    throw new Error("Leave the user name and password out of the address. Git uses the sign-in it already has.");
  }
  if (parsed.search || parsed.hash) throw new Error("Use the repository's own address, without ? or #.");
  const host = parsed.host.replace(/^www\.github\.com$/, "github.com");
  const github = host === "github.com";
  let parts = parsed.pathname.replace(/\/+$/, "").split("/").slice(1);
  let reference = branch.trim();
  if (github && parts.length === 4 && parts[2] === "tree") {
    reference ||= parts[3]!;
    parts = parts.slice(0, 2);
  }
  const path = parts.join("/").replace(/\.git$/, "");
  parts = path.split("/");
  if (path === "" || parts.some((part) => !/^[A-Za-z0-9._~+-]+$/.test(part))) {
    throw new Error("This address does not name a repository.");
  }
  if (github && parts.length !== 2) {
    throw new Error("Use the repository's own address, such as https://github.com/owner/repo.");
  }
  if (reference !== "" && !reference.split("/").every((part) => /^[A-Za-z0-9_+][A-Za-z0-9._+-]*$/.test(part) && !/\.\.|\.lock$|\.$/.test(part))) {
    throw new Error("This branch or tag name can't be used.");
  }
  // GitHub ignores case, so two spellings are one source.
  return { url: `https://${host}/${github ? path.toLowerCase() : path}`, ...(reference ? { reference } : {}) };
}

/** `owner/repo`, or host and path elsewhere. */
export const skillSourceLabel = (url: string): string => url.replace(/^https:\/\/(github\.com\/)?/, "");

export interface SourceSkill {
  /** The skill's folder in the repository; empty for the repository itself. */
  path: string;
  tree: string;
  /** The name it installs under, or null when neither its SKILL.md nor its folder gives a usable one. */
  name: string | null;
  description: string;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
const usableName = (name: string | undefined): name is string =>
  name !== undefined && NAME.test(name) && !name.endsWith(".") && !RESERVED.test(name);

/** Control, direction and invisible characters: they can make a text read as another one. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** A repository's text for one line of the app. */
export function plainLine(text: string, max = 300): string {
  const line = text.replace(new RegExp(UNSEEN, "gu"), " ").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

export function sourceSkill(url: string, { path, tree, manifest }: { path: string; tree: string; manifest: string }): SourceSkill {
  const folder = (path || url).split("/").at(-1);
  // The frontmatter alone: the expressions that read it take quadratic time over many `---` lines.
  const end = /^---\r?\n/.test(manifest) ? manifest.indexOf("\n---", 3) : 0;
  const head = end === -1 ? "" : manifest.slice(0, end);
  const name = [frontmatterName(head, ""), folder].find(usableName) ?? null;
  return { path, tree, name, description: plainLine(frontmatterDescription(head) ?? "") };
}

/** The source with these skills seen. What the repository no longer holds is dropped, so it is new if it returns. */
export function withSeen(source: SkillSource, listed: readonly SeenSkill[], opened: ReadonlySet<string>): SkillSource {
  const before = new Map(source.seen.map(({ path, tree }) => [path, tree]));
  const seen = listed.flatMap(({ path, tree }) => {
    const known = opened.has(path) ? tree : before.get(path);
    return known === undefined ? [] : [{ path, tree: known }];
  });
  return { ...source, seen };
}

/** What the user has not seen of a skill: all of it, a change, or nothing. */
export function skillNews(source: SkillSource, skill: SeenSkill): "new" | "changed" | null {
  const seen = source.seen.find(({ path }) => path === skill.path);
  if (!seen) return "new";
  return seen.tree === skill.tree ? null : "changed";
}

/** The source with these installs on record, each in place of an earlier one of that name for that tool. */
export function withInstalled(source: SkillSource, installs: readonly InstalledFromSource[]): SkillSource {
  const key = (item: InstalledFromSource) => `${item.surface}\n${item.name}`;
  const replaced = new Set(installs.map(key));
  return { ...source, installed: [...source.installed.filter((item) => !replaced.has(key(item))), ...installs] };
}

/** Why a file of a source skill is not written, or null when it can be. */
export function unwritableReason(file: { path: string; text?: string; size: number; symlink?: boolean }): string | null {
  if (file.symlink) return "a link";
  const parts = file.path.split("/");
  if (parts.some((part) => part.startsWith("."))) return "a hidden file";
  if (UNSEEN.test(file.path) || /[\\:*?"<>|]/.test(file.path) || parts.some((part) => part === "" || /[. ]$/.test(part) || RESERVED.test(part))) {
    return "an unsafe file name";
  }
  if (file.text === undefined) return "too large";
  // Bytes that are not UTF-8 came back as replacement characters, at another length.
  if (file.text.includes("\0") || new TextEncoder().encode(file.text).length !== file.size) return "not text";
  return null;
}
