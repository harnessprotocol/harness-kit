import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Command } from "commander";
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

/** True only when the build was stamped as a release (`HARNESS_RELEASE=1` at build time). */
export function isReleaseBuild(flag: unknown): boolean {
  return flag === true;
}

/**
 * Run `send` before any command action, except `harness-kit telemetry ...`.
 * preAction fires only when an action is about to run, so --help, --version and
 * usage errors never reach it.
 */
export function attachTelemetryHook(program: Command, send: () => void): void {
  program.hook("preAction", (_this, actionCommand) => {
    for (let c: Command | null = actionCommand; c; c = c.parent) {
      if (c.name() === "telemetry" && c.parent === program) return;
    }
    send();
  });
}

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

    // Every write below merges into a fresh read, so a `telemetry off` that lands
    // in between is never overwritten, and a fresh opt-out stops the send.
    const freshEnabled = () =>
      resolveTelemetry({ env: opts.env, stored: readTelemetryState(opts.statePath), releaseBuild: opts.releaseBuild })
        .enabled;

    if (!state.noticeShownAt) {
      // The run that shows the notice only records it; sending starts on the next run (AC-5).
      opts.stderr(NOTICE + "\n");
      if (!freshEnabled()) return;
      const fresh = readTelemetryState(opts.statePath);
      writeTelemetryState(opts.statePath, {
        ...fresh,
        id: fresh.id ?? randomUUID(),
        noticeShownAt: opts.now.toISOString(),
      });
      return;
    }

    const today = utcDay(opts.now);
    if (state.lastSentDay === today) return;

    if (!freshEnabled()) return;
    const fresh = readTelemetryState(opts.statePath);
    if (fresh.lastSentDay === today) return;
    const id = fresh.id ?? randomUUID();
    // One attempt per UTC day, whatever the outcome (AC-14: no retry). Claim the day first.
    writeTelemetryState(opts.statePath, { ...fresh, id, lastSentDay: today });

    const event = buildEvent({
      id,
      app: "cli",
      version: opts.version,
      platform: process.platform,
      arch: process.arch,
    });
    // A JSON string body with no custom header is a simple request: no CORS preflight.
    await opts.fetchFn(TELEMETRY_ENDPOINT, {
      method: "POST",
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(TELEMETRY_TIMEOUT_MS),
    });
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
