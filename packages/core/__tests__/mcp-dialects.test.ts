import { describe, expect, it } from "vitest";
import {
  CLAUDE_DIALECT,
  UnsupportedTransportError,
  VSCODE_SERVERS_DIALECT,
  dialectFromShape,
  fromDialect,
  isEntryDisabled,
  toDialect,
} from "../src/surfaces/mcp-dialects.js";
import type { McpDialect } from "../src/surfaces/mcp-dialects.js";
import { translateServer } from "../src/compile/mcp-servers.js";
import { reverseTranslateServer } from "../src/import/read-mcp.js";
import { readStore } from "../src/observe/read-store.js";
import { planStoreWrite } from "../src/write/write-store.js";
import { fromBundle, toBundle } from "../src/definitions/bundle.js";
import { SURFACES } from "../src/surfaces/registry.js";
import type { ConfigStore } from "../src/surfaces/types.js";
import type { McpServer } from "../src/types.js";
import { MockFsProvider } from "./helpers/mock-fs.js";

const BASE: McpDialect = {
  root: ["mcpServers"],
  transport: { field: "type", values: {} },
  urlField: "url",
  command: "string+args",
  envField: "env",
  envRef: "plain",
  supports: ["stdio", "http", "sse", "ws"],
};

const STDIO: McpServer = {
  transport: "stdio",
  command: "npx",
  args: ["-y", "pkg", "${TOKEN}"],
  env: { TOKEN: "${TOKEN}" },
};
const HTTP: McpServer = {
  transport: "http",
  url: "https://x.test/mcp",
  headers: { Authorization: "Bearer ${TOKEN}" },
};
const SSE: McpServer = { transport: "sse", url: "https://x.test/sse" };

describe("claude dialect matches translateServer", () => {
  const fixtures: Array<[string, McpServer, Record<string, unknown>]> = [
    ["stdio bare", { transport: "stdio", command: "uvx" }, { type: "stdio", command: "uvx" }],
    [
      "stdio full",
      STDIO,
      { type: "stdio", command: "npx", args: ["-y", "pkg", "${TOKEN}"], env: { TOKEN: "${TOKEN}" } },
    ],
    ["http with headers", HTTP, { type: "http", url: "https://x.test/mcp", headers: { Authorization: "Bearer ${TOKEN}" } }],
    ["sse", SSE, { type: "sse", url: "https://x.test/sse" }],
    ["ws", { transport: "ws", url: "wss://x.test" }, { type: "ws", url: "wss://x.test" }],
  ];

  for (const [name, server, expected] of fixtures) {
    it(name, () => {
      expect(toDialect(server, CLAUDE_DIALECT)).toEqual(expected);
      expect(translateServer(server)).toEqual(expected);
      expect(fromDialect(expected, CLAUDE_DIALECT)).toEqual(server);
      expect(reverseTranslateServer(expected)).toEqual(server);
    });
  }

  it("vscode dialect rewrites refs and reads them back", () => {
    const entry = toDialect(STDIO, VSCODE_SERVERS_DIALECT);
    expect(entry.env).toEqual({ TOKEN: "${env:TOKEN}" });
    expect(entry.args).toEqual(["-y", "pkg", "${env:TOKEN}"]);
    expect(fromDialect(entry, VSCODE_SERVERS_DIALECT)).toEqual(STDIO);
    expect(translateServer(STDIO, "vscode")).toEqual(entry);
  });

  it("remote claude entry always has type", () => {
    for (const server of [HTTP, SSE]) {
      expect(toDialect(server, CLAUDE_DIALECT).type).toBe(server.transport);
    }
  });
});

