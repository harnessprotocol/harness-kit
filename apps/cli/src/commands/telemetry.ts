import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  TELEMETRY_FIELDS,
  buildEvent,
  resolveTelemetry,
  utcDay,
  type TelemetryState,
} from "@harness-kit/core";
import { readTelemetryState, writeTelemetryState } from "@harness-kit/core/node";

export const TELEMETRY_ENDPOINT = "https://harnesskit.ai/t";
export const TELEMETRY_TIMEOUT_MS = 1500;

export const NOTICE =
  `harness-kit sends one anonymous event per day: ${TELEMETRY_FIELDS.join(", ")}. ` +
  `Turn it off with DO_NOT_TRACK=1 or \`harness-kit telemetry off\`. ` +
  `Details: https://harnesskit.ai/docs/telemetry`;

export function defaultStatePath(): string {
  return join(homedir(), ".harness", "telemetry.json");
}

export interface MaybeSendOptions {
  env: Record<string, string | undefined>;
  statePath: string;
  version: string;
  /** True only for a built release; a dev run or test never sends. */
  releaseBuild: boolean;
  fetchFn: typeof fetch;
  now: Date;
  stderr: (s: string) => void;
}

/**
 * Send at most one anonymous event per UTC day. Never throws, never prints
 * anything but the first-run notice. An opt-out is resolved before the state
 * file is read, so it never creates or touches state.
 */
export async function maybeSendTelemetry(opts: MaybeSendOptions): Promise<void> {
  try {
    // Env-level opt-outs first: no state read, no state write.
    if (!resolveTelemetry({ env: opts.env, releaseBuild: opts.releaseBuild }).enabled) return;

    const state = readTelemetryState(opts.statePath);
    if (!resolveTelemetry({ env: opts.env, stored: state, releaseBuild: opts.releaseBuild }).enabled) return;

    const next: TelemetryState = { ...state };
    if (!next.id) next.id = randomUUID();

    if (!next.noticeShownAt) {
      opts.stderr(NOTICE + "\n");
      next.noticeShownAt = opts.now.toISOString();
      // The notice must be recorded before any event is sent (AC-5).
      writeTelemetryState(opts.statePath, next);
    } else if (!state.id) {
      writeTelemetryState(opts.statePath, next);
    }

    const today = utcDay(opts.now);
    if (next.lastSentDay === today) return;

    const event = buildEvent({
      id: next.id,
      app: "cli",
      version: opts.version,
      platform: process.platform,
      arch: process.arch,
    });
    const res = await opts.fetchFn(TELEMETRY_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(TELEMETRY_TIMEOUT_MS),
    });
    if (res.status >= 200 && res.status < 300) {
      writeTelemetryState(opts.statePath, { ...next, lastSentDay: today });
    }
  } catch {
    // Dropped silently by design (AC-14).
  }
}

export interface TelemetryCommandOptions {
  env?: Record<string, string | undefined>;
  statePath?: string;
  releaseBuild?: boolean;
  out?: (s: string) => void;
}

export function telemetryCommand(
  sub: "status" | "on" | "off" | "reset",
  opts: TelemetryCommandOptions = {},
): void {
  const env = opts.env ?? process.env;
  const statePath = opts.statePath ?? defaultStatePath();
  const releaseBuild = opts.releaseBuild ?? true;
  const out = opts.out ?? ((s: string) => console.log(s));
  const state = readTelemetryState(statePath);

  switch (sub) {
    case "status": {
      const r = resolveTelemetry({ env, stored: state, releaseBuild });
      out(`Telemetry: ${r.enabled ? "enabled" : "disabled"} (${r.reason})`);
      if (state.id) out(`Install ID: ${state.id}`);
      out(`Fields sent: ${TELEMETRY_FIELDS.join(", ")}`);
      out("Details: https://harnesskit.ai/docs/telemetry");
      return;
    }
    case "on":
      writeTelemetryState(statePath, { ...state, enabled: true });
      out("Telemetry on.");
      return;
    case "off":
      writeTelemetryState(statePath, { ...state, enabled: false });
      out("Telemetry off.");
      return;
    case "reset":
      // Never create an ID here: a reset with nothing to reset stays a no-op.
      if (!state.id) {
        out("No install ID to reset.");
        return;
      }
      writeTelemetryState(statePath, { ...state, id: randomUUID() });
      out("Install ID reset.");
      return;
  }
}
