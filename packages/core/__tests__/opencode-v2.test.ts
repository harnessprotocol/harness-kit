// OpenCode 2 MCP shapes. Vendor doc: https://opencode.ai/docs/mcp-servers
// V1 keeps server names directly under `mcp`; V2 nests them under `mcp.servers`.
import { describe, expect, it } from "vitest";
import {
  detectOpencodeShape,
  readOpenCodeMcpConfig,
} from "../src/codecs/json-opencode.js";
import { readStore } from "../src/observe/read-store.js";
import { getSurface } from "../src/surfaces/registry.js";
import { planStoreWrite } from "../src/write/write-store.js";
import { MockFsProvider } from "./helpers/mock-fs.js";

const MCP = { transport: "stdio" as const, command: "pg-mcp", args: ["--local"] };
const HOME = "/home/user";

const V1_FILE = JSON.stringify({
  mcp: { railway: { type: "local", command: ["railway", "mcp"] } },
});

function projectStore(path: string) {
  return getSurface("opencode").stores.find(
    (s) => s.kind === "mcp-server" && s.scope === "project" && s.path === path,
  )!;
}

describe("detectOpencodeShape", () => {
  it("v2 when mcp.servers is an object", () => {
    expect(detectOpencodeShape({ mcp: { servers: { a: { type: "local", command: ["x"] } } } })).toBe("v2");
  });
  it("v1 when mcp holds entries with type local/remote", () => {
    expect(detectOpencodeShape({ mcp: { a: { type: "remote", url: "https://x" } } })).toBe("v1");
  });
  it("a V1 server literally named 'servers' is still V1", () => {
    expect(detectOpencodeShape({ mcp: { servers: { type: "local", command: ["x"] } } })).toBe("v1");
  });
  it("empty when there is no mcp key or no entries", () => {
    expect(detectOpencodeShape({})).toBe("empty");
    expect(detectOpencodeShape({ mcp: {} })).toBe("empty");
    expect(detectOpencodeShape(null)).toBe("empty");
  });
});

describe("OpenCode 2 MCP writes", () => {
  it("keeps V1 shape when file has V1 entries", async () => {
    const fs = new MockFsProvider({ "/home/user/opencode.json": V1_FILE });
    const plan = await planStoreWrite(fs, projectStore("opencode.json"), "/home/user/opencode.json", {
      kind: "mcp-server",
      name: "postgres",
      value: MCP,
    });
    if (!plan.supported) throw new Error(plan.reason);
    const after = JSON.parse(plan.changes[0]!.after!);
    expect(after.mcp.servers).toBeUndefined();
    expect(after.mcp.railway).toBeDefined();
    expect(after.mcp.postgres).toMatchObject({ type: "local", command: ["pg-mcp", "--local"] });
  });

  it("writes V2 into an empty file", async () => {
    const fs = new MockFsProvider({ "/home/user/opencode.json": "{}" });
    const plan = await planStoreWrite(fs, projectStore("opencode.json"), "/home/user/opencode.json", {
      kind: "mcp-server",
      name: "postgres",
      value: MCP,
    });
    if (!plan.supported) throw new Error(plan.reason);
    const after = JSON.parse(plan.changes[0]!.after!);
    expect(after.mcp.servers.postgres).toMatchObject({ type: "local", command: ["pg-mcp", "--local"] });
    expect(after.mcp.postgres).toBeUndefined();
  });

  it("writes V2 when the file does not exist", async () => {
    const fs = new MockFsProvider();
    const plan = await planStoreWrite(fs, projectStore("opencode.json"), "/home/user/opencode.json", {
      kind: "mcp-server",
      name: "postgres",
      value: MCP,
    });
    if (!plan.supported) throw new Error(plan.reason);
    expect(JSON.parse(plan.changes[0]!.after!).mcp.servers.postgres).toBeDefined();
  });

  it("adds to an existing V2 file and keeps its comments", async () => {
    const text = `{
  // my servers
  "mcp": { "servers": { "a": { "type": "local", "command": ["a"] } } }
}
`;
    const fs = new MockFsProvider({ "/home/user/opencode.json": text });
    const plan = await planStoreWrite(fs, projectStore("opencode.json"), "/home/user/opencode.json", {
      kind: "mcp-server",
      name: "postgres",
      value: MCP,
    });
    if (!plan.supported) throw new Error(plan.reason);
    const after = plan.changes[0]!.after!;
    expect(after).toContain("// my servers");
    expect(after).toContain('"postgres"');
  });

  it("writes {env:NAME} refs", async () => {
    const fs = new MockFsProvider();
    const plan = await planStoreWrite(fs, projectStore("opencode.json"), "/home/user/opencode.json", {
      kind: "mcp-server",
      name: "api",
      value: { transport: "http", url: "https://x/mcp", headers: { Authorization: "Bearer ${TOKEN}" } },
    });
    if (!plan.supported) throw new Error(plan.reason);
    const after = JSON.parse(plan.changes[0]!.after!);
    expect(after.mcp.servers.api).toEqual({
      type: "remote",
      url: "https://x/mcp",
      headers: { Authorization: "Bearer {env:TOKEN}" },
    });
  });

  it("removes from a V1 file without creating mcp.servers", async () => {
    const fs = new MockFsProvider({ "/home/user/opencode.json": V1_FILE });
    const plan = await planStoreWrite(fs, projectStore("opencode.json"), "/home/user/opencode.json", {
      kind: "mcp-server",
      name: "railway",
      value: null,
    });
    if (!plan.supported) throw new Error(plan.reason);
    const after = JSON.parse(plan.changes[0]!.after!);
    expect(after.mcp?.railway).toBeUndefined();
    expect(after.mcp?.servers).toBeUndefined();
  });
});

