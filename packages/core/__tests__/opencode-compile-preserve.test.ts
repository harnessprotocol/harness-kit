import { describe, it, expect } from "vitest";
import { parse as parseJsonc } from "jsonc-parser";
import { opencodeAdapter } from "../src/adapters/opencode/index.js";
import type { AdapterContext } from "../src/adapters/adapter.js";
import { parseHarness } from "../src/parser/parse-harness.js";
import { MockFsProvider } from "./helpers/mock-fs.js";

// Regressions for the final review's C1 probes: OpenCode compile must edit the
// user's file in place (comments, unmodeled keys and fields survive), write the
// file that exists, refuse a file it cannot parse, and never write a V1
// `permission` map into an OpenCode 2 file.

function ctxFor(fs: MockFsProvider): AdapterContext {
  return { fs, projectRoot: fs.cwd(), homeRoot: "/home/user" };
}

const YAML = `
version: "1"
metadata:
  name: acme
  description: test harness
mcp-servers:
  pg:
    transport: stdio
    command: uvx
    args: ["pg-mcp"]
`;

const YAML_PERMS = `
version: "1"
metadata:
  name: acme
  description: test harness
permissions:
  tools:
    allow: ["git status *"]
    deny: ["git push *"]
`;

const COMMENTED = `{
  // my model choice
  "$schema": "https://opencode.ai/config.json",
  "model": "anthropic/claude",
  "provider": { "anthropic": { "options": {} } },
  "mcp": {
    "servers": {
      "pg": { "type": "local", "command": ["old"], "timeout": 5000, "oauth": false }
    }
  }
}
`;

async function compile(fs: MockFsProvider, yaml = YAML) {
  const { config } = parseHarness(yaml);
  return opencodeAdapter.exportConfig(config, ctxFor(fs));
}

describe("OpenCode compile preserves the user's config (C1)", () => {
  it("keeps comments, model and provider in a commented opencode.json and updates it in place", async () => {
    const fs = new MockFsProvider({ "/project/opencode.json": COMMENTED });
    const plan = await compile(fs);
    const file = plan.files.find((f) => f.path === "opencode.json")!;
    expect(file.action).toBe("update");
    expect(file.content).toContain("// my model choice");
    const doc = parseJsonc(file.content);
    expect(doc.model).toBe("anthropic/claude");
    expect(doc.provider).toEqual({ anthropic: { options: {} } });
    expect(doc.mcp.servers.pg.command).toEqual(["uvx", "pg-mcp"]);
  });

  it("keeps unmodeled fields (timeout, oauth) on an existing entry", async () => {
    const fs = new MockFsProvider({
      "/project/opencode.json": JSON.stringify({
        mcp: { servers: { pg: { type: "local", command: ["old"], timeout: 5000, oauth: false } } },
      }),
    });
    const plan = await compile(fs);
    const doc = JSON.parse(plan.files.find((f) => f.path === "opencode.json")!.content);
    expect(doc.mcp.servers.pg.timeout).toBe(5000);
    expect(doc.mcp.servers.pg.oauth).toBe(false);
    expect(doc.mcp.servers.pg.command).toEqual(["uvx", "pg-mcp"]);
  });

  it("writes opencode.jsonc in a jsonc-only project and creates no opencode.json", async () => {
    const fs = new MockFsProvider({ "/project/opencode.jsonc": COMMENTED });
    const plan = await compile(fs);
    expect(plan.files.some((f) => f.path === "opencode.json")).toBe(false);
    const file = plan.files.find((f) => f.path === "opencode.jsonc")!;
    expect(file.action).toBe("update");
    expect(file.content).toContain("// my model choice");
    expect(parseJsonc(file.content).mcp.servers.pg.timeout).toBe(5000);
  });

  it("refuses an opencode.json that does not parse, with a reason, and leaves it alone", async () => {
    const fs = new MockFsProvider({ "/project/opencode.json": '{ "model": "x", ' + "\n  !!!\n" });
    const plan = await compile(fs);
    expect(plan.files.some((f) => f.path.startsWith("opencode."))).toBe(false);
    expect(plan.warnings.some((w) => w.includes("opencode.json") && w.includes("not valid"))).toBe(true);
  });

  it("refuses when both opencode.json and opencode.jsonc exist", async () => {
    const fs = new MockFsProvider({ "/project/opencode.json": "{}", "/project/opencode.jsonc": "{}" });
    const plan = await compile(fs);
    expect(plan.files.some((f) => f.path.startsWith("opencode."))).toBe(false);
    expect(plan.warnings.some((w) => w.includes("both"))).toBe(true);
  });

  it("creates opencode.json with $schema when no config exists", async () => {
    const fs = new MockFsProvider();
    const plan = await compile(fs);
    const file = plan.files.find((f) => f.path === "opencode.json")!;
    expect(file.action).toBe("create");
    expect(file.content.endsWith("\n")).toBe(true);
    const doc = JSON.parse(file.content);
    expect(doc.$schema).toBe("https://opencode.ai/config.json");
    expect(doc.mcp.servers.pg.command).toEqual(["uvx", "pg-mcp"]);
  });
});

