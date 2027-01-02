/**
 * Bidi controls and invisible characters that can make a name read as something it is not:
 * U+061C, U+200B, U+200E-U+200F, U+202A-U+202E, U+2060-U+2064, U+2066-U+2069, U+FEFF.
 * The joiners U+200C and U+200D stay: scripts and emoji sequences need them.
 * Not global, so `test` holds no state; item ids are rejected when they contain one.
 */
export const INVISIBLE = /[\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
const INVISIBLE_ALL = new RegExp(INVISIBLE.source, "g");

/**
 * Strips NUL and the other C0 control characters except tab and newline, and the
 * bidi and zero-width characters in INVISIBLE.
 * Applied to every untrusted string before it is stored: Postgres rejects NUL in
 * text and jsonb (SQLSTATE 22021), so one hostile manifest would otherwise fail
 * every write that carries it.
 */
export function cleanText(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B-\u001F]/g, "")
    .replace(INVISIBLE_ALL, "")
    // Half a surrogate pair (a snippet cut mid-character): jsonb rejects it (SQLSTATE 22P02).
    .replace(/\p{Surrogate}/gu, "\uFFFD");
}

/** cleanText applied to every string (keys included) inside a JSON-like value. */
export function cleanDeep<T>(value: T): T {
  if (typeof value === "string") return cleanText(value) as T;
  if (Array.isArray(value)) return value.map((v) => cleanDeep(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[cleanText(k)] = cleanDeep(v);
    return out as T;
  }
  return value;
}

/** ASCII punctuation or space, in a form JavaScript and Postgres regular expressions share. */
const SEP = "[\\s!-/:-@\\[-`{-~]";
const SEPS = new RegExp(`${SEP}+`, "g");

/** Lowercase words: runs of ASCII punctuation and spaces become one space. */
export function words(text: string): string {
  return text.toLowerCase().replace(SEPS, " ").trim();
}

/** A search as typed. A pasted web address loses its scheme, and a GitHub one all but owner/repo. */
export function queryText(q: string | undefined): string {
  const text = (q ?? "").trim().replace(/^https?:\/\//i, "");
  const path = text.replace(/^(?:www\.)?github\.com\//i, "");
  if (path === text || /\s/.test(path)) return path;
  const [owner, repo] = path.split(/[?#]/, 1)[0]!.split("/");
  return repo ? `${owner}/${repo.replace(/\.git$/i, "")}` : owner!;
}

/** What a search requires of an item. */
export interface RequiredWords {
  /** Every one of these words; "" when the query has none. */
  all: string;
  /**
   * Or, when a word of the query has dots: an MCP server whose registry name starts with `name` and
   * that holds every word of `words`. Its words leave out the label a registry name starts with.
   */
  registry: { name: string; words: string } | null;
}

export function requiredWords(query: string): RequiredWords {
  const typed = query.split(/\s+/);
  const at = typed.findIndex((w) => /^[a-z0-9-]+\.[a-z0-9]/i.test(w));
  const all = words(query);
  if (at < 0) return { all, registry: null };
  const name = typed[at]!.toLowerCase();
  const rest = typed.map((w, i) => (i === at ? name.replace(/^(io\.github|[^.]+)\./, "") : w));
  return { all, registry: { name: name.endsWith("/") ? name.slice(0, -1) : name, words: words(rest.join(" ")) } };
}

/** The start of a registry name that says nothing: io.github., another top-level label, or all up to the slash. */
const MCP_HEAD = "(io\\.github\\.|(?!io\\.github\\.)[^./]+\\.|[^/]*/)";

/** Each word costs a pattern per matching item, and one search may hold 100 short words. */
const MAX_RANKED_WORDS = 8;

export interface NamePatterns {
  /** The name is the query; `mcp` also reads io.github.acme/pdf-mcp and com.pdf/mcp as named "pdf". */
  exact: { name: string; mcp: string };
  /** The query's words stand together in the name. */
  phrase: { name: string; mcp: string };
  /** The repo's name, or owner and name, is the query. */
  repo: string;
  /** One per distinct query word (the first MAX_RANKED_WORDS), all found in the name. Empty for one word, which is a phrase. */
  each: Array<{ name: string; mcp: string }>;
}

/**
 * Case-insensitive patterns for how well a name matches a query, run by both repositories so they
 * rank alike. Null when the query has no words, or only "mcp" and "server": most names hold those, so
 * they order nothing, and matching them against every server is the slowest search there is. words() leaves nothing a pattern reads as syntax.
 */
export function namePatterns(query: string): NamePatterns | null {
  const list = words(query).split(" ").filter(Boolean);
  if (list.every((w) => w === "mcp" || w === "server")) return null;
  const has = (q: string) => ({ name: `(^|${SEP})${q}(${SEP}|$)`, mcp: `^${MCP_HEAD}(.*${SEP})?${q}(${SEP}|$)` });
  const q = list.join(`${SEP}+`);
  return {
    exact: { name: `^${SEP}*${q}${SEP}*$`, mcp: `^(${q}|${MCP_HEAD}((mcp|server)${SEP}+)*${q}(${SEP}+(mcp|server))*)$` },
    phrase: has(q),
    repo: `^([^/]+/)?${q}$`,
    each: list.length > 1 ? [...new Set(list)].slice(0, MAX_RANKED_WORDS).map(has) : [],
  };
}
