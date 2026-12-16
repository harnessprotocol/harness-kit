import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import tar from "tar-stream";
import { describe, expect, it } from "vitest";
import { benchmark, drawPassed, manifest, parseReport, pairedSummary, summarize, type Run, type Runner, type Sample } from "../src/benchmark.js";

function row(label: Run["label"], hits: (boolean | null)[]): Run {
  const [firstPass, skillspector, cisco] = hits.map(flagged => ({ flagged }));
  return { id: "test", label, kind: "skill", sha256: "", contentSha256: "", results: { firstPass, skillspector, cisco } };
}

describe("SR-1 rules benchmark", () => {
  it("tracks recall, false alarms, unions and incomplete runs with separate denominators", () => {
    const stats = summarize([
      row("malicious", [false, true, null]), row("malicious", [false, false, false]),
      row("benign", [true, false, false]), row("benign", [false, false, null]),
      row("unlabelled", [true, true, true]),
    ]);
    expect(stats.firstPass).toMatchObject({ recall: 0, falsePositiveRate: 0.5, flagged: 2 });
    expect(stats.skillspector).toMatchObject({ recall: 0.5, falsePositiveRate: 0 });
    expect(stats.cisco).toMatchObject({ unavailable: 2, tn: 1, fn: 1 });
    expect(stats.eitherExternal).toMatchObject({ unavailable: 1, tp: 1, fn: 1 });
    expect(stats.any).toMatchObject({ tp: 1, fn: 1, fp: 1, tn: 0, unavailable: 1 });
    expect(summarize([]).any).toMatchObject({ recall: null, falsePositiveRate: null });
  });

  it("counts partial coverage and rejects failed, missing and unknown verdicts", () => {
    const report = { max_severity: "low", findings: [{ severity: "low" }], findings_count: 1, is_safe: true };
    const high = { max_severity: "high", findings: [{ severity: "high" }], findings_count: 1, is_safe: false };
    expect(() => parseReport("cisco", { ...report, error: "stopped" }, false)).toThrow();
    expect(() => parseReport("cisco", { ...report, findings_count: 0 }, false)).toThrow();
    expect(() => parseReport("cisco", { ...report, max_severity: "high" }, false)).toThrow();
    expect(() => parseReport("cisco", { ...high, is_safe: true }, false)).toThrow();
    expect(() => parseReport("cisco", { results: [{ ...report, errors: ["failed"] }] }, true)).toThrow();
    expect(parseReport("cisco", { results: [report, high] }, true))
      .toEqual({ flagged: true, partial: true });
    expect(parseReport("skillspector", { execution_successful: true, issues: [{ severity: "CRITICAL" }] }, false))
      .toEqual({ flagged: true, partial: true });
    expect(() => parseReport("skillspector", { execution_successful: false, issues: [] }, false)).toThrow();
    expect(() => parseReport("cisco", { results: [] }, true)).toThrow();
    expect(() => parseReport("cisco", { max_severity: "unexpected" }, false)).toThrow();
  });

  it("bounds missing labels and compares all engines on the same complete cases", () => {
    const cases = [row("malicious", [false, true, false]), row("malicious", [false, null, false]),
      row("benign", [false, false, false]), row("unlabelled", [true, false, true])];
    cases[2].results.cisco.partial = true;
    expect(summarize(cases).any).toMatchObject({
      tp: 1, tn: 0, fn: 0, recall: null, falsePositiveRate: null, unavailable: 2,
      unknown: { benign: 1, malicious: 1, unlabelled: 0 }, partialByLabel: { benign: 1 },
      recallBounds: { lower: 0.5, upper: 1 }, falsePositiveRateBounds: { lower: 0, upper: 1 },
    });
    expect(pairedSummary(cases).firstPass).toMatchObject({ total: 2, recall: 0, falsePositiveRate: null });
    expect(pairedSummary(cases).any).toMatchObject({ total: 2, recall: 1, flagged: 2 });
    cases[2].results.cisco.flagged = true;
    expect(summarize(cases).any).toMatchObject({ fp: 1, partial: 1, falsePositiveRate: 1 });
  });

  it("draws reproducible samples from an explicitly passed pool only", () => {
    const pool = Array.from({ length: 10 }, (_, i) => ({
      id: String(i), kind: "skill", archive: i + ".tar.gz", firstPass: "passed",
      label: "unlabelled", sha256: String(i).repeat(64),
    }));
    const draw = drawPassed(pool, "week1", 4);
    expect(new Set(draw.map(item => item.id)).size).toBe(4);
    expect(drawPassed([...pool].reverse(), "week1", 4)).toEqual(draw);
    expect(drawPassed(pool, "week2", 4)).not.toEqual(draw);
    expect(() => drawPassed(pool, "week1", 11)).toThrow();
    expect(() => drawPassed([{ ...pool[0], firstPass: "warning" }], "week1", 1)).toThrow();
    expect(() => drawPassed([{ ...pool[0], label: "benign" }], "week1", 1)).toThrow();
  });

  it("requires distinct, digest-pinned samples and explicit labels", () => {
    const entry = { id: "one", kind: "plugin", label: "benign", archive: "one.tar.gz", sha256: "b".repeat(64) };
    expect(() => manifest([entry, { ...entry, id: "two" }])).toThrow();
    expect(() => manifest([{ ...entry, archive: "../other.tar.gz" }])).toThrow();
    expect(() => manifest([{ ...entry, label: "probably" }])).toThrow();
  });

  it.each(["skill", "plugin"] as const)("runs the first pass on %s bytes and handles nonzero exits without executing sample scripts", async kind => {
    const folder = await mkdtemp(join(tmpdir(), "benchmark-test-"));
    try {
      const pack = tar.pack();
      const chunks: Buffer[] = [];
      const done = new Promise<void>(resolve => pack.on("end", resolve));
      pack.on("data", (bytes: Buffer) => chunks.push(bytes));
      if (kind === "plugin") pack.entry({ name: "sample/.claude-plugin/plugin.json" }, '{"name":"fixture","version":"1.0.0"}');
      pack.entry({ name: "sample/SKILL.md" }, "---\nname: fixture\ndescription: Read a sentence\n---\nHello.\n");
      const marker = join(folder, "unexpected");
      pack.entry({ name: "sample/example.sh", mode: 0o755 }, '#!/bin/sh\ntouch "' + marker + '"\n');
      pack.finalize();
      await done;
      const bytes = gzipSync(Buffer.concat(chunks));
      const sample: Sample = { id: "one", archive: "one.tar.gz", kind, label: "benign",
        sha256: createHash("sha256").update(bytes).digest("hex") };
      await writeFile(join(folder, sample.archive), bytes);
      const seen: string[] = [];
      const run: Runner = async (command, args, cwd) => {
        if (args[0] === "--version") return "example 1.2.3";
        seen.push(cwd);
        const text = await readFile(join(args[1], "SKILL.md"), "utf8");
        if (!text.includes("Hello.")) throw new Error("wrong sample");
        if (command === "skillspector") {
          if (!args.includes("--no-llm")) throw new Error("missing rules flag");
          await writeFile(args.at(-1)!, JSON.stringify({ execution_successful: true, issues: [{ severity: "HIGH" }] }));
          throw Object.assign(new Error("findings"), { code: 1 });
        }
        return ""; // missing report
      };
      const result = await benchmark([sample], folder, "test", run);
      expect(result.rows[0].results).toMatchObject({ firstPass: { flagged: false }, skillspector: { flagged: true }, cisco: { flagged: null } });
      expect(seen).toHaveLength(2);
      for (const path of [marker, ...seen]) await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(benchmark([{ ...sample, sha256: "0".repeat(64) }], folder, "test", run)).rejects.toThrow("hash mismatch");
      expect(seen).toHaveLength(2);
      const abnormal: Runner = async (...args) => {
        try { return await run(...args); } catch { throw Object.assign(new Error("crash"), { code: 2 }); }
      };
      expect((await benchmark([sample], folder, "test", abnormal)).rows[0].results.skillspector.flagged).toBeNull();
      const repacked = gzipSync(Buffer.concat(chunks), { level: 0 });
      const duplicate = { ...sample, id: "other", archive: "two.tar.gz",
        sha256: createHash("sha256").update(repacked).digest("hex") };
      await writeFile(join(folder, duplicate.archive), repacked);
      await expect(benchmark([sample, duplicate], folder, "test", run)).rejects.toThrow("duplicate extracted");
    } finally { await rm(folder, { recursive: true, force: true }); }
  });
});