describe("OpenCode compile permissions follow the file's version (C1)", () => {
  it("writes OpenCode 2 `permissions` shell rules, not a V1 `permission` map, into a V2 file", async () => {
    const fs = new MockFsProvider({
      "/project/opencode.json": `{
  // keep me
  "mcp": { "servers": {} },
  "permissions": [
    { "action": "shell", "resource": "*", "effect": "ask" },
    { "action": "shell", "resource": "git push *", "effect": "allow" }
  ]
}
`,
    });
    const plan = await compile(fs, YAML_PERMS);
    const file = plan.files.find((f) => f.path === "opencode.json")!;
    expect(file.content).toContain("// keep me");
    const doc = parseJsonc(file.content);
    expect(doc.permission).toBeUndefined();
    expect(doc.permissions).toEqual([
      { action: "shell", resource: "*", effect: "ask" },
      { action: "shell", resource: "git status *", effect: "allow" },
      { action: "shell", resource: "git push *", effect: "deny" },
    ]);
    expect(plan.warnings.some((w) => w.includes("git push *"))).toBe(true);
  });

  it("writes OpenCode 2 rules into a new file", async () => {
    const fs = new MockFsProvider();
    const plan = await compile(fs, YAML_PERMS);
    const doc = JSON.parse(plan.files.find((f) => f.path === "opencode.json")!.content);
    expect(doc.permission).toBeUndefined();
    expect(doc.permissions).toEqual([
      { action: "shell", resource: "git status *", effect: "allow" },
      { action: "shell", resource: "git push *", effect: "deny" },
    ]);
  });

  it("keeps the V1 `permission.bash` map for a file that holds V1 servers", async () => {
    const fs = new MockFsProvider({
      "/project/opencode.json": JSON.stringify({ mcp: { x: { type: "local", command: ["x"] } } }),
    });
    const plan = await compile(fs, YAML_PERMS);
    const doc = JSON.parse(plan.files.find((f) => f.path === "opencode.json")!.content);
    expect(doc.permissions).toBeUndefined();
    expect(doc.permission.bash).toEqual({ "git status *": "allow", "git push *": "deny" });
  });

  it("skips permissions with a warning when `permissions` is not an array", async () => {
    const fs = new MockFsProvider({ "/project/opencode.json": JSON.stringify({ permissions: { odd: true } }) });
    const plan = await compile(fs, YAML_PERMS);
    const file = plan.files.find((f) => f.path === "opencode.json");
    if (file) expect(JSON.parse(file.content).permissions).toEqual({ odd: true });
    expect(plan.warnings.some((w) => w.includes("permissions") && w.includes("not exported"))).toBe(true);
  });
});

describe("OpenCode import reads OpenCode 2 permission rules", () => {
  it("round-trips compiled `permissions` shell rules back into permissions.tools", async () => {
    const fs = new MockFsProvider({
      "/project/opencode.jsonc": `{
  // c
  "permissions": [
    { "action": "shell", "resource": "git status *", "effect": "allow" },
    { "action": "edit", "resource": "*", "effect": "deny" },
    { "action": "shell", "resource": "git push *", "effect": "deny" },
  ],
}
`,
    });
    const fragments = await opencodeAdapter.importConfig!(ctxFor(fs));
    const perms = fragments.find((f) => f.domain === "permissions")!;
    expect(perms.permissions!.value.value.tools).toEqual({ allow: ["git status *"], deny: ["git push *"] });
    expect(perms.permissions!.value.source.file).toBe("opencode.jsonc");
  });
});
