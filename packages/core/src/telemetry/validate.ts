// Pure, hand-rolled: no node: imports and no eval-based validators (the desktop CSP forbids them).
import { TELEMETRY_FIELDS, type TelemetryEvent } from "./event.js";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const MAX_VERSION = 40;

export function validateEvent(
  body: unknown,
): { ok: true; event: TelemetryEvent } | { ok: false; reason: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, reason: "body must be an object" };
  }
  const o = body as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!(TELEMETRY_FIELDS as readonly string[]).includes(k)) {
      return { ok: false, reason: `unexpected field: ${k}` };
    }
  }
  for (const k of TELEMETRY_FIELDS) {
    if (!Object.hasOwn(o, k)) return { ok: false, reason: `missing field: ${k}` };
  }
  if (o.v !== 1) return { ok: false, reason: "v must be 1" };
  if (typeof o.id !== "string" || !UUID_V4.test(o.id)) return { ok: false, reason: "id must be a UUID v4" };
  if (o.app !== "cli" && o.app !== "desktop") return { ok: false, reason: "app must be cli or desktop" };
  if (typeof o.version !== "string" || o.version.length > MAX_VERSION || !SEMVER.test(o.version)) {
    return { ok: false, reason: "version must be semver of at most 40 characters" };
  }
  if (o.os !== "darwin" && o.os !== "linux" && o.os !== "win32" && o.os !== "other") {
    return { ok: false, reason: "os is not an allowed value" };
  }
  if (o.arch !== "x64" && o.arch !== "arm64" && o.arch !== "other") {
    return { ok: false, reason: "arch is not an allowed value" };
  }
  return {
    ok: true,
    event: { v: 1, id: o.id, app: o.app, version: o.version, os: o.os, arch: o.arch },
  };
}
