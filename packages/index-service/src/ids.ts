import { REPO_RE } from "./sources/common.js";
import { INVISIBLE } from "./text.js";

/** Longest item id the crawler stores and the API and admin CLI accept. */
export const MAX_ID_LENGTH = 500;

const CONTROL = /[\u0000-\u001F\u007F-\u009F]/;

function segmentsOk(segments: string[]): boolean {
  return segments.every((s) => s !== "" && s !== "." && s !== "..");
}

/**
 * The one rule for item ids, shared by the crawler, the read API and the admin CLI:
 * `gh:<owner>/<repo>[/<path>]` or `mcp:<name>`, at most MAX_ID_LENGTH characters, no
 * C0 or C1 control characters, none of the bidi and invisible characters cleanText strips
 * (INVISIBLE), and no empty, `.` or `..` segment. Paths may hold spaces and any other
 * Unicode; URLs carry ids percent-encoded.
 */
export function isValidItemId(id: string): boolean {
  if (id.length === 0 || id.length > MAX_ID_LENGTH || CONTROL.test(id) || INVISIBLE.test(id)) return false;
  if (id.startsWith("gh:")) {
    const segments = id.slice(3).split("/");
    return segments.length >= 2 && REPO_RE.test(`${segments[0]}/${segments[1]}`) && segmentsOk(segments);
  }
  if (id.startsWith("mcp:")) {
    const name = id.slice(4);
    return name !== "" && segmentsOk(name.split("/"));
  }
  return false;
}
