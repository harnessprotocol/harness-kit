import { skillDirectoryDigest, fileDigest } from "../import/read-skills.js";
import type { BlocklistPayload } from "../index-records/records.js";
import type { TrustFailure } from "../index-records/trust.js";
import { checkIndexedVersionWeb } from "../index-records/verify-web.js";
import type { InstalledFolder } from "../security/installed.js";
import { isRecord } from "../utils/is-record.js";
import type { TrackedSkill } from "./tracked.js";

/**
 * Looks up newer versions of a skill in the marketplace index, and fetches one
 * to compare. Browser-safe: the desktop runs it in its webview.
 */

export interface SkillVersion {
  digest: string;
  commit: string;
  indexedAt: string;
  blocked: boolean;
}

export type UpdateState =
  /** The copy is the newest version. */
  | "current"
  /** The copy is an older version the index knows. */
  | "update"
  /** The copy matches no version: it was edited, or is older than the index's records. */
  | "different"
  /** The source is not in the marketplace index. */
  | "unlisted";

export interface SkillUpdate {
  state: UpdateState;
  /** Newest first. Empty when unlisted. */
  versions: SkillVersion[];
  latest?: SkillVersion;
  /** The version the copy came from, when known. */
  installed?: SkillVersion;
  /** The copy differs from the version it is recorded as. */
  edited?: true;
}

export interface IndexOptions {
  indexUrl: string;
  fetch?: typeof fetch;
  keys?: Readonly<Record<string, string>>;
  now?: number;
  signal?: AbortSignal;
}

/** An error whose message is written for the user. */
export class UpdateError extends Error {}

const MAX_FILES = 300;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const FETCHES = 6;
const TIMEOUT_MS = 30_000;
const DIGEST = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;

async function request(url: string, options: IndexOptions): Promise<Response> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    return await (options.fetch ?? fetch)(url, {
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
  } catch (error) {
    options.signal?.throwIfAborted();
    throw new UpdateError(`Could not reach ${new URL(url).host}.`, { cause: error });
  }
}

async function indexJson(path: string, options: IndexOptions): Promise<unknown> {
  const response = await request(`${options.indexUrl}/api/v1${path}`, options);
  if (response.status === 404) return null;
  if (!response.ok) throw new UpdateError(`The marketplace answered ${response.status}.`);
  try {
    return await response.json();
  } catch (error) {
    throw new UpdateError("The marketplace sent an unreadable answer.", { cause: error });
  }
}

/** The digest of an installed folder, or null when a file was not read exactly. */
export function installedDigest(folder: InstalledFolder): string | null {
  if (folder.unlisted > 0) return null;
  const files: Array<{ path: string; digest: string }> = [];
  for (const file of folder.files) {
    const bytes = file.text === undefined ? null : new TextEncoder().encode(file.text);
    // Text that was not UTF-8 came back with replacement characters, at another length.
    if (file.symlink || !bytes || bytes.length !== file.size) return null;
    files.push({ path: file.path, digest: fileDigest(bytes) });
  }
  return files.length > 0 ? skillDirectoryDigest(files) : null;
}

/** How one installed copy compares with what the marketplace has. `copyDigest` is null when unknown. */
export async function checkSkillUpdate(skill: TrackedSkill, copyDigest: string | null, options: IndexOptions): Promise<SkillUpdate> {
  const answer = await indexJson(`/items/${encodeURIComponent(skill.itemId)}/versions`, options);
  const rows = isRecord(answer) && Array.isArray(answer.versions) ? answer.versions : [];
  const versions = rows
    .filter(
      (row): row is SkillVersion & { current?: boolean; installedDigest?: string } =>
        isRecord(row) && DIGEST.test(String(row.digest)) && COMMIT.test(String(row.commit)) && !Number.isNaN(Date.parse(String(row.indexedAt))),
    )
    .sort((a, b) => Number(b.current === true) - Number(a.current === true) || Date.parse(b.indexedAt) - Date.parse(a.indexedAt));
  const [latest] = versions;
  if (!latest?.current) return { state: "unlisted", versions: [] };
  const known = (digest: string | null | undefined) =>
    digest ? versions.find((v) => v.digest === digest || v.installedDigest === digest) : undefined;
  const plain = ({ digest, commit, indexedAt, blocked }: SkillVersion): SkillVersion => ({ digest, commit, indexedAt, blocked: blocked === true });

  const copy = known(copyDigest);
  const installed = copy ?? known(skill.digest);
  return {
    state: !installed ? "different" : installed === latest ? "current" : "update",
    versions: versions.map(plain),
    latest: plain(latest),
    ...(installed ? { installed: plain(installed) } : {}),
    ...(!copy && installed && copyDigest !== null ? { edited: true as const } : {}),
  };
}

