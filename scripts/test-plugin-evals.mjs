#!/usr/bin/env node
// Checks the plugins' eval cases without calling a model.
//
// `claude plugin validate` does not read evals, and a real run costs money. This runs
// `claude plugin eval` against a stand-in API on localhost that answers with the samples in
// plugin-eval-samples.mjs. Each grader has to pass the good answer and fail the bad one.
// It tests the graders. It says nothing about how well a skill works.
//
// Usage: node scripts/test-plugin-evals.mjs [plugin...]

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { samples } from "./plugin-eval-samples.mjs";

const plugins = new URL("../plugins/", import.meta.url).pathname;
const names = process.argv.slice(2);
if (!names.length) names.push(...readdirSync(plugins).filter((name) => existsSync(join(plugins, name, "evals"))));

/** Case name to prompt text. */
function prompts(plugin) {
  const dir = join(plugins, plugin, "evals");
  const cases = readdirSync(dir).filter((name) => existsSync(join(dir, name, "prompt.md")));
  return Object.fromEntries(
    cases.map((name) => [name, readFileSync(join(dir, name, "prompt.md"), "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").trim()]),
  );
}

// Claude Code joins messages that share an id, so each needs its own.
let ids = 0;

const textOf = (message) =>
  typeof message.content === "string" ? message.content : message.content.map((block) => block.text ?? "").join("\n");

/** The next content blocks: the sample's tool calls, one turn each, then its reply. */
function answer(messages, cases, pick) {
  const asked = messages.filter((m) => m.role === "user").map(textOf).join("\n");
  const name = Object.keys(cases).find((key) => asked.includes(cases[key]));
  // No case prompt: this is a critic that rubber-ducky started, or a background request.
  if (!name) return [{ type: "text", text: "Nothing to report." }];
  const { calls = [], reply } = pick(name);
  const turn = calls[messages.filter((m) => m.role === "assistant").length];
  return turn
    ? turn.map(([tool, input]) => ({ type: "tool_use", id: `toolu_${++ids}`, name: tool, input }))
    : [{ type: "text", text: reply }];
}

function send(res, body, content) {
  const stop_reason = content[0].type === "text" ? "end_turn" : "tool_use";
  const message = { id: `msg_${++ids}`, type: "message", role: "assistant", model: body.model, stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 } };
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ...message, content, stop_reason }));
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  event("message_start", { message: { ...message, content: [], stop_reason: null } });
  content.forEach((block, index) => {
    const text = block.type === "text";
    event("content_block_start", { index, content_block: text ? { type: "text", text: "" } : { ...block, input: {} } });
    event("content_block_delta", { index, delta: text
      ? { type: "text_delta", text: block.text }
      : { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
    event("content_block_stop", { index });
  });
  event("message_delta", { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } });
  event("message_stop", {});
  res.end();
}

/** Runs one plugin's suite against the samples of one kind. Returns the cases of the JSON result. */
async function run(plugin, kind) {
  const cases = prompts(plugin);
  const server = createServer((req, res) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      const body = data ? JSON.parse(data) : {};
      if (!body.messages || req.url.includes("count_tokens")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end('{"input_tokens":1}');
      }
      send(res, body, answer(body.messages, cases, (name) => samples[plugin][name][kind]));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  const home = mkdtempSync(join(tmpdir(), "plugin-evals-"));
  const out = join(home, "results.json");
  try {
    let log = "";
    // A bare environment, so that no real key or login can be used.
    const child = spawn(
      "claude",
      ["plugin", "eval", join(plugins, plugin), "--trust-plugin", "--json", out, "--output-dir", join(home, "out"),
        "--no-publish", "--ablation", "none", "--runs", "1", "-j", "4"],
      { env: { PATH: process.env.PATH, HOME: home, ANTHROPIC_API_KEY: "sample", DISABLE_AUTOUPDATER: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}` } },
    );
    child.stdout.on("data", (chunk) => (log += chunk));
    child.stderr.on("data", (chunk) => (log += chunk));
    await new Promise((resolve, reject) => child.on("close", resolve).on("error", reject));
    if (!existsSync(out)) throw new Error(`${plugin}: no result\n${log}`);
    return JSON.parse(readFileSync(out, "utf8")).cases;
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(home, { recursive: true, force: true });
  }
}

const problems = [];
for (const plugin of names) {
  const expected = Object.keys(prompts(plugin));
  const missing = expected.filter((name) => !samples[plugin]?.[name]);
  if (missing.length) {
    problems.push(...missing.map((name) => `${plugin}/${name}: no entry in scripts/plugin-eval-samples.mjs`));
    continue;
  }
  for (const kind of ["good", "bad"]) {
    const results = await run(plugin, kind);
    for (const name of expected) {
      const result = results.find((c) => c.name === name);
      const attempt = result?.arms.with[0];
      if (!attempt || attempt.error) {
        problems.push(`${plugin}/${name}: did not run: ${attempt?.error ?? "the case did not load"}`);
        continue;
      }
      for (const grader of attempt.graders) {
        if (grader.passed !== (kind === "good")) {
          problems.push(`${plugin}/${name}: ${grader.name} ${grader.passed ? "passed" : "failed"} the ${kind} answer (${grader.explanation})`);
        }
      }
    }
  }
  console.log(`checked ${plugin}: ${expected.length} cases`);
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