describe("tolerant writes", () => {
  it("preserves unknown fields on rewrite", () => {
    const existing = {
      type: "http",
      url: "https://old.test/mcp",
      oauth: { clientId: "abc" },
      tools: ["a", "b"],
      autoApprove: ["a"],
    };
    const out = toDialect(HTTP, CLAUDE_DIALECT, existing);
    expect(out).toMatchObject({
      type: "http",
      url: "https://x.test/mcp",
      oauth: { clientId: "abc" },
      tools: ["a", "b"],
      autoApprove: ["a"],
    });
    // key order of existing fields is kept
    expect(Object.keys(out).slice(0, 2)).toEqual(["type", "url"]);
  });

  it("drops modeled fields the new server no longer has", () => {
    const existing = { type: "stdio", command: "old", args: ["x"], env: { A: "1" }, note: "keep" };
    const out = toDialect(HTTP, CLAUDE_DIALECT, existing);
    expect(out).toEqual({
      type: "http",
      note: "keep",
      url: "https://x.test/mcp",
      headers: { Authorization: "Bearer ${TOKEN}" },
    });
    const noArgs = toDialect({ transport: "stdio", command: "n" }, CLAUDE_DIALECT, existing);
    expect(noArgs).toEqual({ type: "stdio", command: "n", note: "keep" });
  });

  it("does not mutate the existing entry", () => {
    const existing = { type: "stdio", command: "old" };
    toDialect(HTTP, CLAUDE_DIALECT, existing);
    expect(existing).toEqual({ type: "stdio", command: "old" });
  });

  it("refuses unsupported transport", () => {
    const d: McpDialect = { ...BASE, supports: ["stdio", "http"] };
    expect(() => toDialect(SSE, d, undefined, "Zed")).toThrow(UnsupportedTransportError);
    expect(() => toDialect(SSE, d, undefined, "Zed")).toThrow(/sse/);
    expect(() => toDialect(SSE, d, undefined, "Zed")).toThrow(/Zed/);
  });
});

