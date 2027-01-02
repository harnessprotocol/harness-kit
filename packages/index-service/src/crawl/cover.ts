// Which picture of an item we may copy. We keep a copy only of an image file that is inside a
// repo whose license we accept (src/licenses.ts, checked by the caller), with the license text
// that covers it. A README is third-party text: nothing outside the repo is ever fetched, and
// GitHub attachments are not repo files, so the repo's license may not cover them.
import { posix } from "node:path";
import sharp from "sharp";
import type { ExtractedFile, RepoExtract } from "../archive.js";

/** Smaller than MIN_BYTES is an icon or a badge; README.md promises nothing over MAX_BYTES is copied. */
const MIN_BYTES = 8 * 1024;
const MAX_BYTES = 1024 * 1024;
/** How much of a README is searched, and how many images in it are looked at. */
const MAX_README_CHARS = 100_000;
const MAX_REFS = 20;
/** Longest license plus notice text kept beside a copy. */
const MAX_LICENSE_BYTES = 200 * 1024;

/** The stored copy fits in this box. */
const MAX_WIDTH = 800;
const MAX_HEIGHT = 800;
/** Under this the site would not show it (website lib/index-api/cover.ts). */
const MIN_WIDTH = 320;
const MIN_HEIGHT = 120;
/** A small file can decode to a huge bitmap; refuse before it does. */
const MAX_PIXELS = 40_000_000;

// Markdown `![alt](url)` or an HTML `<img src>`, in the order they appear. Every repeat is
// bounded, so a hostile README cannot make the search backtrack without end.
const IMAGE = /!\[[^\]]{0,300}\]\(\s{0,10}<?([^)\s>]{1,500})|<img\b[^>]{0,500}?\ssrc\s{0,10}=\s{0,10}["']([^"'>]{1,500})/gi;
const SAME_REPO = [
  /^https:\/\/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\/(?:refs\/(?:heads|tags)\/)?[^/]+\/(.+)$/i,
  /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:blob|raw)\/[^/]+\/(.+)$/i,
];
const PICTURE = /\.(png|jpe?g|webp)$/i;
export const LICENSE_FILE = /^(licen[sc]e|copying|unlicense)([-_.].*)?$/i;
export const NOTICE_FILE = /^notice([-_.].*)?$/i;
/** Root license files that mean the whole repo, alone or as a choice. Any other (`LICENSE-ASSETS`) splits it. */
const WHOLE_REPO_LICENSE = /^(licen[sc]e|copying|unlicense)([-_.](mit|apache|apache-2\.0|bsd))?(\.(md|txt|rst))?$/i;
/** The REUSE convention: licenses are set per path, which we do not read. */
const PER_PATH_LICENSING = /(^|\/)(reuse\.toml$|\.reuse\/dep5$|licenses\/)/i;

export interface CoverSource {
  /** Repo path of the image. */
  path: string;
  bytes: Uint8Array;
  /** The repo's license file, with its NOTICE when it has one. */
  licenseText: string;
}

function decoded(s: string): string | undefined {
  try {
    return decodeURIComponent(s);
  } catch {
    return undefined;
  }
}

