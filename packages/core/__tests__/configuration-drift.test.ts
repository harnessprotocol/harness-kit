import { expect, it } from "vitest";
import { compile } from "../src/compile/compile.js";
import { checkCompiled } from "../src/compile/check.js";
import { parseHarness } from "../src/parser/parse-harness.js";
import { MockFsProvider } from "./helpers/mock-fs.js";

const yaml = `version: "1"
metadata: {name: audit, description: Test managed entries}
mcp-servers:
  docs: {transport: stdio, command: demo}
permissions:
  tools: {deny: [Example]}
`;
const { config } = parseHarness(yaml);

it("checks managed settings while ignoring other servers and unrelated settings", async () => {
  const fs = new MockFsProvider();
  await compile(yaml, ["claude-code"], fs, { force: true });
  const check = () => checkCompiled(config, ["claude-code"], fs);
  const settings = "/project/.claude/settings.json";
  const mcp = "/project/.mcp.json";
  const doc = JSON.parse(await fs.readFile(mcp));
  doc.mcpServers.local = { command: "other" };
  await fs.writeFile(mcp, JSON.stringify(doc));
  await fs.writeFile(settings, JSON.stringify({ permissions: { deny: ["Example"], defaultMode: "default" } }));
  expect((await check()).entries.map(e => e.status)).toEqual(["ok", "ok"]);
  delete doc.mcpServers.docs;
  await fs.writeFile(mcp, JSON.stringify(doc));
  await fs.writeFile(settings, JSON.stringify({ permissions: { deny: [] } }));
  const changed = await check();
  expect(changed.hasDrift).toBe(true);
  expect(changed.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({kind: "mcp-server", status: "missing"}),
    expect.objectContaining({kind: "permissions", status: "drift"}),
  ]));
});

it("distinguishes deliberate skips and unsupported settings from checked entries", async () => {
  const fs = new MockFsProvider();
  const report = await checkCompiled({ ...config, instructions: { "import-mode": "skip", operational: "Example" } }, ["codex"], fs);
  expect(report.hasDrift).toBe(false);
  expect(report.entries.map(e => e.status)).toEqual(["skipped", "unsupported", "unsupported"]);
});

it("detects and removes stale grants without dropping unrelated settings", async () => {
  const path = "/project/.claude/settings.json";
  const fs = new MockFsProvider({ [path]: JSON.stringify({ permissions: { defaultMode: "default" } }) });
  const broad = yaml.replace("deny: [Example]", "allow: [Read], deny: [Example]") + "  paths: {writable: [sql/]}\n";
  await compile(broad, ["claude-code"], fs, { force: true });
  expect((await checkCompiled(config, ["claude-code"], fs)).hasDrift).toBe(true);
  await compile(yaml, ["claude-code"], fs, { force: true });
  expect(JSON.parse(await fs.readFile(path)).permissions).toEqual({ defaultMode: "default", deny: ["Example"] });
  expect((await checkCompiled(config, ["claude-code"], fs)).hasDrift).toBe(false);
});

it("does not create empty settings for unsupported rules", async () => {
  const fs = new MockFsProvider();
  await compile(yaml.replace("deny:", "ask:"), ["claude-code"], fs, { force: true });
  expect(await fs.exists("/project/.claude/settings.json")).toBe(false);
});