describe("per-dialect round trips", () => {
  function roundTrip(d: McpDialect, server: McpServer): Record<string, unknown> {
    const entry = toDialect(server, d);
    expect(fromDialect(entry, d)).toEqual(server);
    return entry;
  }

  it("transport field (Devin): `transport` key, serverUrl read as legacy alt", () => {
    const d: McpDialect = {
      ...BASE,
      transport: { field: "transport", values: { http: "http", sse: "sse" } },
      urlField: "url",
      altUrlFields: ["serverUrl"],
    };
    expect(roundTrip(d, HTTP)).toMatchObject({ transport: "http", url: "https://x.test/mcp" });
    expect(roundTrip(d, STDIO)).toMatchObject({ transport: "stdio", command: "npx" });
    expect(fromDialect({ serverUrl: "https://legacy.test/mcp" }, d)).toEqual({
      transport: "http",
      url: "https://legacy.test/mcp",
    });
    // an alt field is dropped on rewrite
    const out = toDialect(HTTP, d, { serverUrl: "https://legacy.test/mcp", keep: 1 });
    expect(out).not.toHaveProperty("serverUrl");
    expect(out).toMatchObject({ keep: 1, url: "https://x.test/mcp" });
  });

  it("type value map (Cline streamableHttp)", () => {
    const d: McpDialect = { ...BASE, transport: { field: "type", values: { http: "streamableHttp" } } };
    expect(roundTrip(d, HTTP).type).toBe("streamableHttp");
    expect(roundTrip(d, SSE).type).toBe("sse");
  });

  it("type value map + array command + environment (OpenCode local/remote, {env:X})", () => {
    const d: McpDialect = {
      ...BASE,
      root: ["mcp", "servers"],
      transport: { field: "type", values: { stdio: "local", http: "remote", sse: "remote" } },
      command: "array",
      envField: "environment",
      envRef: "opencode",
      supports: ["stdio", "http"],
    };
    const stdio = roundTrip(d, STDIO);
    expect(stdio).toEqual({
      type: "local",
      command: ["npx", "-y", "pkg", "{env:TOKEN}"],
      environment: { TOKEN: "{env:TOKEN}" },
    });
    expect(roundTrip(d, HTTP)).toEqual({
      type: "remote",
      url: "https://x.test/mcp",
      headers: { Authorization: "Bearer {env:TOKEN}" },
    });
    // bare-command array with no args
    expect(roundTrip(d, { transport: "stdio", command: "solo" })).toEqual({ type: "local", command: ["solo"] });
  });

  it("opencode env refs do not eat a vscode-style ${env:X}", () => {
    const d: McpDialect = { ...BASE, envRef: "opencode" };
    const entry = toDialect({ transport: "stdio", command: "c", env: { A: "${env:A}" } }, d);
    expect(entry.env).toEqual({ A: "${env:A}" });
    expect(fromDialect(entry, d)).toMatchObject({ env: { A: "${env:A}" } });
  });

  it("commandField cmd + envField envs + extraFields (Goose)", () => {
    const d: McpDialect = {
      ...BASE,
      root: ["extensions"],
      transport: { field: "type", values: { stdio: "stdio", http: "streamable_http" } },
      commandField: "cmd",
      envField: "envs",
      supports: ["stdio", "http"],
      disabled: { field: "enabled", invert: true },
      extraFields: { enabled: true },
    };
    const entry = roundTrip(d, STDIO);
    expect(entry).toMatchObject({ cmd: "npx", envs: { TOKEN: "${TOKEN}" }, enabled: true });
    expect(entry).not.toHaveProperty("command");
    // an existing disabled state is not overwritten by the fixed field
    expect(toDialect(STDIO, d, { enabled: false }).enabled).toBe(false);
    expect(isEntryDisabled({ enabled: false }, d)).toBe(true);
    expect(isEntryDisabled({ enabled: true }, d)).toBe(false);
    expect(isEntryDisabled({}, d)).toBe(false);
  });

  it("disabled polarity: field `disabled` without invert", () => {
    const d: McpDialect = { ...BASE, disabled: { field: "disabled", invert: false } };
    expect(isEntryDisabled({ disabled: true }, d)).toBe(true);
    expect(isEntryDisabled({ disabled: false }, d)).toBe(false);
  });

  it("urlField serverUrl, no transport field (Antigravity)", () => {
    const d: McpDialect = { ...BASE, transport: { field: null, values: {} }, urlField: "serverUrl", supports: ["stdio", "http"] };
    const entry = roundTrip(d, HTTP);
    expect(entry).not.toHaveProperty("type");
    expect(entry).toHaveProperty("serverUrl");
    expect(roundTrip(d, STDIO)).not.toHaveProperty("type");
  });

  it("sseUrlField (Gemini/Qwen): httpUrl for http, url for sse", () => {
    const d: McpDialect = {
      ...BASE,
      transport: { field: null, values: {} },
      urlField: "httpUrl",
      sseUrlField: "url",
      supports: ["stdio", "http", "sse"],
    };
    expect(roundTrip(d, HTTP)).toMatchObject({ httpUrl: "https://x.test/mcp" });
    const sse = roundTrip(d, SSE);
    expect(sse).toEqual({ url: "https://x.test/sse" });
    expect(fromDialect({ command: "c", url: "ignored" }, d)).toMatchObject({ transport: "stdio" });
  });

  it("omitForStdio leaves the type off stdio entries", () => {
    const d: McpDialect = { ...BASE, transport: { field: "type", values: {}, omitForStdio: true } };
    expect(toDialect(STDIO, d)).not.toHaveProperty("type");
    expect(toDialect(HTTP, d).type).toBe("http");
    expect(fromDialect(toDialect(STDIO, d), d)).toEqual(STDIO);
  });

  it("envRef none leaves references literal", () => {
    const d: McpDialect = { ...BASE, envRef: "none" };
    const entry = toDialect(STDIO, d);
    expect(entry.env).toEqual({ TOKEN: "${TOKEN}" });
    expect(fromDialect(entry, d)).toEqual(STDIO);
  });

  it("never emits null", () => {
    const entry = toDialect(STDIO, BASE, { stale: null, command: "x" });
    expect(Object.values(toDialect({ transport: "stdio", command: "c" }, BASE))).not.toContain(null);
    expect(entry.stale).toBeNull(); // unmodeled existing fields pass through untouched
  });

  it("fromDialect returns null for incomplete entries", () => {
    expect(fromDialect({}, CLAUDE_DIALECT)).toBeNull();
    expect(fromDialect({ type: "stdio", url: "https://a.test" }, CLAUDE_DIALECT)).toBeNull();
    expect(fromDialect({ type: "http" }, CLAUDE_DIALECT)).toBeNull();
  });
});

