import { gzipSync } from "node:zlib";
import tar from "tar-stream";

/**
 * Pack files into a gzipped tarball under one top-level `prefix/` folder, the
 * layout `extractArchive` expects. Deterministic: sorted paths, fixed mtime,
 * mode and owner, so the same files always give the same bytes and a
 * content-addressed key can be written once.
 */
export async function packFiles(files: Array<{ path: string; bytes: Uint8Array }>, prefix = "item"): Promise<Uint8Array> {
  const pack = tar.pack();
  const chunks: Buffer[] = [];
  pack.on("data", (c) => chunks.push(c as Buffer));
  const done = new Promise<void>((resolve, reject) => {
    pack.on("end", () => resolve());
    pack.on("error", reject);
  });
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of sorted) {
    const body = Buffer.from(f.bytes.buffer, f.bytes.byteOffset, f.bytes.byteLength);
    await new Promise<void>((resolve, reject) =>
      pack.entry(
        { name: `${prefix}/${f.path}`, type: "file", size: body.length, mode: 0o644, mtime: new Date(0), uid: 0, gid: 0, uname: "", gname: "" },
        body,
        (err) => (err ? reject(err) : resolve()),
      ),
    );
  }
  pack.finalize();
  await done;
  return new Uint8Array(gzipSync(Buffer.concat(chunks)));
}
