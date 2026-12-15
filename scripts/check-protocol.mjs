// Exercise the installed package without accessing the network or a real user profile.
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const cli = resolve(process.argv[2] ?? "apps/cli/dist/index.js");
const suite = new URL("../packages/core/fixtures/protocol-v1/validation.json", import.meta.url);
const cwd = mkdtempSync(join(tmpdir(), "protocol-v1-"));
for (const { id, document, error } of JSON.parse(readFileSync(suite, "utf8"))) {
  writeFileSync(join(cwd, "harness.yaml"), JSON.stringify(document));
  const result = spawnSync(cli, ["validate", "harness.yaml", "--json"], {
    cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: cwd, CI: "true", DO_NOT_TRACK: "1" },
  });
  assert.equal(result.status, error === null ? 0 : 1, id + ": " + (result.error ?? result.stderr));
  const verdict = JSON.parse(result.stdout);
  assert.equal(verdict.valid, error === null, id);
  if (error === "undeclared-env") assert.match(verdict.errors.join(" "), /undeclared/, id);
  if (error === "duplicate-name") assert.match(verdict.errors.join(" "), /duplicate/, id);
  console.log("PASS", id);
}
