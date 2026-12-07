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

const empty = (status: number) => new Response(null, { status });

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const ip = context.request.headers.get("CF-Connecting-IP") ?? "unknown";
  if (isRateLimited(ip)) {
    pruneRateLimitMap();
    return empty(429);
  }

  // Measure bytes, not characters, before parsing.
  const bytes = new Uint8Array(await context.request.arrayBuffer());
  if (bytes.byteLength > MAX_BODY_BYTES) return empty(400);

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
      .prepare(
        "INSERT OR IGNORE INTO active (day, id, app, version, os, arch) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(utcDay(new Date()), e.id, e.app, e.version, e.os, e.arch)
      .run();
  } catch {
    return empty(503);
  }
  return empty(204);
};
