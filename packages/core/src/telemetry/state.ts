// Node only. Exported from the ./node entry, never the root.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { TelemetryState } from "./event.js";

/** Read the state file. A missing, unreadable or malformed file is treated as absent. */
export function readState(path: string): TelemetryState {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const o = raw as Record<string, unknown>;
  const s: TelemetryState = {};
  if (typeof o.id === "string") s.id = o.id;
  if (typeof o.noticeShownAt === "string") s.noticeShownAt = o.noticeShownAt;
  if (typeof o.enabled === "boolean") s.enabled = o.enabled;
  if (typeof o.lastSentDay === "string") s.lastSentDay = o.lastSentDay;
  return s;
}

/** Write atomically: temp file in the same directory, then rename. */
export function writeState(path: string, s: TelemetryState): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}
