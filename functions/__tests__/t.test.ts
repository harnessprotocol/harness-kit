import { describe, it, expect } from "vitest";
import { onRequestPost } from "../t";
import { utcDay } from "../../packages/core/src/telemetry/event";

const ID = "3f2b8c1e-9a4d-4e6b-8c7a-1d2e3f4a5b6c";
const EVENT = { v: 1, id: ID, app: "cli", version: "0.4.2", os: "darwin", arch: "arm64" };

interface Call {
  sql: string;
  args: unknown[];
}

// Fake D1: records every prepared statement and bound value, and models
// INSERT OR IGNORE on the (day, id, app) key.
function fakeDb(opts: { throws?: boolean } = {}) {
  const calls: Call[] = [];
  const rows = new Map<string, unknown[]>();
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              if (opts.throws) throw new Error("d1 down");
              calls.push({ sql, args });
              const key = `${args[0]}|${args[1]}|${args[2]}`;
              if (!rows.has(key)) rows.set(key, args);
              return { success: true };
            },
          };
        },
      };
    },
  };
  return { db, calls, rows };
}

let ipCounter = 0;
const freshIp = () => `198.51.100.${++ipCounter}`;

function post(db: unknown, body: string, ip = freshIp()) {
  const request = new Request("https://example.test/t", {
    method: "POST",
    headers: { "CF-Connecting-IP": ip, "User-Agent": "secret-agent" },
    body,
  });
  return (onRequestPost as any)({ request, env: { TELEMETRY_DB: db } }) as Promise<Response>;
}

describe("POST /t", () => {
  it("accepts a valid event with 204 and one INSERT OR IGNORE bound with six values", async () => {
    const { db, calls } = fakeDb();
    const res = await post(db, JSON.stringify(EVENT));
    expect(res.status).toBe(204);
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toMatch(/INSERT OR IGNORE INTO active/i);
    expect(calls[0].args).toEqual([utcDay(new Date()), ID, "cli", "0.4.2", "darwin", "arm64"]);
  });

  it("answers 204 for a duplicate and stores one row", async () => {
    const { db, rows } = fakeDb();
    expect((await post(db, JSON.stringify(EVENT))).status).toBe(204);
    expect((await post(db, JSON.stringify(EVENT))).status).toBe(204);
    expect(rows.size).toBe(1);
  });

  it("measures the cap in bytes: 512 passes, 513 fails, multibyte under 512 chars fails", async () => {
    const { db, calls } = fakeDb();
    const base = JSON.stringify(EVENT);
    const at512 = base.padEnd(512, " ");
    expect(new TextEncoder().encode(at512).byteLength).toBe(512);
    expect((await post(db, at512)).status).toBe(204);

    const at513 = base.padEnd(513, " ");
    expect(new TextEncoder().encode(at513).byteLength).toBe(513);
    expect((await post(db, at513)).status).toBe(400);

    const multibyte = base + "é".repeat(250);
    expect(multibyte.length).toBeLessThan(512);
    expect((await post(db, multibyte)).status).toBe(400);
    expect(calls).toHaveLength(1);
  });

  it("rejects invalid JSON with 400", async () => {
    const { db, calls } = fakeDb();
    expect((await post(db, "{not json")).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("rejects an extra field with 400 and no insert", async () => {
    const { db, calls } = fakeDb();
    const res = await post(db, JSON.stringify({ ...EVENT, extra: "x" }));
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("returns 429 on the 61st request from one IP within the hour", async () => {
    const { db } = fakeDb();
    const ip = freshIp();
    for (let i = 0; i < 60; i++) {
      expect((await post(db, JSON.stringify(EVENT), ip)).status).toBe(204);
    }
    expect((await post(db, JSON.stringify(EVENT), ip)).status).toBe(429);
    expect((await post(db, JSON.stringify(EVENT))).status).toBe(204);
  });

  it("returns 503 when D1 throws", async () => {
    const { db } = fakeDb({ throws: true });
    expect((await post(db, JSON.stringify(EVENT))).status).toBe(503);
  });

  it("gives D1 only the six event values, never the IP or headers", async () => {
    const { db, calls } = fakeDb();
    const ip = freshIp();
    await post(db, JSON.stringify(EVENT), ip);
    expect(calls[0].args).toHaveLength(6);
    const flat = JSON.stringify(calls);
    expect(flat).not.toContain(ip);
    expect(flat).not.toContain("secret-agent");
  });
});
