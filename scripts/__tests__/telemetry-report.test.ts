import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs without types
import { buildReportQueries } from "../telemetry-report.mjs";
// @ts-expect-error plain .mjs without types
import { buildWranglerConfig, pickDatabaseId } from "../lib/d1.mjs";

type Q = { name: string; sql: string };
const queries = (): Q[] => buildReportQueries();

describe("buildReportQueries", () => {
  it("returns exactly the five reports", () => {
    expect(queries().map((q) => q.name)).toEqual([
      "DAU",
      "WAU",
      "MAU",
      "version share",
      "app split",
    ]);
  });

  it("is SELECT only", () => {
    for (const q of queries()) {
      expect(q.sql.trim()).toMatch(/^SELECT/i);
      expect(q.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|PRAGMA)\b/i);
    }
  });

  it("counts distinct ids against a real SQLite", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(":memory:");
    db.exec(
      readFileSync(new URL("../../functions/migrations/0001_active.sql", import.meta.url), "utf8"),
    );
    const ins = db.prepare("INSERT INTO active VALUES (date('now', ?), ?, ?, ?, 'darwin', 'arm64')");
    ins.run("0 days", "a", "cli", "1.0.0");
    ins.run("0 days", "b", "cli", "1.1.0");
    ins.run("0 days", "a", "desktop", "2.0.0");
    ins.run("-3 days", "a", "cli", "1.0.0");
    ins.run("-10 days", "c", "cli", "1.0.0");
    ins.run("-20 days", "d", "cli", "1.1.0");
    ins.run("-40 days", "e", "cli", "0.9.0");

    const run = (name: string) =>
      db.prepare(queries().find((q) => q.name === name)!.sql).all() as Record<string, unknown>[];
    const num = (r: Record<string, unknown>) => Number(Object.values(r).at(-1));
    const byApp = (rows: Record<string, unknown>[], app: string) =>
      rows.filter((r) => r.app === app);

    const dau = run("DAU");
    expect(dau.length).toBe(4); // today cli, today desktop, -3d cli, -10d cli
    const todayStr = (db.prepare("SELECT date('now') AS d").get() as { d: string }).d;
    const today = dau.filter((r) => r.day === todayStr);
    expect(byApp(today, "cli").map(num)).toEqual([2]);
    expect(byApp(today, "desktop").map(num)).toEqual([1]);

    const wau = run("WAU");
    expect(byApp(wau, "cli").map(num)).toEqual([2]); // a, b
    expect(byApp(wau, "desktop").map(num)).toEqual([1]);

    const mau = run("MAU");
    expect(byApp(mau, "cli").map(num)).toEqual([4]); // a, b, c, d (not e)
    expect(byApp(mau, "desktop").map(num)).toEqual([1]);

    const versions = run("version share");
    const v = (app: string, version: string) =>
      num(versions.find((r) => r.app === app && r.version === version)!);
    expect(v("cli", "1.0.0")).toBe(2); // a, c
    expect(v("cli", "1.1.0")).toBe(2); // b, d
    expect(versions.some((r) => r.version === "0.9.0")).toBe(false);

    const split = run("app split");
    expect(byApp(split, "cli").map(num)).toEqual([4]);
    expect(byApp(split, "desktop").map(num)).toEqual([1]);
    db.close();
  });
});

describe("d1 helpers", () => {
  it("buildWranglerConfig binds DB to the named database", () => {
    const cfg = buildWranglerConfig({ name: "harness-kit-telemetry", id: "abc-123" });
    expect(cfg.d1_databases).toEqual([
      { binding: "DB", database_name: "harness-kit-telemetry", database_id: "abc-123" },
    ]);
    expect(cfg.name).toBeTruthy();
  });

  it("pickDatabaseId finds the id by name", () => {
    const list = [
      { uuid: "u1", name: "other" },
      { uuid: "u2", name: "harness-kit-telemetry" },
    ];
    expect(pickDatabaseId(list, "harness-kit-telemetry")).toBe("u2");
  });

  it("pickDatabaseId names the database when it is missing", () => {
    expect(() => pickDatabaseId([{ uuid: "u1", name: "other" }], "harness-kit-telemetry")).toThrow(
      /harness-kit-telemetry/,
    );
    expect(() => pickDatabaseId([], "x")).toThrow(/x/);
  });
});

async function openDb() {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec(
    readFileSync(new URL("../../functions/migrations/0001_active.sql", import.meta.url), "utf8"),
  );
  return db;
}

describe("window edges", () => {
  it("includes the oldest day of each window and excludes the day before it", async () => {
    const db = await openDb();
    const ins = db.prepare("INSERT INTO active VALUES (date('now', ?), ?, 'cli', '1.0.0', 'darwin', 'arm64')");
    for (const d of [0, 6, 7, 13, 14, 29, 30]) ins.run(`-${d} days`, `id${d}`);

    const run = (name: string) =>
      db.prepare(queries().find((q) => q.name === name)!.sql).all() as Record<string, unknown>[];
    const users = (r: Record<string, unknown>) => Number(r.users);

    // WAU: days 0..6 -> id0, id6 (not id7)
    expect(run("WAU").map(users)).toEqual([2]);
    // MAU: days 0..29 -> id0, id6, id7, id13, id14, id29 (not id30)
    expect(run("MAU").map(users)).toEqual([6]);
    // app split and version share use the same 30-day window
    expect(run("app split").map(users)).toEqual([6]);
    expect(run("version share").map(users)).toEqual([6]);
    // DAU: one row per day, days 0..13 only: id0, id6, id7, id13 (not id14, id29, id30)
    expect(run("DAU")).toHaveLength(4);
    db.close();
  });
});

describe("prune statement", () => {
  it("deletes only rows with day < date('now','-400 days')", async () => {
    // @ts-expect-error plain .mjs without types
    const { SQL } = await import("../telemetry-prune.mjs");
    const db = await openDb();
    const ins = db.prepare("INSERT INTO active VALUES (date('now', ?), ?, 'cli', '1.0.0', 'darwin', 'arm64')");
    ins.run("-399 days", "d399"); // kept
    ins.run("-400 days", "d400"); // kept: not strictly older than the cutoff
    ins.run("-401 days", "d401"); // deleted
    db.exec(SQL);
    const ids = (db.prepare("SELECT id FROM active ORDER BY id").all() as { id: string }[]).map(
      (r) => r.id,
    );
    expect(ids).toEqual(["d399", "d400"]);
    db.close();
  });
});
