// One published npm package archive, from the public registry only. Confirmed 2027-01-02 against
// https://registry.npmjs.org/<name>/<version>: `dist.tarball` is on the same host and
// `dist.integrity` is a base64 sha512 of the archive. Nothing here installs or runs a package.
import { createHash } from "node:crypto";

const REGISTRY = "https://registry.npmjs.org/";
/** Largest archive downloaded. The unpacked files are held to the index's own caps afterwards. */
export const MAX_PACKAGE_BYTES = 64 * 1024 * 1024;
const MAX_METADATA_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

/**
 * `pkg:missing`: npm has no such version (a range or a tag is no version). `pkg:hash`: no sha512 is
 * published, or the archive does not match it. `cap:archive`: over MAX_PACKAGE_BYTES.
 */
export type NpmPackage = { ok: true; tgz: Uint8Array } | { ok: false; reason: "pkg:missing" | "pkg:hash" | "cap:archive" };

/** The body, or null once it passes `max` bytes. */
async function readBytes(res: Response, max: number): Promise<Uint8Array | null> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks, size));
}

/** Throws when the registry does not answer properly: that says nothing about the package, so it is tried again later. */
export async function fetchNpmPackage(fetchFn: typeof globalThis.fetch, name: string, version: string, signal?: AbortSignal, maxBytes = MAX_PACKAGE_BYTES): Promise<NpmPackage> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const get = async (url: string): Promise<Response | null> => {
    const res = await fetchFn(url, { redirect: "error", signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
    if (res.ok) return res;
    await res.body?.cancel().catch(() => {});
    if (res.status === 404 || res.status === 405) return null;
    throw new Error(`npm returned ${res.status}`);
  };
  const meta = await get(`${REGISTRY}${name.replace("/", "%2f")}/${encodeURIComponent(version)}`);
  if (!meta) return { ok: false, reason: "pkg:missing" };
  const raw = await readBytes(meta, MAX_METADATA_BYTES);
  if (!raw) throw new Error("npm metadata is too large");
  const doc = JSON.parse(new TextDecoder().decode(raw)) as { name?: unknown; version?: unknown; dist?: { tarball?: unknown; integrity?: unknown } } | null;
  // npm answers a range or a tag with the version it stands for today; the entry named no fixed one.
  if (doc?.name !== name || doc.version !== version) return { ok: false, reason: "pkg:missing" };
  const { tarball, integrity } = doc.dist ?? {};
  const wanted = typeof integrity === "string" ? integrity.split(/\s+/).find((h) => h.startsWith("sha512-")) : undefined;
  if (!wanted) return { ok: false, reason: "pkg:hash" };
  if (typeof tarball !== "string" || !tarball.startsWith(REGISTRY)) throw new Error("npm archive is on another host");
  const res = await get(tarball);
  if (!res) return { ok: false, reason: "pkg:missing" };
  const tgz = await readBytes(res, maxBytes);
  if (!tgz) return { ok: false, reason: "cap:archive" };
  if (`sha512-${createHash("sha512").update(tgz).digest("base64")}` !== wanted) return { ok: false, reason: "pkg:hash" };
  return { ok: true, tgz };
}
