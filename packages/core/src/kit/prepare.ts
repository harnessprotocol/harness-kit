// Turns kit references into verified skill files held in memory. Nothing here writes: an item
// comes out only when its signed record, the blocklist and the downloaded bytes all agree
// (specs/marketplace-kit/design.md, "Fetch and pin"). Node only.
import { ArchiveFs } from "../index-records/archive-fs.js";
import { DEFAULT_CAPS, extractRepoArchive, type ExtractedFile, type RepoExtract } from "../index-records/archive.js";
import { itemFacts, type ItemFacts } from "../index-records/facts.js";
import type { SignedVersionRecord } from "../index-records/records.js";
import { checkIndexedVersion, type TrustFailure } from "../index-records/verify.js";
import { fileDigest, skillDirectoryDigest } from "../import/read-skills.js";
import type { DirectSkillFile } from "../compile/skills.js";
import { validateSkillName } from "../schema/validate.js";
import { scanDirectory } from "../security/scanner.js";
import type { KitRef } from "./ref.js";

export const DEFAULT_INDEX_URL = "https://index-api-4w223y4jzq-uc.a.run.app";

/** Compressed repo download limit; the crawler's limits apply after unpacking. */
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 120_000;

const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const COMMIT = /^[0-9a-f]{40}$/;

export interface KitSkill {
  ref: KitRef;
  /** The `harness.yaml` entry name and the folder it compiles to. */
  name: string;
  /** `owner/repo[/path]@commit`. */
  source: string;
  /** The full signed folder digest. */
  digest: string;
  record: SignedVersionRecord;
  files: DirectSkillFile[];
  /** Recomputed from the downloaded bytes. */
  facts: ItemFacts;
  /** Critical findings of a rescan of the downloaded bytes. */
  critical: string[];
}

export type KitResult = { ok: true; skill: KitSkill } | { ok: false; ref: KitRef; reason: string };

export interface PrepareOptions {
  indexUrl?: string;
  fetch?: typeof fetch;
  keys?: Readonly<Record<string, string>>;
  now?: number;
}

/** A refusal whose message is shown to the user. */
class Refused extends Error {}

const TRUST_REASON: Record<TrustFailure, string> = {
  "bad-request": "the reference is not valid",
  "version-unverified": "the index's record of this version is not signed by a key this release knows",
  "wrong-item": "the signed record names a different item",
  "wrong-version": "the signed record is for a different version",
  "blocklist-unverified": "the blocklist could not be verified",
  "blocklist-expired": "the blocklist is out of date",
  blocked: "this item is on the blocklist",
};

async function readCapped(response: Response, max: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > max) throw new Refused("the download is larger than allowed");
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** The slug of the item's folder, or of the repo for an item at its root. */
function entryName(repo: string, path: string): string {
  const folder = (path || repo).split("/").pop()!;
  return folder.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-/, "").slice(0, 64).replace(/-$/, "");
}

/** The files under `path`, under the caps and link rule the crawler applies to an item. */
function itemFiles(repo: RepoExtract, path: string): ExtractedFile[] {
  const under = (candidate: string): boolean => path === "" || candidate === path || candidate.startsWith(`${path}/`);
  if (repo.links.some((link) => under(link.path))) throw new Refused("its folder holds a link");
  if (repo.large.some((file) => under(file.path))) throw new Refused("its folder holds a file over 1 MiB");
  const files = repo.files
    .filter((file) => path === "" || file.path.startsWith(`${path}/`))
    .map((file) => ({ path: path === "" ? file.path : file.path.slice(path.length + 1), bytes: file.bytes }));
  const total = files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
  if (
    files.length > DEFAULT_CAPS.maxFiles ||
    total > DEFAULT_CAPS.maxTotalBytes ||
    files.some((file) => file.path.split("/").length > DEFAULT_CAPS.maxDepth)
  ) {
    throw new Refused("its folder is larger than allowed");
  }
  return files;
}

/**
 * The files as text, refusing anything that would not be written back byte for byte: the
 * install path writes text, and an installed folder must keep the signed digest.
 */
function asText(files: ExtractedFile[]): DirectSkillFile[] {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const seen = new Set<string>();
  return files.map((file) => {
    const parts = file.path.split("/");
    // Compile leaves these names out when it reads a pinned folder.
    if (parts.includes(".git") || parts.at(-1) === "capsule.json") throw new Refused(`it holds a reserved file name (${file.path})`);
    // Two names one disk would treat as the same file.
    const folded = file.path.normalize("NFC").toLowerCase();
    if (seen.has(folded)) throw new Refused(`two of its files differ only in letter case (${file.path})`);
    seen.add(folded);
    try {
      return { path: file.path, content: decoder.decode(file.bytes) };
    } catch {
      throw new Refused(`it holds a file that is not text (${file.path}), which cannot be installed yet`);
    }
  });
}