const TRUST_REASON: Record<TrustFailure, string> = {
  "bad-request": "This version's reference is not valid.",
  "version-unverified": "The record of this version is not signed by a key this app knows.",
  "wrong-item": "The signed record names a different skill.",
  "wrong-version": "The signed record is for a different version.",
  "blocklist-unverified": "The marketplace's blocklist could not be verified.",
  "blocklist-expired": "The marketplace's blocklist is out of date.",
  blocked: "This version is on the marketplace's blocklist.",
};

/** A version's files by path. Null content: not text. */
export type SkillFiles = ReadonlyMap<string, string | null>;

/**
 * Fetch one version from GitHub and check it: the signed record names it, the
 * blocklist does not, and the bytes match the signed digest.
 */
export async function fetchSkillVersion(itemId: string, digest: string, options: IndexOptions): Promise<SkillFiles> {
  const [version, blocklist] = await Promise.all([
    indexJson(`/items/${encodeURIComponent(itemId)}/versions/${digest}`, options),
    indexJson("/blocklist", options) as Promise<{ record: BlocklistPayload } | null>,
  ]);
  const trust = await checkIndexedVersionWeb({
    itemId,
    digest,
    version,
    blocklist,
    ...(options.keys ? { keys: options.keys } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  if (!trust.ok) throw new UpdateError(`${TRUST_REASON[trust.reason]}${trust.detail ? ` ${trust.detail}` : ""}`);
  const { repo = "", commit = "", path = "", kind } = trust.record;
  if (kind !== "skill" || !REPO.test(repo) || !COMMIT.test(commit) || itemId !== (path ? `gh:${repo}/${path}` : `gh:${repo}`)) {
    throw new UpdateError("The signed record does not say where the files are.");
  }

  const encoded = (value: string) => value.split("/").map(encodeURIComponent).join("/");
  const listing = await request(
    `https://api.github.com/repos/${repo}/git/trees/${commit}${path ? `:${encodeURIComponent(path)}` : ""}?recursive=1`,
    options,
  );
  if (listing.status === 403 || listing.status === 429) {
    throw new UpdateError("GitHub limits how often this can be asked. Try again in an hour.");
  }
  if (!listing.ok) throw new UpdateError(`GitHub answered ${listing.status} for this version.`);
  const tree: unknown = await listing.json().catch(() => null);
  const entries = isRecord(tree) && tree.truncated === false && Array.isArray(tree.tree) ? tree.tree.filter(isRecord) : [];
  const blobs = entries.filter((entry) => entry.type !== "tree");
  const size = blobs.reduce((sum, blob) => sum + (typeof blob.size === "number" ? blob.size : Infinity), 0);
  if (blobs.length === 0 || blobs.length > MAX_FILES || size > MAX_TOTAL_BYTES) {
    throw new UpdateError("This version is too large to compare here.");
  }
  if (blobs.some((blob) => blob.type !== "blob" || blob.mode === "120000")) throw new UpdateError("This version holds a link, so it cannot be compared here.");

  const paths = blobs.map((blob) => String(blob.path));
  const files = new Map<string, Uint8Array>();
  let next = 0;
  const worker = async () => {
    while (next < paths.length) {
      const file = paths[next++]!;
      const response = await request(
        `https://raw.githubusercontent.com/${repo}/${commit}/${path ? `${encoded(path)}/` : ""}${encoded(file)}`,
        options,
      );
      if (!response.ok) throw new UpdateError(`GitHub answered ${response.status} for ${file}.`);
      files.set(file, new Uint8Array(await response.arrayBuffer()));
    }
  };
  await Promise.all(Array.from({ length: FETCHES }, worker));
  if (skillDirectoryDigest([...files].map(([file, bytes]) => ({ path: file, digest: fileDigest(bytes) }))) !== trust.record.digest) {
    throw new UpdateError("The files on GitHub do not match the signed version.");
  }
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  return new Map(
    [...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([file, bytes]) => {
      try {
        return [file, decoder.decode(bytes)];
      } catch {
        return [file, null];
      }
    }),
  );
}
