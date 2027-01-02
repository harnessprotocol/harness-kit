import { fileDigest, skillDirectoryDigest } from "@harness-kit/core";
import { extractArchive, INDEX_CAPS, type Caps } from "../archive.js";
import type { BlobStore } from "../blobs.js";
import { scannedPackage, type ItemInstall } from "../install.js";
import type { IndexRepository } from "../repository.js";
import { fetchNpmPackage } from "../sources/npm.js";
import { cleanText } from "../text.js";
import type { Item } from "../types.js";
import { packFiles } from "./pack.js";

/** Packages read in one run, so MCP servers cannot fill the scan queue ahead of plugins and skills. */
export const MCP_PACKAGES_PER_RUN = 100;
/** Failed downloads in a row after which the run stops asking: the registry is down. */
const MAX_ERRORS_IN_A_ROW = 5;
/** The entry names another package or version than the stored scan read. Such a scan is not shown. */
export const PKG_CHANGED = "pkg:changed";
/** The download failed. Tried again once PKG_RETRY_MS has passed, so a few that always fail cannot hold up the rest. */
export const PKG_ERROR = "pkg:error";
export const PKG_RETRY_MS = 86_400_000;

/** Names the package version a scan reads; undefined when there is none. */
export function packageRef(install: ItemInstall | undefined): string | undefined {
  const p = scannedPackage(install);
  return p && `${p.identifier}@${p.version}`;
}

/**
 * Stores the published archive of each listed MCP server's npm package for the scan job, most stars
 * first (SR-23): a server not read yet, or whose entry now names another version. Downloads only:
 * nothing is installed or run, and a server's remote endpoint is never contacted (SR-27).
 *
 * An item's `lastSkip` decides what the API shows: while it is set the item has no current version,
 * so a scan of an earlier package version is never presented as one of this version. It is cleared
 * only after the new version is stored.
 */
export async function readMcpPackages(opts: {
  repo: IndexRepository;
  blobs: BlobStore;
  fetch: typeof fetch;
  at: string;
  signal?: AbortSignal;
  deadlineHit: () => boolean;
  count: (key: string, n?: number) => void;
  limit?: number;
  caps?: Caps;
}): Promise<{ stored: number }> {
  const { repo, at } = opts;
  let stored = 0;
  let errors = 0;
  for (const item of await repo.mcpPackagesToRead(opts.limit ?? MCP_PACKAGES_PER_RUN, new Date(Date.parse(at) - PKG_RETRY_MS).toISOString())) {
    if (opts.deadlineHit()) break;
    const pkg = scannedPackage(item.install);
    if (!pkg) continue;
    const skip = async (reason: string) => {
      const now = await unchanged(repo, item);
      if (now) await repo.upsertItem({ ...now, lastSkip: { reason: cleanText(reason), at } });
    };
    try {
      let files;
      try {
        const got = await fetchNpmPackage(opts.fetch, pkg.identifier, pkg.version, opts.signal);
        errors = 0;
        const read = got.ok ? await extractArchive(got.tgz, opts.caps ?? INDEX_CAPS) : got;
        if (!read.ok) {
          opts.count(`mcp-package:${read.reason.split(":").slice(0, 2).join(":")}`);
          await skip(read.reason);
          continue;
        }
        files = read.files;
      } catch {
        // The run was told to stop: that says nothing about this package.
        if (opts.signal?.aborted) break;
        opts.count("mcp-package:error");
        await skip(PKG_ERROR);
        if (++errors >= MAX_ERRORS_IN_A_ROW) break;
        continue;
      }
      if (await storeVersion(opts, item, files)) stored++;
    } catch {
      opts.count("error:db");
    }
  }
  return { stored };
}

/**
 * The item as it is now, or null when it was unlisted or names another package since the list was
 * read. Downloads take minutes, and writing the earlier copy back would undo an operator's delisting.
 */
async function unchanged(repo: IndexRepository, item: Item): Promise<Item | null> {
  const now = await repo.getItem(item.id);
  return now?.status === "active" && packageRef(now.install) === packageRef(item.install) ? now : null;
}

async function storeVersion(opts: { repo: IndexRepository; blobs: BlobStore; at: string }, item: Item, files: Array<{ path: string; bytes: Uint8Array }>): Promise<boolean> {
  const { repo, blobs, at } = opts;
  // As planItem: the scan job works the digest out again and refuses an archive that differs.
  const digest = skillDirectoryDigest(files.map((f) => ({ path: f.path, digest: fileDigest(f.bytes) })));
  if (!(await unchanged(repo, item))) return false;
  const before = await repo.latestVersion(item.id);
  // Archive and scan job first: a version row never exists without both.
  const archiveKey = `archives/${digest}.tgz`;
  await blobs.putImmutable(archiveKey, await packFiles(files), "application/gzip");
  await repo.enqueueScan(item.id, digest, archiveKey);
  const added = await repo.addVersion({ itemId: item.id, digest, installedDigest: digest, files: files.length, indexedAt: at });
  // The last of these events names the current version, so a return to an earlier one needs it too.
  if (before || !added) await repo.appendEvent({ at, type: "new-version", itemId: item.id, digest });
  const now = await unchanged(repo, item);
  if (!now) return false;
  const { lastSkip: _, ...current } = now;
  await repo.upsertItem(current);
  return true;
}
