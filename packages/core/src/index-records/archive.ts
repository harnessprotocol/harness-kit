import { createGunzip } from "node:zlib";
import { Readable, Transform } from "node:stream";
import tar from "tar-stream";

/** Per-item caps. DEFAULT_CAPS bounds a skill the CLI installs; the index service sets larger ones. */
export interface Caps {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxDepth: number;
}

export const DEFAULT_CAPS: Caps = {
  maxFiles: 1000,
  maxFileBytes: 1048576,
  maxTotalBytes: 10485760,
  maxDepth: 15,
};

/**
 * Repo-level bounds: generous, because a repo holds far more than its items
 * (demo media, unrelated folders). Breaching one skips the whole repo; per-item
 * caps are applied later, item by item.
 */
export interface RepoBounds {
  maxFiles: number;
  /** Decompressed bytes across the whole archive. */
  maxTotalBytes: number;
  maxDepth: number;
  /** Files above this size are recorded as present (path and size) without their bytes. */
  keepFileBytes: number;
  /** Lenient only: a repo whose kept file bytes would exceed this is rejected (`cap:repoKeptBytes`), bounding memory. */
  keepTotalBytes: number;
}

export const DEFAULT_REPO_BOUNDS: RepoBounds = {
  maxFiles: 20000,
  maxTotalBytes: 256 * 1024 * 1024,
  maxDepth: 30,
  keepFileBytes: DEFAULT_CAPS.maxFileBytes,
  keepTotalBytes: 64 * 1024 * 1024,
};

export interface ExtractedFile {
  path: string;
  bytes: Uint8Array;
}

export type ExtractResult = { ok: true; files: ExtractedFile[] } | { ok: false; reason: string };

export interface RepoExtract {
  ok: true;
  /** Files kept with their bytes (each at most `keepFileBytes`). */
  files: ExtractedFile[];
  /** Files present but not kept, because they are larger than `keepFileBytes`. */
  large: Array<{ path: string; size: number }>;
  /** Symlink and hardlink entries; never followed, never kept. */
  links: Array<{ path: string; type: "symlink" | "hardlink" }>;
  /** Files of at most `keepFileBytes` the caller's `keep` turned down: path and size, no bytes. */
  unread?: Array<{ path: string; size: number }>;
}

export type RepoExtractResult = RepoExtract | { ok: false; reason: string };

class Reject extends Error {}

interface WalkOptions {
  maxFiles: number;
  maxTotalBytes: number;
  maxDepth: number;
  /** Strict: reject on a link or an oversized file. Lenient: record them. */
  strict: boolean;
  /** Strict: largest file allowed. Lenient: largest file whose bytes are kept. */
  maxFileBytes: number;
  /** Lenient: most bytes held in memory; beyond it the repo is rejected. */
  keepTotalBytes?: number;
  /** Lenient: which files' bytes to hold. All of them when absent. */
  keep?: (path: string) => boolean;
  reasons: { files: string; total: string; depth: string };
}

