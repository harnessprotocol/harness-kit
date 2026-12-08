import { createGunzip } from "node:zlib";
import { Readable, Transform } from "node:stream";
import tar from "tar-stream";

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

export interface ExtractedFile {
  path: string;
  bytes: Uint8Array;
}

export type ExtractResult = { ok: true; files: ExtractedFile[] } | { ok: false; reason: string };

class Reject extends Error {}

/**
 * Extract a gzipped tarball in memory. Never touches disk, never follows links.
 * Stops reading on the first violation.
 */
export async function extractArchive(tgz: Uint8Array, caps: Caps): Promise<ExtractResult> {
  const files: ExtractedFile[] = [];
  const seen = new Set<string>();
  let total = 0;

  // Bounds decompressed output including headers and padding (gzip bombs).
  const rawLimit = caps.maxTotalBytes + (caps.maxFiles + 2) * 2048;
  let raw = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      raw += chunk.length;
      if (raw > rawLimit) cb(new Reject("cap:maxTotalBytes"));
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
      const type = header.type;

      if ((type as string) === "pax-global-header" || (type as string) === "global-header") {
        entry.resume();
        continue;
      }
      if (type !== "file" && type !== "directory") {
        throw new Reject(`${type === "symlink" ? "symlink" : type === "link" ? "hardlink" : `unsupported entry type ${type}`}: ${name}`);
      }
      if (name.includes("\0") || name.includes("\\")) throw new Reject(`unsafe name (NUL or backslash): ${JSON.stringify(name)}`);
      if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) throw new Reject(`absolute path: ${name}`);
      const segs = name.split("/").filter((s) => s !== "");
      if (segs.includes("..")) throw new Reject(`path traversal: ${name}`);

      if (type === "directory") {
        entry.resume();
        continue;
      }

      const rel = segs.slice(1);
      if (rel.length === 0) throw new Reject(`file at archive root: ${name}`);
      if (rel.length > caps.maxDepth) throw new Reject("cap:maxDepth");
      if (files.length + 1 > caps.maxFiles) throw new Reject("cap:maxFiles");
      const size = header.size ?? 0;
      if (size > caps.maxFileBytes) throw new Reject("cap:maxFileBytes");
      if (total + size > caps.maxTotalBytes) throw new Reject("cap:maxTotalBytes");
      const path = rel.join("/");
      if (seen.has(path)) throw new Reject(`duplicate path: ${name}`);
      seen.add(path);

      const chunks: Buffer[] = [];
      let n = 0;
      for await (const chunk of entry as AsyncIterable<Buffer>) {
        n += chunk.length;
        if (n > caps.maxFileBytes) throw new Reject("cap:maxFileBytes");
        chunks.push(chunk);
      }
      total += n;
      files.push({ path, bytes: new Uint8Array(Buffer.concat(chunks)) });
    }
    if (streamError) throw streamError;
    return { ok: true, files };
  } catch (e) {
    const err = streamError ?? e;
    if (err instanceof Reject) return { ok: false, reason: err.message };
    return { ok: false, reason: `invalid archive: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    destroyAll();
  }
}
