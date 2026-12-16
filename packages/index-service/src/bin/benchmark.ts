import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { benchmark, drawPassed, manifest } from "../benchmark.js";
import { isEntryScript } from "./util.js";

if (isEntryScript(import.meta.url)) {
  const [file, revision, seed, size, ...extra] = process.argv.slice(2);
  if (!file || !revision || extra.length || (seed === undefined) !== (size === undefined)) {
    throw new Error("Usage: benchmark <manifest.json> <core revision> [seed sample-size]");
  }
  const pool = manifest(JSON.parse(await readFile(file, "utf8")));
  const samples = seed === undefined ? pool : drawPassed(pool, seed, Number(size));
  const report = await benchmark(samples, dirname(resolve(file)), revision);
  const selection = seed === undefined ? undefined : { seed, candidates: pool.length, selected: samples.length };
  console.log(JSON.stringify({ ...report, selection }, null, 2));
  if (report.rows.some(row => Object.values(row.results).some(result => result.flagged === null))) process.exitCode = 2;
}