/** The repo path a README image points at, or undefined when it is not inside this repo. */
function repoPath(ref: string, repo: string, readmeDir: string): string | undefined {
  let fromRoot: string | undefined;
  for (const pattern of SAME_REPO) {
    const m = pattern.exec(ref);
    if (m && m[1].toLowerCase() === repo.toLowerCase()) fromRoot = m[2];
  }
  if (fromRoot === undefined) {
    if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(ref)) return undefined;
    // GitHub reads a leading slash as the repo root.
    if (ref.startsWith("/")) fromRoot = ref.slice(1);
  }
  const raw = decoded((fromRoot ?? ref).split(/[?#]/)[0]);
  if (raw === undefined) return undefined;
  const path = fromRoot !== undefined ? posix.normalize(raw) : posix.join(readmeDir, raw);
  return path.startsWith("../") || path.startsWith("/") ? undefined : path;
}

/**
 * Whether the repo's license may not be the one that covers `path`: a folder above it or above
 * the item has its own, a `.license` file sits beside it, or the repo licenses parts
 * separately. We cannot tell what those allow, so we copy nothing. `all` includes links and
 * files too large to keep.
 */
function separatelyLicensed(path: string, root: string, all: string[]): boolean {
  const own = new Set<string>();
  for (const from of [posix.dirname(path), root || "."]) {
    for (let dir = from; dir !== "."; dir = posix.dirname(dir)) own.add(dir);
  }
  return all.some((p) => {
    if (p === `${path}.license` || PER_PATH_LICENSING.test(p)) return true;
    if (!LICENSE_FILE.test(posix.basename(p))) return false;
    return p.includes("/") ? own.has(posix.dirname(p)) : !WHOLE_REPO_LICENSE.test(p);
  });
}

function licenseTextOf(files: ExtractedFile[]): string | undefined {
  const root = files.filter((f) => !f.path.includes("/")).sort((a, b) => (a.path < b.path ? -1 : 1));
  const licenses = root.filter((f) => LICENSE_FILE.test(f.path));
  if (licenses.length === 0) return undefined;
  const all = [...licenses, ...root.filter((f) => NOTICE_FILE.test(f.path))];
  if (all.reduce((n, f) => n + f.bytes.byteLength, 0) > MAX_LICENSE_BYTES) return undefined;
  return all.map((f) => `=== ${f.path} ===\n\n${new TextDecoder("utf-8").decode(f.bytes)}`).join("\n\n");
}

/** The repo pictures the README of the item at `root` shows, in the order it shows them. */
function readmeImages(files: ExtractedFile[], repo: string, root: string): string[] {
  const readmePath = (root === "" ? "readme.md" : `${root}/readme.md`).toLowerCase();
  const readme = files.find((f) => f.path.toLowerCase() === readmePath);
  if (!readme) return [];
  const text = new TextDecoder("utf-8").decode(readme.bytes).slice(0, MAX_README_CHARS);
  const paths: string[] = [];
  let seen = 0;
  for (const m of text.matchAll(IMAGE)) {
    if (++seen > MAX_REFS) break;
    const path = repoPath((m[1] ?? m[2]).trim(), repo, posix.dirname(readme.path));
    if (path !== undefined && PICTURE.test(path)) paths.push(path);
  }
  return paths;
}

/**
 * The README image of the item at `root` that may be copied: the first one large enough and not
 * licensed apart. `all` is every path in the repo; `sizeOf` is undefined for a file not held.
 */
export function coverPath(files: ExtractedFile[], sizeOf: (path: string) => number | undefined, all: string[], repo: string, root: string): string | undefined {
  return readmeImages(files, repo, root).find((path) => {
    const size = sizeOf(path) ?? 0;
    return size >= MIN_BYTES && size <= MAX_BYTES && !separatelyLicensed(path, root, all);
  });
}

/** `extracted` is the whole repo; `root` is the item's folder in it. */
export function pickCover(extracted: Pick<RepoExtract, "files" | "links" | "large" | "unread">, repo: string, root: string): CoverSource | undefined {
  const { files } = extracted;
  const all = [...files, ...extracted.links, ...extracted.large, ...(extracted.unread ?? [])].map((f) => f.path);
  const byPath = new Map(files.map((f) => [f.path, f]));
  const path = coverPath(files, (p) => byPath.get(p)?.bytes.byteLength, all, repo, root);
  if (path === undefined) return undefined;
  const licenseText = licenseTextOf(files);
  return licenseText === undefined ? undefined : { path, bytes: byPath.get(path)!.bytes, licenseText };
}

/** PNG, JPEG or WebP by content: a name can say anything, and only these reach the decoder. */
function isRaster(b: Uint8Array): boolean {
  const at = (i: number, ...bytes: number[]) => bytes.every((x, j) => b[i + j] === x);
  return at(0, 0x89, 0x50, 0x4e, 0x47) || at(0, 0xff, 0xd8, 0xff) || (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50));
}

/** A small WebP with no metadata, or undefined when the file is unreadable or too small to show. */
export async function renderCover(bytes: Uint8Array): Promise<Uint8Array | undefined> {
  if (!isRaster(bytes)) return undefined;
  try {
    const { data, info } = await sharp(bytes, { limitInputPixels: MAX_PIXELS })
      .rotate()
      .resize({ width: MAX_WIDTH, height: MAX_HEIGHT, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer({ resolveWithObject: true });
    return info.width >= MIN_WIDTH && info.height >= MIN_HEIGHT ? new Uint8Array(data) : undefined;
  } catch {
    return undefined;
  }
}