describe("mcp-config store", () => {
  const dialect: McpDialect = {
    ...BASE,
    root: ["context_servers"],
    transport: { field: null, values: {} },
    supports: ["stdio", "http"],
  };
  function mcpStore(over: Partial<ConfigStore> = {}): ConfigStore {
    return {
      kind: "mcp-server",
      scope: "user",
      formatId: "mcp-config",
      path: ".config/zed/settings.json",
      syntax: "jsonc",
      mcp: dialect,
      ...over,
    };
  }
  const P = "/home/user/.config/zed/settings.json";

  it("writes through the dialect, keeping comments and unmodeled fields", async () => {
    const before = `{
  // my settings
  "theme": "dark",
  "context_servers": {
    "pg": { "command": "old", "oauth": { "x": 1 } }
  }
}
`;
    const fs = new MockFsProvider({ [P]: before });
    const plan = await planStoreWrite(fs, mcpStore(), P, {
      kind: "mcp-server",
      name: "pg",
      value: { transport: "stdio", command: "new" },
    });
    expect(plan.supported).toBe(true);
    if (!plan.supported) return;
    const after = plan.changes[0]!.after!;
    expect(after).toContain("// my settings");
    expect(after).toContain('"new"');
    expect(after).toContain('"oauth"');
  });

  it("creates a toml file and removes an entry", async () => {
    const store = mcpStore({ syntax: "toml", path: ".grok/config.toml", mcp: { ...dialect, root: ["mcp_servers"] } });
    const p = "/home/user/.grok/config.toml";
    const fs = new MockFsProvider();
    const add = await planStoreWrite(fs, store, p, { kind: "mcp-server", name: "a", value: STDIO });
    expect(add.supported).toBe(true);
    if (!add.supported) return;
    const created = add.changes[0]!.after!;
    expect(created).toContain("mcp_servers");
    const fs2 = new MockFsProvider({ [p]: created });
    const read = await readStore(fs2, store, p);
    expect(read.skipped).toEqual([]);
    expect(read.entries.map((e) => [e.name, e.value])).toEqual([["a", STDIO]]);
    const del = await planStoreWrite(fs2, store, p, { kind: "mcp-server", name: "a", value: null });
    expect(del.supported).toBe(true);
    if (!del.supported) return;
    expect(del.changes[0]!.after).not.toContain("npx");
  });

  it("reads entries through fromDialect and reports malformed ones", async () => {
    const fs = new MockFsProvider({
      [P]: `{ "context_servers": { "ok": { "command": "c", "args": ["a"] }, "bad": {}, "str": 3 } } // tail`,
    });
    const read = await readStore(fs, mcpStore(), P);
    expect(read.entries.map((e) => e.name)).toEqual(["ok"]);
    expect(read.entries[0]!.value).toEqual({ transport: "stdio", command: "c", args: ["a"] });
    expect(read.skipped).toHaveLength(2);
  });

  it("unparseable target file -> unsupported, not a throw", async () => {
    const fs = new MockFsProvider({ [P]: "{ not json" });
    const plan = await planStoreWrite(fs, mcpStore(), P, { kind: "mcp-server", name: "a", value: STDIO });
    expect(plan.supported).toBe(false);
    const rm = await planStoreWrite(fs, mcpStore(), P, { kind: "mcp-server", name: "a", value: null });
    expect(rm.supported).toBe(false);
  });

  it("unsupported transport -> unsupported naming the transport", async () => {
    const fs = new MockFsProvider({ [P]: "{}" });
    const plan = await planStoreWrite(fs, mcpStore(), P, { kind: "mcp-server", name: "a", value: SSE });
    expect(plan).toMatchObject({ supported: false });
    if (!plan.supported) expect(plan.reason).toMatch(/sse/);
  });

  it("refuses a read-only store", async () => {
    const fs = new MockFsProvider({ [P]: "{}" });
    const plan = await planStoreWrite(fs, mcpStore({ writable: false }), P, { kind: "mcp-server", name: "a", value: STDIO });
    expect(plan).toEqual({ supported: false, reason: `${P} is read-only in harness-kit (legacy location)` });
  });

  it("a store without a dialect reads and writes nothing", async () => {
    const fs = new MockFsProvider({ [P]: "{}" });
    const store = mcpStore({ mcp: undefined });
    expect((await readStore(fs, store, P)).skipped).toHaveLength(1);
    expect((await planStoreWrite(fs, store, P, { kind: "mcp-server", name: "a", value: STDIO })).supported).toBe(false);
  });
});

