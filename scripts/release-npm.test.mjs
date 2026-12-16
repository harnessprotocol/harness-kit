import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const { parse } = createRequire(new URL("../apps/cli/package.json", import.meta.url))("yaml");
const workflow = parse(readFileSync(".github/workflows/release.yml", "utf8"));
const { jobs } = workflow;
const version = "0.20.0";
const name = "@harnessprotocol/cli";
const manifest = (v = version, tag = "latest") => ({
  name, versions: { [v]: { name, version: v, dist: { integrity: "sha512-tested" } } },
  "dist-tags": { [tag]: v },
});

// The registry, npm and clock are stubs. A test must never perform a publish.
function run(t, metadata, mode = "status", env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "release-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stub = (file, body) => writeFileSync(join(dir, file), "#!/bin/sh\n" + body + "\n", { mode: 0o755 });
  stub("curl", 'test "$OFFLINE" != 1 || exit 22; echo "$METADATA"');
  stub("sleep", "exit 0");
  stub("npm", `if [ "$1" = pack ] && [ "$REPACKED" = 1 ]; then
    printf changed > "harnessprotocol-cli-$VERSION.tgz"
    exit 0
  fi
  exit 99`);
  const child = spawnSync("bash", [resolve("scripts/release-npm.sh"), mode], {
    encoding: "utf8", cwd: dir, env: {
      PATH: dir + ":" + process.env.PATH, VERSION: version, INTEGRITY: "sha512-tested",
      METADATA: JSON.stringify(metadata), ...env,
    },
  });
  assert.ifError(child.error);
  return child.status;
}

test("only approved matching bytes on the correct channel may pass", t => {
  assert.equal(run(t, manifest()), 0);
  assert.equal(run(t, manifest(), "status", { INTEGRITY: "sha512-other" }), 1);
  assert.equal(run(t, manifest(version, "next")), 3);
  const pre = "0.20.0-rc.1";
  assert.equal(run(t, manifest(pre, "next"), "status", { VERSION: pre }), 0);
  assert.equal(run(t, manifest(pre), "status", { VERSION: pre }), 3);
});

test("only an absent version permits staging, never an outage or invalid packument", t => {
  assert.equal(run(t, manifest("0.19.0")), 2);
  assert.equal(run(t, manifest(), "status", { OFFLINE: "1" }), 1);
  assert.equal(run(t, {}), 1);
  assert.equal(run(t, { ...manifest(), name: "other" }), 1);
  assert.equal(run(t, manifest(), "status", { VERSION: "0.20.0\nother" }), 1);
});

test("timeout, changed bytes and a failed registry download block distribution", t => {
  assert.equal(run(t, manifest("0.19.0"), "wait"), 1);
  assert.equal(run(t, manifest(), "wait", { INTEGRITY: "wrong" }), 1);
  assert.equal(run(t, manifest(), "wait"), 99);
  assert.equal(run(t, manifest(), "wait", { REPACKED: "1" }), 1);
});

test("the manual run assembles everything without staging or distributing", () => {
  assert.deepEqual(workflow.on.push.tags, ["v*"]);
  assert.ok(workflow.on.workflow_dispatch);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  for (const job of ["stage-npm", "verify-npm", "release"]) {
    assert.equal(jobs[job].if, "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')");
  }
  for (const [id, job] of Object.entries(jobs)) {
    if (job.permissions?.["id-token"] === "write") assert.equal(id, "stage-npm");
    if (job.permissions?.contents === "write" || job.permissions?.actions === "write") assert.equal(id, "release");
    for (const step of job.steps ?? []) {
      if (/npm stage publish/.test(step.run)) assert.equal(id, "stage-npm");
      if (/gh release create|git push|gh workflow run/.test(step.run)) assert.equal(id, "release");
      if (step.run) assert.equal(spawnSync("bash", ["-n"], { input: step.run }).status, 0, step.name);
    }
  }
  const stage = jobs["stage-npm"].steps.find(s => s.run?.includes("npm stage publish")).run;
  assert.match(stage, /--tag next/);
  assert.doesNotMatch(stage, /--tag latest/);
  assert.ok(jobs.release.steps.some(s => s.run?.includes("--prerelease")));
  for (const name of ["Update Homebrew tap", "Deploy the docs site to production"]) {
    assert.equal(jobs.release.steps.find(s => s.name === name).if,
      "github.event_name == 'push' && !contains(needs.prepare.outputs.version, '-')");
  }
  assert.ok(jobs.assemble.needs.includes("build-cli-npm"));
  assert.ok(jobs["stage-npm"].needs.includes("assemble"));
  assert.ok(jobs["verify-npm"].needs.includes("stage-npm"));
  assert.ok(jobs.release.needs.includes("verify-npm"));
  assert.ok(jobs.release.steps.some(s => s.run?.includes("--verify-tag --notes-file")));
});
