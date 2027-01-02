import { parseDocument } from "yaml";
import { parseKitRef } from "../kit/ref.js";
import { isRecord } from "../utils/is-record.js";

/**
 * Which installed skills have a recorded marketplace source, so a newer
 * version can be looked up. Two records are read: a harness.yaml entry pinned
 * by `harness-kit add` (source, commit and digest), and the lock file of the
 * `skills` CLI (source only).
 */
export interface TrackedSkill {
  /** The entry's name, which is also the installed folder's name. */
  name: string;
  /** `gh:owner/repo[/path]`, the marketplace's id. */
  itemId: string;
  from: "harness" | "skills-cli";
  /** The folder digest harness.yaml records. */
  digest?: string;
}

/** Where the `skills` CLI records what it installed for the whole machine. Home-relative. */
export const SKILLS_CLI_LOCK = ".agents/.skill-lock.json";

const COMMIT_PIN = /@[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;

/** The id, if it is one the marketplace could hold. */
function itemId(source: string): string | null {
  const id = `gh:${source}`;
  return parseKitRef(`${id}@${"0".repeat(32)}`) ? id : null;
}

/** Skills a harness.yaml pins to a commit. Text that cannot be parsed tracks nothing. */
export function harnessSkills(text: string): TrackedSkill[] {
  let root: unknown;
  try {
    root = parseDocument(text).toJS();
  } catch {
    return [];
  }
  const skills = isRecord(root) && Array.isArray(root.skills) ? root.skills : [];
  return skills.flatMap((entry): TrackedSkill[] => {
    if (!isRecord(entry) || typeof entry.name !== "string" || typeof entry.source !== "string") return [];
    if (!COMMIT_PIN.test(entry.source)) return [];
    const id = itemId(entry.source.replace(COMMIT_PIN, ""));
    const digest = isRecord(entry.integrity) ? entry.integrity.sha256 : undefined;
    return id ? [{ name: entry.name, itemId: id, from: "harness", ...(typeof digest === "string" && DIGEST.test(digest) ? { digest } : {}) }] : [];
  });
}

/** Skills the `skills` CLI installed from GitHub. */
export function skillsCliSkills(text: string): TrackedSkill[] {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return [];
  }
  const skills = isRecord(root) && isRecord(root.skills) ? root.skills : {};
  return Object.entries(skills).flatMap(([name, entry]): TrackedSkill[] => {
    if (!isRecord(entry) || entry.sourceType !== "github" || typeof entry.source !== "string") return [];
    const path = typeof entry.skillPath === "string" ? entry.skillPath.replace(/(^|\/)SKILL\.md$/, "") : "";
    const id = itemId(path ? `${entry.source}/${path}` : entry.source);
    return id ? [{ name, itemId: id, from: "skills-cli" }] : [];
  });
}

/** Ids safe inside double quotes in any shell, and not readable as an option. Others get no command. */
const PLAIN = /^[A-Za-z0-9._][A-Za-z0-9:/._ -]*$/;

/** The command that installs `digest`, or null when none can be written safely. */
export function updateCommand(skill: TrackedSkill, digest: string, scope: "user" | "project"): string | null {
  if (!PLAIN.test(skill.itemId) || !PLAIN.test(skill.name)) return null;
  if (skill.from === "skills-cli") return `npx skills update "${skill.name}"`;
  return `npx -y @harnessprotocol/cli add "${skill.itemId}@${digest.slice(0, 32)}" ${scope === "project" ? "--project" : "--personal"}`;
}
