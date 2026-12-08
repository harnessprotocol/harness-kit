import { fileDigest, skillDirectoryDigest } from "@harness-kit/core";
import type { ExtractedFile } from "../archive.js";
import { basename, type DiscoveredItem } from "../sources/common.js";
import type { ItemKind } from "../types.js";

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
  const body = decoder.decode(source.bytes).replace(FRONTMATTER, "").trim();
  return body === "" ? undefined : clamp(body, EXCERPT_MAX).trim();
}

export function describe(description: string, licensed: boolean): string {
  const text = description.trim();
  if (licensed) return clamp(text, DESCRIPTION_MAX);
  const firstLine = text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  return clamp(firstLine.trim(), UNLICENSED_DESCRIPTION_MAX);
}

export interface PlannedItem {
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
}

export function planItem(repo: string, item: DiscoveredItem, licensed: boolean): PlannedItem {
  const files = rootFiles(item);
  const entries = files.map((f) => ({ path: f.path, digest: fileDigest(f.bytes) }));
  const excerpt = licensed ? excerptOf(files) : undefined;
  return {
    loc: itemId(repo, item.path),
    kind: item.kind,
    name: clamp(item.name, NAME_MAX),
    description: describe(item.description, licensed),
    path: item.path,
    ...(excerpt !== undefined ? { excerpt } : {}),
    files,
    digest: skillDirectoryDigest(entries),
    installedDigest: skillDirectoryDigest(entries.filter((e) => isInstalled(e.path))),
  };
}
