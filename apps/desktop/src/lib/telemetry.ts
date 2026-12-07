import {
  buildEvent,
  resolveTelemetry,
  utcDay,
  type TelemetryState,
} from "@harness-kit/core";

/** localStorage key for the telemetry state. Separate from the portability installation id. */
export const TELEMETRY_KEY = "harness-kit-telemetry";
export const TELEMETRY_ENDPOINT = "https://harnesskit.ai/t";
export const TELEMETRY_DOCS_URL = "https://harnesskit.ai/docs/telemetry";
export const TELEMETRY_TIMEOUT_MS = 1500;
/** Fired on window when the stored choice changes, so an open Settings row stays in step with the banner. */
export const TELEMETRY_CHANGE_EVENT = "harness-kit-telemetry-change";

/** A dev server or test run is not a release build and never sends. */
function isReleaseBuild(): boolean {
  return !import.meta.env.DEV;
}

export function readTelemetryState(): TelemetryState {
  try {
    const raw = localStorage.getItem(TELEMETRY_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const p = parsed as Record<string, unknown>;
    const out: TelemetryState = {};
    if (typeof p.id === "string") out.id = p.id;
    if (typeof p.noticeShownAt === "string") out.noticeShownAt = p.noticeShownAt;
    if (typeof p.enabled === "boolean") out.enabled = p.enabled;
    if (typeof p.lastSentDay === "string") out.lastSentDay = p.lastSentDay;
    return out;
  } catch {
    return {};
  }
}

function writeTelemetryState(state: TelemetryState): void {
  try {
    localStorage.setItem(TELEMETRY_KEY, JSON.stringify(state));
  } catch {
    // Storage unavailable: nothing is persisted, so nothing is sent twice.
  }
}

export interface TelemetryOptions {
  releaseBuild?: boolean;
}

/**
 * Settings view of the resolved state. `locked` is true only for a dev build:
 * the webview cannot read process env, so every other opt-out is an ordinary
 * stored choice the toggle can flip.
 */
export function getTelemetryState(opts: TelemetryOptions = {}): {
  enabled: boolean;
  reason: string;
  locked: boolean;
} {
  const releaseBuild = opts.releaseBuild ?? isReleaseBuild();
  const r = resolveTelemetry({ env: {}, stored: readTelemetryState(), releaseBuild });
  return { enabled: r.enabled, reason: r.reason, locked: r.reason === "dev-build" };
}

/** The user's stored choice, ignoring the build kind. Default on. */
export function isTelemetryChosenOn(): boolean {
  return readTelemetryState().enabled !== false;
}

/** Persist the choice. Never creates an ID. */
export function setTelemetryEnabled(on: boolean): void {
  writeTelemetryState({ ...readTelemetryState(), enabled: on });
  window.dispatchEvent(new Event(TELEMETRY_CHANGE_EVENT));
}

/**
 * Record that the first-launch notice is being shown and report whether it
 * should be. A stored opt-out never shows a notice. A dev build still does,
 * so the banner can be exercised, but a dev build sends nothing.
 */
export function claimTelemetryNotice(now: Date = new Date()): boolean {
  const state = readTelemetryState();
  if (state.noticeShownAt) return false;
  if (!resolveTelemetry({ env: {}, stored: state, releaseBuild: true }).enabled) return false;
  writeTelemetryState({ ...state, noticeShownAt: now.toISOString() });
  return true;
}

function mapOs(os: string): string {
  const s = os.toLowerCase();
  if (s === "macos" || s === "darwin") return "darwin";
  if (s === "windows" || s === "win32") return "win32";
  if (s === "linux") return "linux";
  return "other";
}

function mapArch(arch: string): string {
  const s = arch.toLowerCase();
  if (s === "x86_64" || s === "x64" || s === "amd64") return "x64";
  if (s === "aarch64" || s === "arm64") return "arm64";
  return "other";
}

export interface PlatformInfo {
  version: string;
  os: string;
  arch: string;
}

/** Version from the app, os and arch from the existing Tauri system info. */
async function defaultPlatformInfo(): Promise<PlatformInfo> {
  const [{ getVersion }, { getSystemInfo }] = await Promise.all([
    import("@tauri-apps/api/app"),
    import("./tauri"),
  ]);
  const [version, sys] = await Promise.all([getVersion(), getSystemInfo()]);
  return { version, os: sys.os, arch: sys.arch };
}

export interface MaybeSendOptions extends TelemetryOptions {
  fetchFn?: typeof fetch;
  now?: Date;
  platformInfo?: () => Promise<PlatformInfo>;
}

/**
 * Send at most one anonymous event per UTC day, only after the notice has been
 * shown. Never throws. An opt-out is resolved before any state is written, so
 * it never creates an ID.
 */
export async function maybeSendDesktopTelemetry(opts: MaybeSendOptions = {}): Promise<void> {
  try {
    const releaseBuild = opts.releaseBuild ?? isReleaseBuild();
    const state = readTelemetryState();
    if (!resolveTelemetry({ env: {}, stored: state, releaseBuild }).enabled) return;
    if (!state.noticeShownAt) return;

    const now = opts.now ?? new Date();
    const today = utcDay(now);
    if (state.lastSentDay === today) return;

    const info = await (opts.platformInfo ?? defaultPlatformInfo)();
    // The user may have turned telemetry off while the platform info resolved:
    // re-read and re-resolve, and merge the id into the fresh state.
    const fresh = readTelemetryState();
    if (!resolveTelemetry({ env: {}, stored: fresh, releaseBuild }).enabled) return;
    const id = fresh.id ?? crypto.randomUUID();
    if (!fresh.id) writeTelemetryState({ ...fresh, id });

    const event = buildEvent({
      id,
      app: "desktop",
      version: info.version,
      platform: mapOs(info.os),
      arch: mapArch(info.arch),
    });
    const res = await (opts.fetchFn ?? fetch)(TELEMETRY_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(TELEMETRY_TIMEOUT_MS),
    });
    if (res.status >= 200 && res.status < 300) {
      // Re-read: the user may have toggled while the request was in flight.
      writeTelemetryState({ ...readTelemetryState(), id, lastSentDay: today });
    }
  } catch {
    // Dropped silently by design (AC-14).
  }
}
