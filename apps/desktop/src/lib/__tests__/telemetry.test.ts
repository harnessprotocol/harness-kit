import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  TELEMETRY_ENDPOINT,
  TELEMETRY_KEY,
  claimTelemetryNotice,
  getTelemetryState,
  maybeSendDesktopTelemetry,
  readTelemetryState,
  setTelemetryEnabled,
} from "../telemetry";
import { TELEMETRY_FIELDS } from "@harness-kit/core";
import { installationId } from "../installation-id";

const platformInfo = async () => ({ version: "1.2.3", os: "macOS", arch: "aarch64" });
const NOW = new Date("2026-12-07T10:00:00Z");

function okFetch(status = 204) {
  return vi.fn(async () => new Response(null, { status }));
}

function seed(state: object) {
  localStorage.setItem(TELEMETRY_KEY, JSON.stringify(state));
}

function sentBody(fetchFn: ReturnType<typeof okFetch>) {
  const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
  return JSON.parse(init.body as string);
}

describe("desktop telemetry", () => {
  beforeEach(() => localStorage.clear());

  it("uses its own storage key and an ID distinct from the installation id", async () => {
    const portability = installationId();
    seed({ noticeShownAt: NOW.toISOString() });
    await maybeSendDesktopTelemetry({ releaseBuild: true, fetchFn: okFetch(), now: NOW, platformInfo });
    const state = readTelemetryState();
    expect(TELEMETRY_KEY).toBe("harness-kit-telemetry");
    expect(state.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(state.id).not.toBe(portability);
    expect(localStorage.getItem("harness-kit-installation-id")).toBe(portability);
  });

  it("sends nothing in a dev build and creates no ID", async () => {
    seed({ noticeShownAt: NOW.toISOString() });
    const fetchFn = okFetch();
    await maybeSendDesktopTelemetry({ releaseBuild: false, fetchFn, now: NOW, platformInfo });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(readTelemetryState().id).toBeUndefined();
  });

  it("defaults to a dev build under vitest (import.meta.env.DEV)", async () => {
    seed({ noticeShownAt: NOW.toISOString() });
    const fetchFn = okFetch();
    await maybeSendDesktopTelemetry({ fetchFn, now: NOW, platformInfo });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("turning off persists and blocks the send without creating an ID", async () => {
    setTelemetryEnabled(false);
    expect(JSON.parse(localStorage.getItem(TELEMETRY_KEY)!).enabled).toBe(false);
    const fetchFn = okFetch();
    await maybeSendDesktopTelemetry({ releaseBuild: true, fetchFn, now: NOW, platformInfo });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(readTelemetryState().id).toBeUndefined();
  });

  it("does not send before the notice has been shown", async () => {
    const fetchFn = okFetch();
    await maybeSendDesktopTelemetry({ releaseBuild: true, fetchFn, now: NOW, platformInfo });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(readTelemetryState().id).toBeUndefined();
  });

  it("sends the event once per UTC day and records lastSentDay on 2xx", async () => {
    seed({ noticeShownAt: NOW.toISOString() });
    const fetchFn = okFetch();
    await maybeSendDesktopTelemetry({ releaseBuild: true, fetchFn, now: NOW, platformInfo });
    await maybeSendDesktopTelemetry({ releaseBuild: true, fetchFn, now: NOW, platformInfo });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect((fetchFn.mock.calls[0] as unknown as [string])[0]).toBe(TELEMETRY_ENDPOINT);
    expect(sentBody(fetchFn)).toMatchObject({
      v: 1, app: "desktop", version: "1.2.3", os: "darwin", arch: "arm64",
    });
    expect(readTelemetryState().lastSentDay).toBe("2026-12-07");
    await maybeSendDesktopTelemetry({
      releaseBuild: true, fetchFn, now: new Date("2026-12-08T00:00:01Z"), platformInfo,
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("maps unknown platform and arch to other", async () => {
    seed({ noticeShownAt: NOW.toISOString() });
    const fetchFn = okFetch();
    await maybeSendDesktopTelemetry({
      releaseBuild: true, fetchFn, now: NOW,
      platformInfo: async () => ({ version: "1.2.3", os: "FreeBSD", arch: "riscv64" }),
    });
    expect(sentBody(fetchFn)).toMatchObject({ os: "other", arch: "other" });
  });

  it("sends a simple request: the body parses to the six fields and there is no custom header", async () => {
    seed({ noticeShownAt: NOW.toISOString() });
    const fetchFn = okFetch();
    await maybeSendDesktopTelemetry({ releaseBuild: true, fetchFn, now: NOW, platformInfo });
    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toBeUndefined();
    expect(Object.keys(sentBody(fetchFn)).sort()).toEqual([...TELEMETRY_FIELDS].sort());
  });

  it("stays silent and makes one attempt per UTC day, failed or not", async () => {
    seed({ noticeShownAt: NOW.toISOString() });
    const boom = vi.fn(async () => { throw new Error("offline"); });
    await expect(
      maybeSendDesktopTelemetry({ releaseBuild: true, fetchFn: boom as unknown as typeof fetch, now: NOW, platformInfo }),
    ).resolves.toBeUndefined();
    expect(readTelemetryState().lastSentDay).toBe("2026-12-07");
    const again = okFetch(500);
    await maybeSendDesktopTelemetry({ releaseBuild: true, fetchFn: again, now: NOW, platformInfo });
    expect(boom).toHaveBeenCalledTimes(1);
    expect(again).not.toHaveBeenCalled();
    const next = okFetch(500);
    await maybeSendDesktopTelemetry({
      releaseBuild: true, fetchFn: next, now: new Date("2026-12-08T00:00:01Z"), platformInfo,
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("a Turn off written while the request is in flight survives", async () => {
    seed({ noticeShownAt: NOW.toISOString() });
    const fetchFn = vi.fn(async () => {
      setTelemetryEnabled(false);
      return new Response(null, { status: 204 });
    });
    await maybeSendDesktopTelemetry({
      releaseBuild: true, fetchFn: fetchFn as unknown as typeof fetch, now: NOW, platformInfo,
    });
    expect(readTelemetryState().enabled).toBe(false);
  });

  it("a Turn off written during the platform-info await sends nothing and writes no id", async () => {
    seed({ noticeShownAt: NOW.toISOString() });
    const fetchFn = okFetch();
    await maybeSendDesktopTelemetry({
      releaseBuild: true, fetchFn, now: NOW,
      platformInfo: async () => {
        setTelemetryEnabled(false);
        return { version: "1.2.3", os: "macOS", arch: "aarch64" };
      },
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(readTelemetryState()).toMatchObject({ enabled: false });
    expect(readTelemetryState().id).toBeUndefined();
  });

  it("claims the notice once, and never for a stored opt-out", () => {
    expect(claimTelemetryNotice(NOW)).toBe(true);
    expect(readTelemetryState().noticeShownAt).toBe(NOW.toISOString());
    expect(claimTelemetryNotice(NOW)).toBe(false);
    localStorage.clear();
    setTelemetryEnabled(false);
    expect(claimTelemetryNotice(NOW)).toBe(false);
    expect(readTelemetryState().noticeShownAt).toBeUndefined();
  });

  it("reports locked only for a dev build; a stored off is an ordinary toggle", () => {
    expect(getTelemetryState({ releaseBuild: false })).toMatchObject({
      enabled: false, reason: "dev-build", locked: true,
    });
    setTelemetryEnabled(false);
    expect(getTelemetryState({ releaseBuild: true })).toMatchObject({
      enabled: false, reason: "stored-off", locked: false,
    });
    setTelemetryEnabled(true);
    expect(getTelemetryState({ releaseBuild: true })).toMatchObject({
      enabled: true, locked: false,
    });
  });
});