describe("json-mcpservers writer keeps fields it does not model", () => {
  it("merges onto the existing entry", async () => {
    const P = "/home/user/.claude.json";
    const fs = new MockFsProvider({
      [P]: JSON.stringify({ mcpServers: { api: { type: "http", url: "https://old", oauth: { id: 1 }, autoApprove: ["t"] } } }),
    });
    const store: ConfigStore = { kind: "mcp-server", scope: "user", formatId: "json-mcpservers", path: ".claude.json" };
    const plan = await planStoreWrite(fs, store, P, { kind: "mcp-server", name: "api", value: HTTP });
    expect(plan.supported).toBe(true);
    if (!plan.supported) return;
    const entry = JSON.parse(plan.changes[0]!.after!).mcpServers.api;
    expect(entry).toMatchObject({ type: "http", url: "https://x.test/mcp", oauth: { id: 1 }, autoApprove: ["t"] });
  });
});

describe("bundle", () => {
  function storeWith(extra: Record<string, unknown>) {
    const bundle = JSON.parse(JSON.stringify(toBundle({ surfaces: SURFACES, capabilityMatrix: {}, bundleNumber: 1 })));
    const surface = bundle.surfaces[0];
    surface.stores = [{ kind: "mcp-server", scope: "user", formatId: "mcp-config", path: "x.json", ...extra }];
    return bundle;
  }
  const dialect: McpDialect = {
    root: ["mcp", "servers"],
    transport: { field: "type", values: { stdio: "local" }, omitForStdio: true },
    urlField: "uri",
    sseUrlField: "sseUri",
    altUrlFields: ["serverUrl"],
    command: "array",
    commandField: "cmd",
    envField: "envs",
    envRef: "opencode",
    disabled: { field: "enabled", invert: true },
    supports: ["stdio", "http"],
    extraFields: { enabled: true },
  };

  it("round-trips a full dialect", () => {
    const out = fromBundle(storeWith({ syntax: "yaml", mcp: dialect }));
    expect(out.surfaces[0]!.stores[0]!.mcp).toEqual(dialect);
  });

  it("rejects malformed dialect fields", () => {
    const bad: Array<Record<string, unknown>> = [
      { ...dialect, root: [] },
      { ...dialect, root: "mcp" },
      { ...dialect, transport: { field: "kind", values: {} } },
      { ...dialect, transport: { field: "type", values: { grpc: "g" } } },
      { ...dialect, urlField: "link" },
      { ...dialect, command: "string" },
      { ...dialect, envField: "vars" },
      { ...dialect, envRef: "shell" },
      { ...dialect, supports: ["stdio", "smoke"] },
      { ...dialect, disabled: { field: "enabled" } },
      { ...dialect, extraFields: [] },
    ];
    for (const mcp of bad) expect(() => fromBundle(storeWith({ mcp }))).toThrow();
  });

  it("maps legacy shape.rootKey/envRefDialect into a dialect", () => {
    const out = fromBundle(storeWith({ shape: { rootKey: "servers", envRefDialect: "vscode" } }));
    const mcp = out.surfaces[0]!.stores[0]!.mcp!;
    expect(mcp).toEqual(dialectFromShape({ rootKey: "servers", envRefDialect: "vscode" }));
    expect(mcp.root).toEqual(["servers"]);
    expect(mcp.envRef).toBe("vscode");
  });
});