describe("OpenCode 2 MCP reads", () => {
  const JSONC = `{
  // OpenCode config with comments
  "mcp": {
    "servers": {
      "docs": { "type": "remote", "url": "https://docs.example.com/mcp", }, // trailing comma
      "local": { "type": "local", "command": ["npx", "-y", "srv"], "environment": { "K": "{env:K}" } }
    }
  }
}`;

  it("reads opencode.jsonc with comments", () => {
    const result = readOpenCodeMcpConfig(JSONC);
    expect(result.skipped).toEqual([]);
    expect(result.entries.map((e) => e.name).sort()).toEqual(["docs", "local"]);
    expect(result.entries.find((e) => e.name === "local")!.value).toEqual({
      transport: "stdio",
      command: "npx",
      args: ["-y", "srv"],
      env: { K: "${K}" },
    });
  });

  it("registry declares opencode.jsonc stores and readStore parses them", async () => {
    const store = projectStore("opencode.jsonc");
    expect(store.formatId).toBe("json-opencode");
    const fs = new MockFsProvider({ "/home/user/opencode.jsonc": JSONC });
    const result = await readStore(fs, store, "/home/user/opencode.jsonc");
    expect(result.entries).toHaveLength(2);
  });

  it("disabled:true reads as disabled in V2, enabled:false in V1", () => {
    const v2 = readOpenCodeMcpConfig(
      JSON.stringify({ mcp: { servers: { off: { type: "local", command: ["x"], disabled: true }, on: { type: "local", command: ["y"] } } } }),
    );
    expect(v2.entries.find((e) => e.name === "off")!.value).toMatchObject({ enabled: false });
    expect("enabled" in (v2.entries.find((e) => e.name === "on")!.value as object)).toBe(false);

    const v1 = readOpenCodeMcpConfig(
      JSON.stringify({ mcp: { off: { type: "local", command: ["x"], enabled: false } } }),
    );
    expect(v1.entries[0]!.value).toMatchObject({ enabled: false });

    // Each flag belongs to its own shape.
    const crossed = readOpenCodeMcpConfig(
      JSON.stringify({ mcp: { servers: { a: { type: "local", command: ["x"], enabled: false } } } }),
    );
    expect("enabled" in (crossed.entries[0]!.value as object)).toBe(false);
  });

  it("V2 file with the V1 location untouched reads only servers", () => {
    const result = readOpenCodeMcpConfig(JSON.stringify({ mcp: { servers: { a: { type: "local", command: ["x"] } } } }));
    expect(result.entries.map((e) => e.name)).toEqual(["a"]);
  });
});
