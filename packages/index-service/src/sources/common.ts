import { parse } from "yaml";
import { MAX_TEXT_BYTES, type ExtractedFile } from "../archive.js";
import type { ItemKind } from "../types.js";
import { cleanText } from "../text.js";

export type DiscoveredItem = {
  kind: ItemKind;
  name: string;
  description: string;
  repo: string;
  /** Repo-relative folder or file path, no leading slash. Empty string means the repo root. */
  path: string;
  files: ExtractedFile[];
  via: string;
  /** For a plugin listed by this repo's own marketplace.json: that marketplace's `name`, as written. */
  marketplace?: string;
};

/** An item found in a repo and not listed, with why: `app-skill` or `test-folder` (specs/index-quality). */
export interface ExcludedItem {
  path: string;
  reason: string;
}

/** owner/repo as GitHub allows it; the repo part is never "." or "..", and never ends in ".git" (a clone URL, not a name). */
export const REPO_RE = /^[A-Za-z0-9-]{1,39}\/(?!\.\.?$)(?!.*\.[gG][iI][tT]$)[A-Za-z0-9._-]{1,100}$/;

const decoder = new TextDecoder("utf-8");
/** A manifest's text; "" past MAX_TEXT_BYTES, which no parser here accepts as a manifest. */
export function text(file: ExtractedFile): string {
  if (file.bytes.byteLength > MAX_TEXT_BYTES) return "";
  return decoder.decode(file.bytes);
}

/** YAML parsing slows down much faster than its input grows; real frontmatter is a few KiB. */
const MAX_YAML_CHARS = 64 * 1024;

/** Parses untrusted YAML; throws when it is longer than MAX_YAML_CHARS. */
export function yaml(src: string): unknown {
  if (src.length > MAX_YAML_CHARS) throw new Error("YAML too long");
  return parse(src, { maxAliasCount: 50 });
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function isUnder(path: string, dir: string): boolean {
  return dir === "" || path === dir || path.startsWith(`${dir}/`);
}

export function filesUnder(files: ExtractedFile[], dir: string): ExtractedFile[] {
  return files.filter((f) => isUnder(f.path, dir));
}

/** A non-empty, trimmed string with control characters stripped (see cleanText), else undefined. */
export function str(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = cleanText(v).trim();
  return t !== "" ? t : undefined;
}
