import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { benchmark, manifest } from "../benchmark.js";
import { isEntryScript } from "./util.js";

if (isEntryScript(import.meta.url)) {
  const [file, revision] = process.argv.slice(2);
  if (!file || !revision) throw new Error("Usage: benchmark <manifest.json> <core revision>");
  const samples = manifest(JSON.parse(await readFile(file, "utf8")));
  const report = await benchmark(samples, dirname(resolve(file)), revision);
  console.log(JSON.stringify(report, null, 2));
  if (report.rows.some(row => Object.values(row.results).some(result => result.flagged === null))) process.exitCode = 2;
}