export async function prepareKit(refs: KitRef[], options: PrepareOptions = {}): Promise<KitResult[]> {
  const request = options.fetch ?? fetch;
  const base = (options.indexUrl ?? DEFAULT_INDEX_URL).replace(/\/+$/, "");
  const get = async (url: string): Promise<Response> => {
    try {
      return await request(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new Refused(`could not reach ${new URL(url).host}`);
    }
  };
  const getJson = async (path: string, missing: string): Promise<unknown> => {
    const response = await get(`${base}${path}`);
    if (response.status === 404) throw new Refused(missing);
    if (!response.ok) throw new Refused(`the index answered ${response.status}`);
    try {
      return JSON.parse(new TextDecoder().decode(await readCapped(response, MAX_JSON_BYTES)));
    } catch (error) {
      if (error instanceof Refused) throw error;
      throw new Refused("the index sent an unreadable answer");
    }
  };

  let blocklist: Promise<unknown> | undefined;
  const archives = new Map<string, Promise<RepoExtract>>();
  const archive = (repo: string, commit: string): Promise<RepoExtract> => {
    const key = `${repo}@${commit}`;
    let pending = archives.get(key);
    if (!pending) {
      pending = (async () => {
        const response = await get(`https://codeload.github.com/${repo}/tar.gz/${commit}`);
        if (!response.ok) throw new Refused(`GitHub answered ${response.status} for ${key}`);
        const extracted = await extractRepoArchive(await readCapped(response, MAX_ARCHIVE_BYTES));
        if (!extracted.ok) throw new Refused(`the repository could not be unpacked: ${extracted.reason}`);
        return extracted;
      })();
      archives.set(key, pending);
    }
    return pending;
  };

  const prepare = async (ref: KitRef): Promise<KitSkill> => {
    blocklist ??= getJson("/api/v1/blocklist", "the index has no blocklist");
    const [version, list] = await Promise.all([
      getJson(`/api/v1/items/${encodeURIComponent(ref.itemId)}/versions/${ref.digest}`, "the index has no signed record of this version"),
      blocklist,
    ]);
    const trust = checkIndexedVersion({
      itemId: ref.itemId,
      digest: ref.digest,
      version,
      blocklist: list,
      ...(options.keys ? { keys: options.keys } : {}),
      ...(options.now !== undefined ? { now: options.now } : {}),
    });
    if (!trust.ok) throw new Refused(trust.detail ? `${TRUST_REASON[trust.reason]}: ${trust.detail}` : TRUST_REASON[trust.reason]);

    const record = trust.record;
    if (record.kind !== "skill") throw new Refused(`only skills can be added so far, and this is a ${record.kind}`);
    const { repo, commit } = record;
    const path = record.path ?? "";
    if (
      !repo || !commit || !REPO.test(repo) || !COMMIT.test(commit) ||
      record.itemId !== (path ? `gh:${repo}/${path}` : `gh:${repo}`)
    ) {
      throw new Refused("its signed record does not say where to download it");
    }

    const bytes = itemFiles(await archive(repo, commit), path);
    const digest = skillDirectoryDigest(bytes.map((file) => ({ path: file.path, digest: fileDigest(file.bytes) })));
    if (digest !== record.digest) throw new Refused("the downloaded files do not match the signed digest");
    const files = asText(bytes);
    if (!files.some((file) => file.path === "SKILL.md")) throw new Refused("it has no SKILL.md");
    const name = entryName(repo, path);
    if (!validateSkillName(name)) throw new Refused("no usable entry name can be made from its folder name");

    const memory = new ArchiveFs(bytes);
    const report = await scanDirectory({ dir: memory.root, fs: memory, kind: "skill" });
    return {
      ref,
      name,
      source: `${repo}${path ? `/${path}` : ""}@${commit}`,
      digest,
      record,
      files,
      facts: itemFacts(bytes),
      critical: report.findings.filter((finding) => finding.severity === "critical").map((finding) => finding.message),
    };
  };

  const results: KitResult[] = [];
  const names = new Set<string>();
  for (const ref of refs) {
    try {
      const skill = await prepare(ref);
      // Two different skills from folders of the same name get distinct entries.
      let name = skill.name;
      for (let n = 2; names.has(name); n += 1) name = `${skill.name.slice(0, 61)}-${n}`;
      names.add(name);
      results.push({ ok: true, skill: { ...skill, name } });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      results.push({ ok: false, ref, reason: error.message });
    }
  }
  return results;
}
