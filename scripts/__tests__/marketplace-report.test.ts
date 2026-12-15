import { describe, expect, it } from "vitest";
import {
  buildReportQueries,
  config,
  decode,
  formatTable,
  markOwnNetwork,
  parseArgs,
  present,
  totals,
  // @ts-expect-error plain .mjs without types
} from "../marketplace-report.mjs";

type Q = { name: string; columns: string[]; sql: string };
const queries = (): Q[] => buildReportQueries({ project: "p", dataset: "d", days: 28 });

describe("buildReportQueries", () => {
  it("is SELECT only", () => {
    for (const q of queries()) {
      expect(q.sql.trim()).toMatch(/^SELECT/i);
      expect(q.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|MERGE|CREATE)\b/i);
    }
  });

  it("lists every selected column, in order", () => {
    for (const q of queries()) {
      const aliases = [...q.sql.matchAll(/\bAS (\w+)/g)].map((m) => m[1]).filter((a) => a !== "STRING");
      const selected = q.name === "daily" ? aliases : [q.columns[0], ...aliases];
      expect(selected).toEqual(q.columns);
    }
  });

  it("keeps your traffic out of everything but the own report", () => {
    for (const q of queries().filter((q) => q.name !== "own")) {
      expect(q.sql).toMatch(/NOT own/);
    }
    expect(queries().find((q) => q.name === "own")!.sql).toMatch(/AND own AND/);
  });

  it("counts browsers from the all-actions row, not by summing actions", () => {
    const daily = queries().find((q) => q.name === "daily")!.sql;
    expect(daily).toMatch(/client = 'browser' AND action = 'all', visitors, 0\)\) AS browsers/);
  });

  it("uses the window it is given", () => {
    const [q] = buildReportQueries({ project: "p", dataset: "d", days: 7 });
    expect(q.sql).toContain("INTERVAL 7 DAY");
    expect(q.sql).toContain("`p.d.daily`");
  });
});

describe("arguments and config", () => {
  it("defaults to 28 days and marking", () => {
    expect(parseArgs([])).toEqual({ days: 28, mark: true });
    expect(parseArgs(["--days", "90", "--no-mark"])).toEqual({ days: 90, mark: false });
  });

  it("refuses a bad window or argument", () => {
    expect(() => parseArgs(["--days", "1; DROP"])).toThrow(/whole number/);
    expect(() => parseArgs(["--days", "0"])).toThrow(/whole number/);
    expect(() => parseArgs(["--all"])).toThrow(/unknown argument/);
  });

  it("refuses a project or dataset that could break out of the table name", () => {
    expect(() => config({ MARKETPLACE_BQ_DATASET: "d`; DROP" })).toThrow(/bad BigQuery dataset/);
    expect(config({}).project).toBe("augustino-platform");
  });
});

describe("display", () => {
  it("decodes ids and search text, and leaves bad encoding as is", () => {
    expect(present("items", [{ item: "gh%3Aa%2Fb", views: 1 }])).toEqual([{ item: "gh:a/b", views: 1 }]);
    expect(present("searches", [{ query: "code+review%21", searches: 2 }])[0].query).toBe("code review!");
    expect(decode("100%")).toBe("100%");
  });

  it("prints columns in the order given", () => {
    const out = formatTable([{ b: 1, a: 2 }], ["b", "a"]);
    expect(out.split("\n")[0]).toBe("b  a");
  });

  it("totals the daily rows", () => {
    expect(totals([{ searches: "2", item_views: "1", install_requests: "0", you: "5" }, { searches: "1", item_views: "0", install_requests: "1", you: "0" }])).toEqual({
      searches: 3,
      item_views: 1,
      install_requests: 1,
      you: 5,
    });
  });
});

describe("markOwnNetwork", () => {
  it("sends one health request with the report's user agent", async () => {
    const calls: [string, RequestInit][] = [];
    const ok = await markOwnNetwork("https://index.test/", async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return new Response("{}");
    });
    expect(ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe("https://index.test/health");
    expect(new Headers(calls[0][1].headers).get("user-agent")).toBe("harness-kit-report");
  });

  it("reports failure instead of throwing", async () => {
    expect(await markOwnNetwork("https://index.test", async () => { throw new Error("offline"); })).toBe(false);
  });
});
