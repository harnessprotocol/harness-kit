import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TELEMETRY_FIELDS, validateEvent } from "@harness-kit/core";
import {
  maybeSendTelemetry,
  telemetryCommand,
  TELEMETRY_ENDPOINT,
  NOTICE,
} from "../src/commands/telemetry.js";

let dir: string;
let statePath: string;
let stderr: string[];
let fetchFn: ReturnType<typeof vi.fn>;
const ok = () => Promise.resolve(new Response(null, { status: 204 }));
const day1 = new Date("2026-12-07T10:00:00Z");
const day2 = new Date("2026-12-08T00:00:01Z");

function run(opts: { env?: Record<string, string>; now?: Date; releaseBuild?: boolean } = {}) {
  return maybeSendTelemetry({
    env: opts.env ?? {},
    statePath,
    version: "0.2.0",
    releaseBuild: opts.releaseBuild ?? true,
    fetchFn: fetchFn as unknown as typeof fetch,
    now: opts.now ?? day1,
    stderr: (s) => stderr.push(s),
  });
}
const readState = () => JSON.parse(readFileSync(statePath, "utf8"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hk-telemetry-"));
  statePath = join(dir, ".harness", "telemetry.json");
  stderr = [];
  fetchFn = vi.fn(ok);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("opt-outs", () => {
  for (const [name, env] of [
    ["DO_NOT_TRACK=1", { DO_NOT_TRACK: "1" }],
    ["HARNESS_TELEMETRY=0", { HARNESS_TELEMETRY: "0" }],
    ["CI", { CI: "true" }],
  ] as const) {
    it(`${name}: sends nothing, prints nothing, creates no state`, async () => {
      await run({ env });
      expect(fetchFn).not.toHaveBeenCalled();
      expect(stderr).toEqual([]);
      expect(existsSync(statePath)).toBe(false);
      expect(existsSync(join(dir, ".harness"))).toBe(false);
    });
  }

  it("non-release build sends nothing and creates no state", async () => {
    await run({ releaseBuild: false });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(existsSync(statePath)).toBe(false);
  });

  it("env opt-out with an existing id: nothing sent, state file untouched", async () => {
    mkdirSync(join(dir, ".harness"));
    const before = '{"id":"11111111-1111-4111-8111-111111111111","noticeShownAt":"x"}\n';
    writeFileSync(statePath, before);
    await run({ env: { DO_NOT_TRACK: "1" } });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(readFileSync(statePath, "utf8")).toBe(before);
  });

  it("stored off: sends nothing, prints nothing, state untouched", async () => {
    mkdirSync(join(dir, ".harness"));
    const before = '{"enabled":false}\n';
    writeFileSync(statePath, before);
    await run();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(stderr).toEqual([]);
    expect(readFileSync(statePath, "utf8")).toBe(before);
  });
});

describe("first enabled run", () => {
  it("shows the notice once on stderr and records it, but sends nothing", async () => {
    await run();
    expect(stderr.join("")).toBe(NOTICE + "\n");
    expect(NOTICE.split("\n")).toHaveLength(1);
    for (const f of TELEMETRY_FIELDS) expect(NOTICE).toContain(f);
    expect(NOTICE).toContain("DO_NOT_TRACK=1");
    expect(NOTICE).toContain("harness-kit telemetry off");
    expect(NOTICE).toContain("https://harnesskit.ai/docs/telemetry");

    expect(fetchFn).not.toHaveBeenCalled();
    const s = readState();
    expect(typeof s.noticeShownAt).toBe("string");
    expect(s.lastSentDay).toBeUndefined();
  });

  it("the next run sends a valid event and shows no second notice", async () => {
    await run();
    await run();
    expect(stderr).toHaveLength(1);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(TELEMETRY_ENDPOINT);
    expect(url).toBe("https://harnesskit.ai/t");
    expect(init.method).toBe("POST");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    // Simple request: no custom header, so no CORS preflight.
    expect(init.headers).toBeUndefined();
    const body = JSON.parse(init.body);
    expect(validateEvent(body).ok).toBe(true);
    expect(body.app).toBe("cli");
    expect(body.version).toBe("0.2.0");
    const s = readState();
    expect(s.id).toBe(body.id);
    expect(s.lastSentDay).toBe("2026-12-07");
  });

  it("the notice is recorded before the first event can be sent", async () => {
    await run();
    expect(readState().noticeShownAt).toBeTruthy();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("sends nothing if the notice cannot be recorded", async () => {
    mkdirSync(statePath, { recursive: true }); // a directory where the file should be: rename fails
    await run();
    await run();
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("daily gating", () => {
  it("two same-day sending runs send once", async () => {
    await run();
    await run();
    await run({ now: new Date("2026-12-07T23:59:00Z") });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(stderr).toHaveLength(1);
  });

  it("the next UTC day sends again with the same id and no second notice", async () => {
    await run();
    await run();
    const id = readState().id;
    await run({ now: day2 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchFn.mock.calls[1][1].body).id).toBe(id);
    expect(readState().lastSentDay).toBe("2026-12-08");
    expect(stderr).toHaveLength(1);
  });
});

describe("failures are silent and not retried the same day (AC-14)", () => {
  beforeEach(async () => {
    await run(); // notice run
  });

  it("a rejecting fetch resolves, prints nothing more, and still claims the day", async () => {
    fetchFn.mockRejectedValue(new Error("offline"));
    await expect(run()).resolves.toBeUndefined();
    expect(readState().lastSentDay).toBe("2026-12-07");
    expect(stderr).toEqual([NOTICE + "\n"]);
  });

  it("a 500 claims the day too", async () => {
    fetchFn.mockResolvedValue(new Response("boom", { status: 500 }));
    await expect(run()).resolves.toBeUndefined();
    expect(readState().lastSentDay).toBe("2026-12-07");
  });

  it("a failed send is not retried the same day, but is the next UTC day", async () => {
    fetchFn.mockRejectedValue(new Error("offline"));
    await run();
    await run();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await run({ now: day2 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("a throwing fetch implementation (sync) does not escape", async () => {
    fetchFn.mockImplementation(() => {
      throw new Error("sync");
    });
    await expect(run()).resolves.toBeUndefined();
  });
});

describe("a stored opt-out set while a run is in progress is never overwritten", () => {
  it("telemetry off written during the send survives", async () => {
    await run();
    fetchFn.mockImplementation(async () => {
      writeFileSync(statePath, JSON.stringify({ ...readState(), enabled: false }));
      return new Response(null, { status: 204 });
    });
    await run();
    expect(readState().enabled).toBe(false);
  });

  it("telemetry off written while the notice prints survives and nothing is recorded", async () => {
    mkdirSync(join(dir, ".harness"));
    writeFileSync(statePath, "{}");
    await maybeSendTelemetry({
      env: {},
      statePath,
      version: "0.2.0",
      releaseBuild: true,
      fetchFn: fetchFn as unknown as typeof fetch,
      now: day1,
      stderr: () => writeFileSync(statePath, '{"enabled":false}'),
    });
    expect(readState()).toEqual({ enabled: false });
    await run();
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("corrupt state", () => {
  it("is replaced without throwing, with a fresh id and notice", async () => {
    mkdirSync(join(dir, ".harness"));
    writeFileSync(statePath, "{not json");
    await expect(run()).resolves.toBeUndefined();
    const s = readState();
    expect(s.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(stderr).toHaveLength(1);
  });
});

describe("telemetry command", () => {
  const cmd = (sub: "status" | "on" | "off" | "reset", env: Record<string, string> = {}) => {
    const out: string[] = [];
    telemetryCommand(sub, { env, statePath, releaseBuild: true, out: (s) => out.push(s) });
    return out.join("\n");
  };

  it("status reports enabled, the six field names, and no id when none exists; creates nothing", () => {
    const out = cmd("status");
    expect(out).toMatch(/enabled/i);
    expect(out).toContain("default-on");
    for (const f of TELEMETRY_FIELDS) expect(out).toContain(f);
    expect(out).not.toMatch(/install id/i);
    expect(existsSync(statePath)).toBe(false);
  });

  it("status shows the reason and the id when one exists", async () => {
    await run();
    const id = readState().id;
    const out = cmd("status", { DO_NOT_TRACK: "1" });
    expect(out).toMatch(/disabled/i);
    expect(out).toContain("do-not-track");
    expect(out).toContain(id);
  });

  it("off persists enabled:false and later runs send nothing", async () => {
    cmd("off");
    expect(readState().enabled).toBe(false);
    await run();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(stderr).toEqual([]);
  });

  it("on re-enables a stored off", async () => {
    cmd("off");
    cmd("on");
    expect(readState().enabled).toBe(true);
    await run();
    await run();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("reset changes the id and keeps the choice", async () => {
    await run();
    cmd("off");
    const before = readState();
    cmd("reset");
    const after = readState();
    expect(after.id).not.toBe(before.id);
    expect(after.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(after.enabled).toBe(false);
  });

  it("reset with no existing id creates none", () => {
    cmd("reset");
    expect(existsSync(statePath)).toBe(false);
  });
});
