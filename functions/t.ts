import { validateEvent } from "../packages/core/src/telemetry/validate";
import { utcDay } from "../packages/core/src/telemetry/event";

interface Env {
  TELEMETRY_DB: D1Database;
}

// ── Rate limiting ─────────────────────────────────────────────
// Per-IP sliding window, same approach as feedback.ts: max 60 per hour.
// The IP is read in memory for this check only. It is never stored,
// logged, bound to a query or forwarded.

const MAX_PER_HOUR = 60;
const WINDOW_MS = 60 * 60 * 1000;
const rateLimitMap = new Map<string, number[]>();

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const timestamps = (rateLimitMap.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (timestamps.length >= MAX_PER_HOUR) {
    rateLimitMap.set(ip, timestamps);
    return true;
  }
  timestamps.push(now);
  rateLimitMap.set(ip, timestamps);
  return false;
}

function pruneRateLimitMap() {
  const now = Date.now();
  for (const [ip, timestamps] of rateLimitMap) {
    const recent = timestamps.filter((t) => now - t < WINDOW_MS);
    if (recent.length === 0) rateLimitMap.delete(ip);
    else rateLimitMap.set(ip, recent);
  }
}

const MAX_BODY_BYTES = 512;

export const INSERT_SQL =
  "INSERT OR IGNORE INTO active (day, id, app, version, os, arch) VALUES (?, ?, ?, ?, ?, ?)";

// The desktop webview posts from another origin. The event carries no
// credentials and is public by design, so any origin may post it.
const CORS = { "Access-Control-Allow-Origin": "*" };

const empty = (status: number) => new Response(null, { status, headers: CORS });

// A preflight is only needed if a client adds a custom header; the shipped
// clients send a simple request, but answering it keeps other clients working.
export const onRequestOptions: PagesFunction<Env> = async () =>
  new Response(null, {
    status: 204,
    headers: {
      ...CORS,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Access-Control-Max-Age": "86400",
    },
  });

/** Read at most MAX_BODY_BYTES; null when the body is larger. */
async function readBounded(request: Request): Promise<Uint8Array | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > MAX_BODY_BYTES) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const ip = context.request.headers.get("CF-Connecting-IP") ?? "unknown";
  if (isRateLimited(ip)) {
    pruneRateLimitMap();
    return empty(429);
  }

  // Bytes, not characters, and never more than the cap held in memory.
  const bytes = await readBounded(context.request);
  if (bytes === null) return empty(400);

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return empty(400);
  }

  const result = validateEvent(parsed);
  if (!result.ok) return empty(400);
  const e = result.event;

  try {
    await context.env.TELEMETRY_DB
      .prepare(INSERT_SQL)
      .bind(utcDay(new Date()), e.id, e.app, e.version, e.os, e.arch)
      .run();
  } catch {
    return empty(503);
  }
  return empty(204);
};
