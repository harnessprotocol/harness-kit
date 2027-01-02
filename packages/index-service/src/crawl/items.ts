import { fileDigest, skillDirectoryDigest } from "@harness-kit/core";
import { capsFor, INDEX_CAPS, MAX_TEXT_BYTES, type Caps, type ExtractedFile, type RepoExtract } from "../archive.js";
import { basename, type DiscoveredItem } from "../sources/common.js";
import { cleanText } from "../text.js";
import { isValidItemId } from "../ids.js";
import type { ItemKind } from "../types.js";
import type { CoverSource } from "./cover.js";

export const NAME_MAX = 200;
export const DESCRIPTION_MAX = 2000;
/** Without a license that allows display, the description is a one-liner (AC-22). */
export const UNLICENSED_DESCRIPTION_MAX = 200;
export const EXCERPT_MAX = 500;

/** Truncate to `max` code points, so a surrogate pair is never split. */
export function clamp(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join("");
}

export function itemId(repo: string, path: string): string {
  return path === "" ? `gh:${repo}` : `gh:${repo}/${path}`;
}

/** The item's files with paths relative to its root. A single-file item (a fragment) keeps its file name. */
export function rootFiles(item: DiscoveredItem): ExtractedFile[] {
  if (item.path === "") return item.files;
  if (item.files.length === 1 && item.files[0].path === item.path) {
    return [{ path: basename(item.path), bytes: item.files[0].bytes }];
  }
  const prefix = `${item.path}/`;
  return item.files.filter((f) => f.path.startsWith(prefix)).map((f) => ({ path: f.path.slice(prefix.length), bytes: f.bytes }));
}

/** Installed files: everything except top-level README*, CHANGELOG* and .github/. */
export function isInstalled(relPath: string): boolean {
  const slash = relPath.indexOf("/");
  if (slash >= 0) return relPath.slice(0, slash) !== ".github";
  return !/^(README|CHANGELOG)/i.test(relPath);
}

const FRONTMATTER = /^﻿?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const decoder = new TextDecoder("utf-8");

export function excerptOf(files: ExtractedFile[]): string | undefined {
  const source = files.find((f) => f.path.toLowerCase() === "readme.md") ?? files.find((f) => f.path === "SKILL.md");
  if (!source) return undefined;
  const body = cleanText(decoder.decode(source.bytes.subarray(0, MAX_TEXT_BYTES)).replace(FRONTMATTER, "")).trim();
  return body === "" ? undefined : clamp(body, EXCERPT_MAX).trim();
}

export function describe(description: string, licensed: boolean): string {
  const text = description.trim();
  if (licensed) return clamp(text, DESCRIPTION_MAX);
  const firstLine = text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  return clamp(firstLine.trim(), UNLICENSED_DESCRIPTION_MAX);
}

export interface PlannedItem {
  /** A picture we may copy (src/crawl/cover.ts), set only when the crawl stores copies. */
  cover?: CoverSource;
  /** This location's own id: `gh:<owner>/<repo>[/<path>]`. */
  loc: string;
  kind: ItemKind;
  name: string;
  description: string;
  path: string;
  excerpt?: string;
  files: ExtractedFile[];
  digest: string;
  installedDigest: string;
  /** Set when the item breaks a per-item cap or holds a link: no version is recorded, the reason goes to lastSkip. */
  skip?: string;
  /** The listing marketplace's name, for a plugin found through this repo's marketplace.json. */
  marketplace?: string;
}

/** Path of `path` relative to an item rooted at `root`, or undefined when outside it. */
function relativeTo(root: string, path: string): string | undefined {
  if (root === "") return path;
  if (path === root) return basename(path);
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : undefined;
}

/**
 * Applies per-item caps and link rejection to one item, counting the repo's
 * large (not kept) files and link entries that fall under the item's root.
 */
export function itemCapBreach(item: DiscoveredItem, files: ExtractedFile[], extras: Pick<RepoExtract, "large" | "links" | "unread">, limits: Caps): string | undefined {
  const caps = capsFor(item.kind, limits);
  for (const l of extras.links) {
    const rel = relativeTo(item.path, l.path);
    if (rel !== undefined) return cleanText(`${l.type}: ${rel}`);
  }
  const large = extras.large.filter((f) => relativeTo(item.path, f.path) !== undefined);
  const paths = [...files.map((f) => f.path), ...large.map((f) => relativeTo(item.path, f.path)!)];
  if (paths.some((p) => p.split("/").length > caps.maxDepth)) return "cap:maxDepth";
  if (paths.length > caps.maxFiles) return "cap:maxFiles";
  // An unread file is in `files` with no bytes: its size counts here.
  const unread = (extras.unread ?? []).filter((f) => relativeTo(item.path, f.path) !== undefined);
  if (large.length > 0 || unread.some((f) => f.size > caps.maxFileBytes) || files.some((f) => f.bytes.byteLength > caps.maxFileBytes)) return "cap:maxFileBytes";
  const total = [...large, ...unread].reduce((n, f) => n + f.size, files.reduce((n, f) => n + f.bytes.byteLength, 0));
  if (total > caps.maxTotalBytes) return "cap:maxTotalBytes";
  // Never version an item with a file we did not read: its digest and archive would be wrong.
  if (unread.length > 0) return "cap:repoKeptBytes";
  return undefined;
}

export function planItem(
  repo: string,
  item: DiscoveredItem,
  licensed: boolean,
  extras: Pick<RepoExtract, "large" | "links" | "unread"> = { large: [], links: [] },
  caps: Caps = INDEX_CAPS,
): PlannedItem {
  const files = rootFiles(item);
  const loc = itemId(repo, item.path);
  // An id the API and admin CLI could not address is kept as a record but never versioned.
  const skip = isValidItemId(loc) ? itemCapBreach(item, files, extras, caps) : "unsupported-path";
  const entries = files.map((f) => ({ path: f.path, digest: fileDigest(f.bytes) }));
  const excerpt = licensed ? excerptOf(files) : undefined;
  return {
    loc,
    kind: item.kind,
    name: clamp(cleanText(item.name), NAME_MAX),
    description: describe(cleanText(item.description), licensed),
    path: item.path,
    ...(excerpt !== undefined ? { excerpt } : {}),
    files,
    digest: skillDirectoryDigest(entries),
    installedDigest: skillDirectoryDigest(entries.filter((e) => isInstalled(e.path))),
    ...(skip !== undefined ? { skip } : {}),
    ...(item.marketplace !== undefined ? { marketplace: item.marketplace } : {}),
  };
}
