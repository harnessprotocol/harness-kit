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
  addedAt: string;
  /** Folders of the skills already seen; one that is not here is new. */
  seen: string[];
}

/** Throws on a file that is not in the expected form, so a write never replaces what it cannot read. */
export function parseSkillSources(text: string | null): SkillSource[] {
  if (text === null || text.trim() === "") return [];
  const root: unknown = JSON.parse(text);
  const valid = (entry: unknown): entry is SkillSource =>
    isRecord(entry) &&
    typeof entry.url === "string" &&
    typeof entry.addedAt === "string" &&
    Array.isArray(entry.seen) &&
    entry.seen.every((path) => typeof path === "string");
  if (!isRecord(root) || !Array.isArray(root.sources) || !root.sources.every(valid)) {
    throw new Error(`~/${SKILL_SOURCES_FILE} is not in the expected form`);
  }
  return root.sources.map(({ url, addedAt, seen }) => ({ url, addedAt, seen }));
}

export function formatSkillSources(sources: readonly SkillSource[]): string {
  return `${JSON.stringify({ version: 1, sources }, null, 2)}\n`;
}

/**
 * The address to add from what the user typed: `https://…`, or `owner/repo`
 * for GitHub. Throws with a message for the user. The Rust command checks the
 * address again before git sees it.
 */
export function skillSourceUrl(input: string): string {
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
  const path = parsed.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
  const parts = path.split("/").slice(1);
  if (parts.length === 0 || parts.some((part) => !/^[A-Za-z0-9._~+-]+$/.test(part))) {
    throw new Error("This address does not name a repository.");
  }
  if (host === "github.com" && parts.length !== 2) {
    throw new Error("Use the repository's own address, such as https://github.com/owner/repo.");
  }
  // GitHub ignores case, so two spellings are one source.
  return `https://${host}${host === "github.com" ? path.toLowerCase() : path}`;
}

/** `owner/repo`, or host and path elsewhere. */
export const skillSourceLabel = (url: string): string => url.replace(/^https:\/\/(github\.com\/)?/, "");

export interface SourceSkill {
  /** The skill's folder in the repository; empty for the repository itself. */
  path: string;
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

export function sourceSkill(url: string, path: string, manifest: string): SourceSkill {
  const folder = (path || url).split("/").at(-1);
  // The frontmatter alone: the expressions that read it take quadratic time over many `---` lines.
  const end = /^---\r?\n/.test(manifest) ? manifest.indexOf("\n---", 3) : 0;
  const head = end === -1 ? "" : manifest.slice(0, end);
  const name = [frontmatterName(head, ""), folder].find(usableName) ?? null;
  return { path, name, description: plainLine(frontmatterDescription(head) ?? "") };
}

/** The source with these skills seen. What the repository no longer holds is dropped, so it is new if it returns. */
export function withSeen(source: SkillSource, listed: readonly string[], opened: readonly string[]): SkillSource {
  const seen = new Set([...source.seen, ...opened]);
  return { ...source, seen: listed.filter((path) => seen.has(path)) };
}

export const isNewSkill = (source: SkillSource, path: string): boolean => !source.seen.includes(path);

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
