import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  TELEMETRY_FIELDS,
  buildEvent,
  resolveTelemetry,
  utcDay,
  validateEvent,
} from "../src/telemetry/index.js";
import { readState, writeState } from "../src/telemetry/state.js";

const rel = { releaseBuild: true };
const ID = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
const good = { v: 1, id: ID, app: "cli", version: "0.2.0", os: "darwin", arch: "arm64" };

describe("resolveTelemetry", () => {
  it.each(["1", "TRUE", "true"])("DO_NOT_TRACK=%s opts out", (v) => {
    expect(resolveTelemetry({ env: { DO_NOT_TRACK: v }, ...rel })).toEqual({ enabled: false, reason: "do-not-track" });
  });
  it("ignores DO_NOT_TRACK=0", () => {
    expect(resolveTelemetry({ env: { DO_NOT_TRACK: "0" }, ...rel })).toEqual({ enabled: true, reason: "default-on" });
  });
  it.each(["off", "0", "false", "OFF"])("HARNESS_TELEMETRY=%s opts out", (v) => {
    expect(resolveTelemetry({ env: { HARNESS_TELEMETRY: v }, ...rel })).toEqual({ enabled: false, reason: "env-off" });
  });
  it("CI=true opts out", () => {
    expect(resolveTelemetry({ env: { CI: "true" }, ...rel }).reason).toBe("ci");
  });
  it("VITEST and NODE_ENV=test opt out", () => {
    expect(resolveTelemetry({ env: { VITEST: "true" }, ...rel }).reason).toBe("test");
    expect(resolveTelemetry({ env: { NODE_ENV: "test" }, ...rel }).reason).toBe("test");
  });
  it("non-release build opts out", () => {
    expect(resolveTelemetry({ env: {}, releaseBuild: false })).toEqual({ enabled: false, reason: "dev-build" });
  });
  it("stored enabled=false opts out", () => {
    expect(resolveTelemetry({ env: {}, stored: { enabled: false }, ...rel })).toEqual({ enabled: false, reason: "stored-off" });
  });
  it("DO_NOT_TRACK wins over everything", () => {
    const r = resolveTelemetry({
      env: { DO_NOT_TRACK: "1", HARNESS_TELEMETRY: "off", CI: "true", VITEST: "1" },
      stored: { enabled: false },
      releaseBuild: false,
    });
    expect(r.reason).toBe("do-not-track");
  });
  it("env-off wins over ci, test, dev-build and stored", () => {
    const r = resolveTelemetry({ env: { HARNESS_TELEMETRY: "0", CI: "1", VITEST: "1" }, stored: { enabled: false }, releaseBuild: false });
    expect(r.reason).toBe("env-off");
  });
  it("defaults on", () => {
    expect(resolveTelemetry({ env: {}, ...rel })).toEqual({ enabled: true, reason: "default-on" });
    expect(resolveTelemetry({ env: {}, stored: { enabled: true }, ...rel }).enabled).toBe(true);
  });
});

describe("buildEvent", () => {
  it("passes known values through", () => {
    expect(buildEvent({ id: ID, app: "cli", version: "0.2.0", platform: "darwin", arch: "arm64" })).toEqual(good);
  });
  it("maps unknown platform and arch to other", () => {
    const e = buildEvent({ id: ID, app: "desktop", version: "0.2.0", platform: "freebsd", arch: "ia32" });
    expect(e.os).toBe("other");
    expect(e.arch).toBe("other");
  });
  it("emits exactly the telemetry fields", () => {
    const e = buildEvent({ id: ID, app: "cli", version: "1.0.0", platform: "linux", arch: "x64" });
    expect(Object.keys(e).sort()).toEqual([...TELEMETRY_FIELDS].sort());
  });
});

describe("validateEvent", () => {
  it("accepts the design event", () => {
    expect(validateEvent(good)).toEqual({ ok: true, event: good });
  });
  it("accepts prerelease semver", () => {
    expect(validateEvent({ ...good, version: "1.2.3-beta.1" }).ok).toBe(true);
  });
  it.each<[string, unknown]>([
    ["extra key", { ...good, extra: "x" }],
    ["missing key", (({ arch: _a, ...r }) => r)(good)],
    ["bad app", { ...good, app: "web" }],
    ["non-v4 id", { ...good, id: "3f2b8c1e-5a4d-1e6f-9b7a-1c2d3e4f5a6b" }],
    ["short version", { ...good, version: "1.0" }],
    ["long version", { ...good, version: "1.0.0-" + "a".repeat(40) }],
    ["v 2", { ...good, v: 2 }],
    ["bad os", { ...good, os: "sunos" }],
    ["bad arch", { ...good, arch: "ia32" }],
    ["null", null],
    ["array", [good]],
    ["string", "x"],
  ])("rejects %s", (_n, body) => {
    expect(validateEvent(body).ok).toBe(false);
  });
});

describe("utcDay", () => {
  it("formats the UTC day", () => {
    expect(utcDay(new Date("2026-12-07T23:59:59Z"))).toBe("2026-12-07");
  });
});

describe("state", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  it("returns {} for missing and garbage files", () => {
    dir = mkdtempSync(join(tmpdir(), "tel-"));
    expect(readState(join(dir, "none.json"))).toEqual({});
    const p = join(dir, "bad.json");
    writeFileSync(p, "{not json");
    expect(readState(p)).toEqual({});
    writeFileSync(p, "[1]");
    expect(readState(p)).toEqual({});
  });
  it("drops wrongly typed fields", () => {
    dir = mkdtempSync(join(tmpdir(), "tel-"));
    const p = join(dir, "s.json");
    writeFileSync(p, JSON.stringify({ id: 5, enabled: "no", lastSentDay: "2026-12-07" }));
    expect(readState(p)).toEqual({ lastSentDay: "2026-12-07" });
  });
  it("round-trips atomically, creating the directory", () => {
    dir = mkdtempSync(join(tmpdir(), "tel-"));
    const p = join(dir, "sub", "t.json");
    const s = { id: ID, noticeShownAt: "2026-12-07T00:00:00.000Z", enabled: false, lastSentDay: "2026-12-07" };
    writeState(p, s);
    expect(readState(p)).toEqual(s);
    expect(readdirSync(join(dir, "sub"))).toEqual(["t.json"]);
    expect(JSON.parse(readFileSync(p, "utf8"))).toEqual(s);
  });
});

describe("purity", () => {
  it("pure modules import nothing from node:", () => {
    for (const f of ["resolve", "event", "validate", "index"]) {
      const src = readFileSync(new URL(`../src/telemetry/${f}.ts`, import.meta.url), "utf8");
      expect(src).not.toMatch(/from\s+["']node:/);
    }
  });
});
