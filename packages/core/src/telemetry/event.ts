// Pure: no node: imports. Shared by the CLI, the desktop webview and functions/t.ts.

export type TelemetryApp = "cli" | "desktop";
export type TelemetryOs = "darwin" | "linux" | "win32" | "other";
export type TelemetryArch = "x64" | "arm64" | "other";

export type TelemetryEvent = {
  v: 1;
  id: string;
  app: TelemetryApp;
  version: string;
  os: TelemetryOs;
  arch: TelemetryArch;
};

export const TELEMETRY_FIELDS = ["v", "id", "app", "version", "os", "arch"] as const;

const KNOWN_OS: readonly string[] = ["darwin", "linux", "win32"];
const KNOWN_ARCH: readonly string[] = ["x64", "arm64"];

export function buildEvent(input: {
  id: string;
  app: TelemetryApp;
  version: string;
  platform: string;
  arch: string;
}): TelemetryEvent {
  const os = KNOWN_OS.includes(input.platform) ? (input.platform as TelemetryOs) : "other";
  const arch = KNOWN_ARCH.includes(input.arch) ? (input.arch as TelemetryArch) : "other";
  return { v: 1, id: input.id, app: input.app, version: input.version, os, arch };
}

/** UTC calendar day as YYYY-MM-DD. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Persisted client state (~/.harness/telemetry.json). */
export type TelemetryState = {
  id?: string;
  noticeShownAt?: string;
  enabled?: boolean;
  lastSentDay?: string;
};