async function walk(tgz: Uint8Array, o: WalkOptions): Promise<RepoExtractResult> {
  const files: ExtractedFile[] = [];
  const large: RepoExtract["large"] = [];
  const links: RepoExtract["links"] = [];
  const unread: NonNullable<RepoExtract["unread"]> = [];
  const seen = new Set<string>();
  let prefix: string | undefined;
  let entries = 0;
  let total = 0;
  let kept = 0;

  // Bounds decompressed output including headers and padding (gzip bombs).
  const rawLimit = o.maxTotalBytes + (o.maxFiles + 2) * 2048;
  let raw = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      raw += chunk.length;
      if (raw > rawLimit) cb(new Reject(o.reasons.total));
      else cb(null, chunk);
    },
  });

  const gunzip = createGunzip();
  const extract = tar.extract();
  const src = Readable.from([Buffer.from(tgz.buffer, tgz.byteOffset, tgz.byteLength)]);
  const streams = [src, gunzip, counter, extract];
  const destroyAll = () => streams.forEach((s) => s.destroy());
  let streamError: unknown;
  for (const s of [src, gunzip, counter]) {
    s.on("error", (e) => {
      streamError ??= e;
      extract.destroy(e);
    });
  }
  src.pipe(gunzip).pipe(counter).pipe(extract);

  try {
    for await (const entry of extract) {
      const { header } = entry;
      const name = header.name;
      const type = header.type as string;

      if (type === "pax-global-header" || type === "global-header") {
        entry.resume();
        continue;
      }
      const isLink = type === "symlink" || type === "link";
      if (type !== "file" && type !== "directory" && !isLink) throw new Reject(`unsupported entry type ${type}: ${name}`);
      if (o.strict && isLink) throw new Reject(`${type === "symlink" ? "symlink" : "hardlink"}: ${name}`);
      // Structural checks reject the whole archive in either mode.
      if (name.includes("\0") || name.includes("\\")) throw new Reject(`unsafe name (NUL or backslash): ${JSON.stringify(name)}`);
      if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) throw new Reject(`absolute path: ${name}`);
      const segs = name.split("/").filter((s) => s !== "");
      if (segs.includes("..")) throw new Reject(`path traversal: ${name}`);
      if (segs.length === 0) throw new Reject(`empty name: ${JSON.stringify(name)}`);
      prefix ??= segs[0];
      if (segs[0] !== prefix) throw new Reject(`entry outside the archive prefix: ${name}`);

      if (type === "directory") {
        entry.resume();
        continue;
      }

      const rel = segs.slice(1);
      if (rel.length === 0) throw new Reject(`file at archive root: ${name}`);
      if (rel.length > o.maxDepth) throw new Reject(o.reasons.depth);
      if (++entries > o.maxFiles) throw new Reject(o.reasons.files);
      const path = rel.join("/");
      if (seen.has(path)) throw new Reject(`duplicate path: ${name}`);
      seen.add(path);

      if (isLink) {
        links.push({ path, type: type === "symlink" ? "symlink" : "hardlink" });
        entry.resume();
        continue;
      }

      const size = header.size ?? 0;
      if (size <= o.maxFileBytes && o.keep && !o.keep(path)) {
        if (total + size > o.maxTotalBytes) throw new Reject(o.reasons.total);
        total += size;
        unread.push({ path, size });
        entry.resume();
        continue;
      }
      // Dropping a kept file silently would hide items and mark indexed ones missing, so the repo is rejected.
      if (o.keepTotalBytes !== undefined && kept + size > o.keepTotalBytes && size <= o.maxFileBytes) throw new Reject("cap:repoKeptBytes");
      if (size > o.maxFileBytes) {
        if (o.strict) throw new Reject("cap:maxFileBytes");
        // Present but not kept. Its bytes still count against the total.
        if (total + size > o.maxTotalBytes) throw new Reject(o.reasons.total);
        total += size;
        large.push({ path, size });
        entry.resume();
        continue;
      }
      if (total + size > o.maxTotalBytes) throw new Reject(o.reasons.total);

      const chunks: Buffer[] = [];
      let n = 0;
      for await (const chunk of entry as AsyncIterable<Buffer>) {
        n += chunk.length;
        if (n > o.maxFileBytes) throw new Reject("cap:maxFileBytes");
        chunks.push(chunk);
      }
      total += n;
      kept += n;
      files.push({ path, bytes: new Uint8Array(Buffer.concat(chunks)) });
    }
    if (streamError) throw streamError;
    return { ok: true, files, large, links, ...(o.keep ? { unread } : {}) };
  } catch (e) {
    const err = streamError ?? e;
    if (err instanceof Reject) return { ok: false, reason: err.message };
    return { ok: false, reason: `invalid archive: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    destroyAll();
  }
}

/**
 * Extract a gzipped tarball in memory, strictly: any link, any cap breach, any
 * unsafe or out-of-prefix name rejects it. Never touches disk, never follows links.
 * Used for one item's packed archive (the scan job).
 */
export async function extractArchive(tgz: Uint8Array, caps: Caps): Promise<ExtractResult> {
  const r = await walk(tgz, {
    ...caps,
    strict: true,
    reasons: { files: "cap:maxFiles", total: "cap:maxTotalBytes", depth: "cap:maxDepth" },
  });
  return r.ok ? { ok: true, files: r.files } : r;
}

/**
 * Extract a whole repo's tarball within repo-level bounds. Links and large files
 * are recorded, not fatal: per-item caps decide which items they disqualify.
 * Unsafe names, duplicates and entries outside the single top-level prefix still
 * reject the repo. With `keep`, only the files it accepts hold memory; the rest are listed in `unread`.
 */
export async function extractRepoArchive(tgz: Uint8Array, bounds: RepoBounds = DEFAULT_REPO_BOUNDS, keep?: (path: string) => boolean): Promise<RepoExtractResult> {
  return walk(tgz, {
    maxFiles: bounds.maxFiles,
    maxTotalBytes: bounds.maxTotalBytes,
    maxDepth: bounds.maxDepth,
    maxFileBytes: bounds.keepFileBytes,
    keepTotalBytes: bounds.keepTotalBytes,
    strict: false,
    ...(keep ? { keep } : {}),
    reasons: { files: "cap:repoFiles", total: "cap:repoBytes", depth: "cap:repoDepth" },
  });
}
