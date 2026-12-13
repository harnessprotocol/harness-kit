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
