// Writes verified kit skills into one harness.yaml and the chosen tools' skill folders, all
// or nothing (specs/marketplace-kit/design.md, "Writing safely"). Node only.
import { lstat, readdir, readFile, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import { TARGETS } from "../adapters/target-metadata.js";
import { resolveExtends } from "../compile/extends.js";
import { directSkillActions, projectSkillDir } from "../compile/skills.js";
import { NodeFsProvider } from "../fs-node.js";
import { parseHarness } from "../parser/parse-harness.js";
import { evaluatePolicy } from "../portability/layers.js";
import { LEGACY_PERSONAL_PROFILE_PATH, PERSONAL_PROFILE_PATH } from "../portability/profile-path.js";
import type { HarnessResource } from "../portability/types.js";
import { applyFileTransaction } from "../portability/transaction.js";
import type { TransactionFileChange, TransactionResult, TransactionRootId } from "../portability/types.js";
import { validateHarness } from "../schema/validate.js";
import type { HarnessConfig, HarnessPolicy, SurfaceId } from "../types.js";
import type { KitSkill } from "./prepare.js";

export type KitScope = "project" | "personal";

export interface KitContext {
  scope: KitScope;
  /** The project directory; unused for personal scope. */
  cwd: string;
  home: string;
  targets: SurfaceId[];
}

export interface KitConflict {
  name: string;
  /** What adding the skill would replace. */
  replaces: string[];
}

export interface KitPlan {
  changes: TransactionFileChange[];
  /** Absolute path of the harness.yaml that gets the entries. */
  profilePath: string;
  /** Skill folders written, relative to the project or the home directory. */
  folders: string[];
  /** Chosen tools that take no skill files here. */
  skipped: SurfaceId[];
}

function profileRoot(context: KitContext): { id: TransactionRootId; directory: string; file: string } {
  return context.scope === "project"
    ? { id: "project", directory: context.cwd, file: "harness.yaml" }
    : { id: "home", directory: context.home, file: PERSONAL_PROFILE_PATH };
}

function skillsDirFor(scope: KitScope): (target: SurfaceId) => string | null {
  if (scope === "project") return projectSkillDir;
  return (target) => {
    if (projectSkillDir(target) === null) return null;
    return TARGETS.find((candidate) => candidate.id === target)?.globalSkillsDir || null;
  };
}

/** A file's text, or null when absent. Refuses what could not be put back byte for byte. */
async function readExisting(path: string): Promise<string | null> {
  let bytes: Buffer;
  try {
    if (!(await lstat(path)).isFile()) throw new Error(`${path} is not a regular file`);
    bytes = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${path} is not a text file, so it cannot be replaced safely`);
  }
}

/** Every file under `directory`, relative to it. A link anywhere inside is refused. */
async function listFiles(directory: string, prefix = ""): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(join(directory, prefix), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const out: string[] = [];
  for (const entry of entries) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listFiles(directory, path)));
    else if (entry.isFile()) out.push(path);
    else throw new Error(`${join(directory, path)} is a link, so the folder cannot be replaced safely`);
  }
  return out;
}

/** The changes that make `folder` hold exactly `files`. Unchanged files are left alone. */
async function syncFolder(
  root: TransactionRootId,
  base: string,
  folder: string,
  files: Map<string, string>,
): Promise<{ changes: TransactionFileChange[]; existed: boolean }> {
  const present = await listFiles(join(base, folder));
  const changes: TransactionFileChange[] = [];
  for (const path of new Set([...present, ...files.keys()])) {
    const before = await readExisting(join(base, folder, path));
    const after = files.get(path) ?? null;
    if (before !== after) changes.push({ root, path: `${folder}/${path}`, before, after });
  }
  return { changes, existed: present.length > 0 };
}

/** The compiled folders of one skill, one per distinct directory among the targets. */
function compiledFolders(skill: KitSkill, context: KitContext): Map<string, Map<string, string>> {
  const folders = new Map<string, Map<string, string>>();
  const actions = directSkillActions(skill.name, skill.files, context.targets, { joinPath: join }, skillsDirFor(context.scope));
  for (const action of actions) {
    const directory = skillsDirFor(context.scope)(action.platform as SurfaceId)!;
    const folder = join(directory, skill.name);
    const files = folders.get(folder) ?? new Map<string, string>();
    files.set(action.path.slice(folder.length + 1), action.content);
    folders.set(folder, files);
  }
  return folders;
}

interface Profile {
  text: string | null;
  policies: HarnessPolicy[];
}

async function loadConfig(path: string, directory: string): Promise<{ text: string | null; config: HarnessConfig | null }> {
  const text = await readExisting(path);
  if (text === null) return { text, config: null };
  const { config } = parseHarness(text);
  const validation = validateHarness(config);
  if (!validation.valid) {
    throw new Error(`${path} is not valid:\n${validation.errors.map((error) => `  ${error.path}: ${error.message}`).join("\n")}`);
  }
  return { text, config: await resolveExtends(config, new NodeFsProvider(directory), directory) };
}

/** The target file, and the policies that apply to it: its own and the personal profile's. */
async function loadProfile(context: KitContext): Promise<Profile> {
  const root = profileRoot(context);
  // The older personal path is read only while the current one is absent.
  const current = join(context.home, PERSONAL_PROFILE_PATH);
  const older = join(context.home, LEGACY_PERSONAL_PROFILE_PATH);
  const legacy = !(await exists(current)) && (await exists(older));
  // A new file at the current path would take over from the older one and drop what it holds.
  if (context.scope === "personal" && legacy) {
    throw new Error("your personal profile is at ~/.claude/harness.yaml. Move it to ~/.harness/harness.yaml first.");
  }
  const target = await loadConfig(join(root.directory, root.file), root.directory);
  const policies = [target.config?.policy];
  if (context.scope === "project") {
    const personal = legacy ? older : current;
    policies.push((await loadConfig(personal, dirname(personal))).config?.policy);
  }
  return { text: target.text, policies: policies.filter((policy): policy is HarnessPolicy => policy !== undefined) };
}

/** Why policy refuses this skill, or null. A deny rule may name the repo, the folder or the pin. */
function policyRefusal(skill: KitSkill, policies: HarnessPolicy[]): string | null {
  // The commit follows the last "@"; a folder name may hold one too.
  const path = skill.source.slice(0, skill.source.lastIndexOf("@"));
  const forms = [...new Set([skill.source, path, path.split("/").slice(0, 2).join("/")])];
  for (const policy of policies) {
    const results = forms.map((source) =>
      evaluatePolicy(
        { identity: { kind: "skill", source }, revision: { digest: skill.digest } } as HarnessResource,
        policy,
      ),
    );
    const denied = results.flat().find((violation) => violation.rule === "denied-sources");
    if (denied) return denied.detail;
    if (results.every((violations) => violations.some((violation) => violation.rule === "allowed-sources"))) {
      return `source '${path}' is outside the organization allowlist`;
    }
  }
  return null;
}

/** Skills the policy of the target profile refuses, by entry name. */
export async function kitPolicyRefusals(skills: KitSkill[], context: KitContext): Promise<Map<string, string>> {
  const { policies } = await loadProfile(context);
  const refused = new Map<string, string>();
  for (const skill of skills) {
    const reason = policyRefusal(skill, policies);
    if (reason) refused.set(skill.name, reason);
  }
  return refused;
}

function skillEntries(text: string | null): Array<{ name?: unknown; source?: unknown; integrity?: { sha256?: unknown } }> {
  if (text === null) return [];
  const skills = (parseDocument(text).toJS() as { skills?: unknown }).skills;
  return Array.isArray(skills) ? skills : [];
}

/** What adding each skill would replace: a different entry of its name, or a folder that differs. */
export async function findKitConflicts(skills: KitSkill[], context: KitContext): Promise<KitConflict[]> {
  const root = profileRoot(context);
  const entries = skillEntries(await readExisting(join(root.directory, root.file)));
  const conflicts: KitConflict[] = [];
  for (const skill of skills) {
    const replaces: string[] = [];
    const entry = entries.find((candidate) => candidate.name === skill.name);
    if (entry && (entry.source !== skill.source || entry.integrity?.sha256 !== skill.digest)) {
      replaces.push(`the '${skill.name}' entry in ${root.file} (${String(entry.source ?? "no source")})`);
    }
    for (const [folder, files] of compiledFolders(skill, context)) {
      const { changes, existed } = await syncFolder(root.id, root.directory, folder, files);
      if (existed && changes.length > 0) replaces.push(`the folder ${context.scope === "personal" ? "~/" : ""}${folder}`);
    }
    if (replaces.length > 0) conflicts.push({ name: skill.name, replaces });
  }
  return conflicts;
}

/** The harness.yaml text with the skills added or replaced, keeping comments and order. */
function editProfile(text: string | null, skills: KitSkill[], context: KitContext): string {
  const project = basename(context.cwd).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  const name = context.scope === "personal" ? "personal" : project.replace(/-+$/, "") || "project";
  const document = parseDocument(
    text ?? `version: "1"\nmetadata:\n  name: ${JSON.stringify(name)}\n  description: Harness profile\n`,
  );
  let list = document.get("skills", true) as unknown;
  if (!isSeq(list)) {
    document.set("skills", document.createNode([]));
    list = document.get("skills", true);
  }
  if (!isSeq(list)) throw new Error("could not edit the skills list in harness.yaml");
  list.flow = false;
  for (const skill of skills) {
    const entry = { name: skill.name, source: skill.source, integrity: { sha256: skill.digest } };
    const index = list.items.findIndex((item) => {
      const value = isMap(item) ? item.get("name", true) : undefined;
      return isScalar(value) && value.value === skill.name;
    });
    if (index < 0) list.add(document.createNode(entry));
    else list.items[index] = document.createNode(entry);
  }
  const edited = document.toString({ lineWidth: 0 });
  const validation = validateHarness(parseHarness(edited).config);
  if (!validation.valid) {
    throw new Error(`the edited harness.yaml would not be valid: ${validation.errors.map((error) => error.message).join("; ")}`);
  }
  return edited;
}

/**
 * Everything one run would change. Call findKitConflicts first: this replaces whatever the
 * given skills collide with, so pass only the ones the user agreed to.
 */
export async function planKitInstall(skills: KitSkill[], context: KitContext): Promise<KitPlan> {
  const root = profileRoot(context);
  const { text, policies } = await loadProfile(context);
  for (const skill of skills) {
    const reason = policyRefusal(skill, policies);
    if (reason) throw new Error(`${skill.name}: ${reason}`);
  }

  const changes = new Map<string, TransactionFileChange>();
  const add = (change: TransactionFileChange) => changes.set(`${change.root}\u0000${change.path}`, change);
  const folders = new Set<string>();

  for (const skill of skills) {
    // The verified bytes, unchanged, where compile looks for a pinned source.
    const store = `.harness/cache/resources/${skill.digest}/content`;
    const stored = new Map(skill.files.map((file) => [file.path, file.content]));
    (await syncFolder("home", context.home, store, stored)).changes.forEach(add);
    for (const [folder, files] of compiledFolders(skill, context)) {
      folders.add(folder);
      (await syncFolder(root.id, root.directory, folder, files)).changes.forEach(add);
    }
  }

  const edited = editProfile(text, skills, context);
  if (edited !== text) add({ root: root.id, path: root.file, before: text, after: edited });

  const directoryFor = skillsDirFor(context.scope);
  return {
    changes: [...changes.values()],
    profilePath: join(root.directory, root.file),
    folders: [...folders],
    skipped: context.targets.filter((target) => directoryFor(target) === null),
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** Applies a plan; on failure every file is restored and new folders are removed. */
export async function applyKitInstall(
  plan: KitPlan,
  context: KitContext,
  fs: NodeFsProvider = new NodeFsProvider(context.cwd),
  timestamp = new Date().toISOString().replace(/[:.]/g, "-"),
): Promise<TransactionResult> {
  const directories = new Set<string>();
  for (const change of plan.changes) {
    const base = change.root === "home" ? context.home : context.cwd;
    for (let path = dirname(join(base, change.path)); path !== base && path !== dirname(path); path = dirname(path)) {
      if (!(await exists(path))) directories.add(path);
    }
  }
  const removeNew = async () => {
    for (const directory of [...directories].sort((a, b) => b.length - a.length)) {
      await rmdir(directory).catch(() => {});
    }
  };
  try {
    const result = await applyFileTransaction(plan.changes, {
      fs,
      timestamp,
      roots: { project: { absolutePath: context.cwd }, home: { absolutePath: context.home } },
    });
    if (!result.committed) await removeNew();
    return result;
  } catch (error) {
    await removeNew();
    throw error;
  }
}
