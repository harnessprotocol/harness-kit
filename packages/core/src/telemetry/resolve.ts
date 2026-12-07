// Pure: no node: imports.

export type TelemetryReason =
  | "do-not-track"
  | "env-off"
  | "ci"
  | "test"
  | "dev-build"
  | "stored-off"
  | "default-on";

function isSet(v: string | undefined): boolean {
  return v !== undefined && v !== "";
}

/**
 * Decide whether telemetry may send. Precedence: DO_NOT_TRACK, HARNESS_TELEMETRY,
 * CI, test run, non-release build, stored choice, default on. Never touches state.
 */
export function resolveTelemetry(input: {
  env: Record<string, string | undefined>;
  stored?: { enabled?: boolean };
  releaseBuild: boolean;
}): { enabled: boolean; reason: TelemetryReason } {
  const { env } = input;
  const dnt = env.DO_NOT_TRACK?.trim().toLowerCase();
  if (dnt === "1" || dnt === "true") return { enabled: false, reason: "do-not-track" };

  const ht = env.HARNESS_TELEMETRY?.trim().toLowerCase();
  if (ht === "0" || ht === "false" || ht === "off") return { enabled: false, reason: "env-off" };

  if (isSet(env.CI)) return { enabled: false, reason: "ci" };
  if (isSet(env.VITEST) || env.NODE_ENV === "test") return { enabled: false, reason: "test" };
  if (!input.releaseBuild) return { enabled: false, reason: "dev-build" };
  if (input.stored?.enabled === false) return { enabled: false, reason: "stored-off" };
  return { enabled: true, reason: "default-on" };
}
