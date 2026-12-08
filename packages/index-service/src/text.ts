/**
 * Strips NUL and the other C0 control characters except tab and newline.
 * Applied to every untrusted string before it is stored: Postgres rejects NUL in
 * text and jsonb (SQLSTATE 22021), so one hostile manifest would otherwise fail
 * every write that carries it.
 */
export function cleanText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000B-\u001F]/g, "");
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
