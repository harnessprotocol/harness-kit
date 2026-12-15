// Exercise the installed package without accessing the network or a real user profile.
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const cli = resolve(process.argv[2] ?? "apps/cli/dist/index.js");
const suite = new URL("../packages/core/fixtures/protocol-v1/validation.json", import.meta.url);
const cwd = mkdtempSync(join(tmpdir(), "protocol-v1-"));
const home = join(cwd, "home");
mkdirSync(home);
function run(args, expected = 0) {
  const result = spawnSync(cli, args, {
    cwd, encoding: "utf8", timeout: 30_000,
    env: { PATH: process.env.PATH, HOME: home, CI: "true", DO_NOT_TRACK: "1" },
  });
  assert.equal(result.status, expected, args.join(" ") + ": " + (result.error ?? result.stderr + result.stdout));
  return result.stdout;
}
for (const { id, document, error } of JSON.parse(readFileSync(suite, "utf8"))) {
  writeFileSync(join(cwd, "fixture.yaml"), JSON.stringify(document));
  const verdict = JSON.parse(run(["validate", "fixture.yaml", "--json"], error === null ? 0 : 1));
  assert.equal(verdict.valid, error === null, id);
  if (error === "undeclared-env") assert.match(verdict.errors.join(" "), /undeclared/, id);
  if (error === "duplicate-name") assert.match(verdict.errors.join(" "), /duplicate/, id);
  console.log("PASS", id);
}

// Exercise the first transfer against the installed binary, including its
// bundled schemas, project-relative skill source and transaction manifest.
const source = join(cwd, ".claude/skills/review");
const skill = "---\nname: review\ndescription: Review changes\n---\n# Review\n";
const instructions = "Keep commits small.\n";
mkdirSync(source, { recursive: true });
writeFileSync(join(source, "SKILL.md"), skill);
writeFileSync(join(cwd, "CLAUDE.md"), instructions);
run(["capture", "--yes"]);
run(["capture", "--portable", "--yes"]);
run(["validate", "harness.portable.yaml"]);
assert.match(readFileSync(join(cwd, "harness.portable.yaml"), "utf8"), /^version: "1"$/m);
const target = ["--target", "codex"];
const dest = join(cwd, "AGENTS.md");
const deployed = join(cwd, ".agents/skills/review/SKILL.md");
run(["apply", ...target]);
assert.ok(!existsSync(dest) && !existsSync(deployed));
run(["apply", ...target, "--yes"]);
const text = readFileSync(dest, "utf8");
assert.ok(text.includes(instructions.trim()));
assert.equal(readFileSync(deployed, "utf8"), skill);
const check = ["check", ...target, "--json"];
assert.deepEqual(JSON.parse(run(check)).changes.map(c => [c.kind, c.status]), [["instruction", "ok"], ["skill", "ok"]]);
assert.deepEqual(JSON.parse(run(["apply", ...target, "--json"])).files, []);
writeFileSync(dest, text.replace("small", "focused"));
assert.equal(JSON.parse(run(check, 1)).drifted, true);
writeFileSync(dest, text);
run(["rollback", "--yes"]);
assert.ok(!existsSync(dest) && !existsSync(deployed));
assert.equal(readFileSync(join(source, "SKILL.md"), "utf8"), skill);
assert.equal(readFileSync(join(cwd, "CLAUDE.md"), "utf8"), instructions);
console.log("PASS capture, export, preview, apply, check, repeat, detect drift and roll back");
