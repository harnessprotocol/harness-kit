// Reading a repo whose files do not all fit in memory: first only the manifests, to find the
// items; then only the files of the items that are within their caps.
import { extractRepoArchive, type Caps, type ExtractedFile, type RepoBounds, type RepoExtract, type RepoExtractResult } from "../archive.js";
import { findItemsInRepo } from "../sources/index.js";
import { basename } from "../sources/common.js";
import { LICENSE_FILE, NOTICE_FILE, coverPath } from "./cover.js";
import { itemCapBreach, rootFiles } from "./items.js";

/** What finding items and describing them reads. */
function isManifest(path: string): boolean {
  const name = basename(path);
  if (name === "SKILL.md" || name === "harness.yaml" || name.endsWith(".harness.yaml") || name.toLowerCase() === "readme.md") return true;
  if (path === ".harness-noindex" || /(^|\/)\.claude-plugin\/(plugin|marketplace)\.json$/.test(path)) return true;
  return !path.includes("/") && (LICENSE_FILE.test(path) || NOTICE_FILE.test(path));
}

/** Every file of at most `keepFileBytes`, those not read standing in with no bytes, so items are found as usual. */
export function withUnread(extracted: Pick<RepoExtract, "files" | "unread">): ExtractedFile[] {
  return [...extracted.files, ...(extracted.unread ?? []).map((f) => ({ path: f.path, bytes: new Uint8Array() }))];
}

/**
 * Holds the manifests and, smallest item first while they fit `keepTotalBytes`, the files of each
 * of the first `maxItems` items by path that is within its caps; then, with room left, each one's picture
 * (`images`). An item left out is in `unread`, so it is planned as skipped, not versioned.
 */
export async function extractItemFiles(
  repo: string,
  tgz: Uint8Array,
  bounds: RepoBounds,
  caps: Caps,
  opts: { topical: boolean; images: boolean; maxItems: number },
): Promise<RepoExtractResult> {
  const first = await extractRepoArchive(tgz, bounds, isManifest);
  if (!first.ok) return first;
  const sizes = new Map([...(first.unread ?? []).map((f) => [f.path, f.size] as const), ...first.files.map((f) => [f.path, f.bytes.byteLength] as const)]);
  const wanted = new Set(first.files.map((f) => f.path));
  let room = bounds.keepTotalBytes - first.files.reduce((n, f) => n + f.bytes.byteLength, 0);
  const take = (paths: string[]) => {
    const more = [...new Set(paths)].filter((p) => sizes.has(p) && !wanted.has(p));
    const bytes = more.reduce((n, p) => n + sizes.get(p)!, 0);
    if (bytes > room) return;
    room -= bytes;
    for (const p of more) wanted.add(p);
  };
  const items = findItemsInRepo(repo, withUnread(first), { topical: opts.topical }).items.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // Past the first `maxItems` paths nothing is planned, and each check costs a pass over the files.
  const planned = new Set<string>();
  const fitting: Array<{ root: string; paths: string[]; bytes: number }> = [];
  for (const item of items) {
    if (planned.has(item.path)) continue;
    if (planned.size >= opts.maxItems) break;
    planned.add(item.path);
    const breach = itemCapBreach(item, rootFiles(item), first, caps);
    // "cap:repoKeptBytes" here only says its files are not read yet.
    if (breach !== undefined && breach !== "cap:repoKeptBytes") continue;
    const paths = item.files.map((f) => f.path);
    fitting.push({ root: item.path, paths, bytes: paths.reduce((n, p) => n + (sizes.get(p) ?? 0), 0) });
  }
  // One large item must not take the room of the small ones after it.
  fitting.sort((a, b) => a.bytes - b.bytes);
  for (const item of fitting) take(item.paths);
  // Pictures only after every item has had its turn: they must not crowd out files.
  if (opts.images) {
    const all = [...sizes.keys(), ...first.links.map((l) => l.path), ...first.large.map((f) => f.path)];
    for (const { root } of fitting) {
      const path = coverPath(first.files, (p) => sizes.get(p), all, repo, root);
      if (path !== undefined) take([path]);
    }
  }
  return extractRepoArchive(tgz, bounds, (path) => wanted.has(path));
}
