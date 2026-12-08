import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { observeSurface } from "../src/observe/observe-surface.js";
import type { ObserveOptions } from "../src/observe/observe-surface.js";
import { getSurface } from "../src/surfaces/registry.js";
import { homeWriteScope } from "../src/surfaces/write-scope.js";
import { PRODUCT_FAMILIES, SURFACE_IDS } from "../src/surfaces/types.js";
import type { SurfaceId } from "../src/surfaces/types.js";
import { planStoreWrite, resolveWriteStore } from "../src/write/write-store.js";
import type { McpServer } from "../src/types.js";
import { MockFsProvider } from "./helpers/mock-fs.js";

const FIXTURES = resolve(import.meta.dirname, "fixtures");
const HOME = "/home/user";
const PROJECT = "/project";
const OPTS: ObserveOptions = { projectRoot: PROJECT, homeRoot: HOME, platform: "darwin" };

/** The fixture as shipped (header comment included). */
function raw(dir: string, name: string): string {
  return readFileSync(resolve(FIXTURES, dir, name), "utf-8");
}

/** A strict-JSON store cannot hold the fixture's `//` header; drop leading comment lines. */
function forStore(id: SurfaceId, text: string): string {
  const strict = getSurface(id).stores.some((s) => s.kind === "mcp-server" && s.syntax === "json");
  if (!strict) return text;
  return text.replace(/^(?:\/\/[^\n]*\n)+/, "");
}

/** The portable servers every fixture describes, in each vendor's spelling. */
const LOCAL: McpServer = {
  transport: "stdio",
  command: "npx",
  args: ["-y", "@acme/mcp-server"],
  env: { REGION: "us-east-1" },
};
const REMOTE: McpServer = {
  transport: "http",
  url: "https://example.com/mcp",
  headers: { Authorization: "Bearer example-token" },
};

type Case = {
  id: SurfaceId;
  family: string;
  priority: boolean;
  dir: string;
  file: string;
  /** Home-relative path the fixture lives at. */
  path: string;
  /** Parse a file's text into the vendor document. */
  parse: (text: string) => unknown;
  /** Walk the vendor document to the server map. */
  root: string[];
};

const json = (text: string): unknown => parseJsonc(text, [], { allowTrailingComma: true });

const CASES: Case[] = [
  { id: "grok-cli", family: "grok", priority: true, dir: "grok-cli", file: "config.toml", path: ".grok/config.toml", parse: (t) => parseToml(t), root: ["mcp_servers"] },
  { id: "antigravity", family: "antigravity", priority: true, dir: "antigravity", file: "mcp_config.json", path: ".gemini/config/mcp_config.json", parse: json, root: ["mcpServers"] },
  { id: "zed", family: "zed", priority: true, dir: "zed", file: "settings.jsonc", path: ".config/zed/settings.json", parse: json, root: ["context_servers"] },
  { id: "cline", family: "cline", priority: true, dir: "cline", file: "cline_mcp_settings.json", path: ".cline/data/settings/cline_mcp_settings.json", parse: json, root: ["mcpServers"] },
  { id: "goose", family: "goose", priority: true, dir: "goose", file: "config.yaml", path: ".config/goose/config.yaml", parse: (t) => parseYaml(t), root: ["extensions"] },
  { id: "kilo", family: "kilo", priority: true, dir: "kilo", file: "kilo.jsonc", path: ".config/kilo/kilo.jsonc", parse: json, root: ["mcp"] },
  { id: "kiro", family: "kiro", priority: true, dir: "kiro", file: "mcp.json", path: ".kiro/settings/mcp.json", parse: json, root: ["mcpServers"] },
  { id: "qwen", family: "qwen", priority: false, dir: "qwen", file: "settings.json", path: ".qwen/settings.json", parse: json, root: ["mcpServers"] },
  { id: "amp", family: "amp", priority: false, dir: "amp", file: "settings.json", path: ".config/amp/settings.json", parse: json, root: ["amp.mcpServers"] },
];

function walk(doc: unknown, root: string[]): Record<string, Record<string, unknown>> {
  let node = doc as Record<string, unknown>;
  for (const segment of root) node = node[segment] as Record<string, unknown>;
  return node as Record<string, Record<string, unknown>>;
}

async function plan(fs: MockFsProvider, id: SurfaceId, path: string, name: string, value: McpServer | null) {
  const surface = getSurface(id);
  const store = await resolveWriteStore(surface, "mcp-server", "user", fs, HOME);
  if (!store) throw new Error(`${id}: no writable user mcp store`);
  expect(store.path).toBe(path);
  const result = await planStoreWrite(fs, store, `${HOME}/${path}`, { kind: "mcp-server", name, value });
  if (!result.supported) throw new Error(result.reason);
  return result.changes[0]!.after!;
}

describe("new surfaces: registry shape (C3, C7)", () => {
  it("lists the nine ids and their families", () => {
    for (const c of CASES) {
      expect(SURFACE_IDS).toContain(c.id);
      expect(PRODUCT_FAMILIES).toContain(c.family);
      const surface = getSurface(c.id);
      expect(surface.family, c.id).toBe(c.family);
      expect(surface.priority, c.id).toBe(c.priority);
      expect(surface.docs.length, c.id).toBeGreaterThan(0);
      expect(surface.verifiedAt, c.id).toBe("2026-12-07");
    }
  });

  it("declares a verified binary where the vendor names one", () => {
    expect(getSurface("grok-cli").requiredBinary).toEqual(["grok", "agent"]);
    expect(getSurface("antigravity").requiredBinary).toBe("agy");
    expect(getSurface("cline").requiredBinary).toBe("cline");
    expect(getSurface("kilo").requiredBinary).toBe("kilo");
    expect(getSurface("kiro").requiredBinary).toBe("kiro-cli");
    expect(getSurface("qwen").requiredBinary).toBe("qwen");
  });

  it("leaves plugin cells read-only: no installer on any new surface", () => {
    for (const c of CASES) expect(getSurface(c.id).pluginInstall, c.id).toBeUndefined();
  });

  it("models Cline and Kilo by their CLI config only (C12), Kiro as one surface", () => {
    expect(getSurface("cline").stores.filter((s) => s.kind === "mcp-server").map((s) => s.path)).toEqual([
      ".cline/data/settings/cline_mcp_settings.json",
    ]);
    expect(getSurface("kilo").stores.filter((s) => s.kind === "mcp-server").map((s) => `${s.scope}:${s.path}`)).toEqual([
      "user:.config/kilo/kilo.jsonc",
      "project:kilo.jsonc",
      "project:.kilo/kilo.jsonc",
    ]);
    expect(getSurface("kiro").stores.filter((s) => s.kind === "mcp-server").map((s) => `${s.scope}:${s.path}`)).toEqual([
      "user:.kiro/settings/mcp.json",
      "project:.kiro/settings/mcp.json",
    ]);
  });
});

describe.each(CASES)("$id", (c) => {
  const text = forStore(c.id, raw(c.dir, c.file));

  it("reads the vendor example", async () => {
    const fs = new MockFsProvider({ [`${HOME}/${c.path}`]: text }, PROJECT, HOME);
    const obs = await observeSurface(fs, getSurface(c.id), OPTS);
    expect(obs.skipped).toEqual([]);
    const mcp = Object.fromEntries(
      obs.resources.filter((r) => r.kind === "mcp-server").map((r) => [r.name, r.value]),
    );
    expect(mcp["local-server"]).toEqual(LOCAL);
    expect(mcp["remote-server"]).toEqual(REMOTE);
  });

  it("writes a server the vendor example shape accepts", async () => {
    const fs1 = new MockFsProvider({}, PROJECT, HOME);
    const afterLocal = await plan(fs1, c.id, c.path, "local-server", LOCAL);
    const fs2 = new MockFsProvider({ [`${HOME}/${c.path}`]: afterLocal }, PROJECT, HOME);
    const afterBoth = await plan(fs2, c.id, c.path, "remote-server", REMOTE);

    const written = walk(c.parse(afterBoth), c.root);
    const vendor = walk(c.parse(text), c.root);
    // Every field harness-kit writes is spelled and valued as in the vendor example.
    for (const name of ["local-server", "remote-server"]) {
      expect(vendor[name], `${c.id} ${name}`).toMatchObject(written[name]!);
    }
  });
});

describe("zed", () => {
  const path = `${HOME}/.config/zed/settings.json`;

  it("writes context_servers into settings.json without touching other settings", async () => {
    const original = [
      "// my Zed settings",
      "{",
      '  "theme": "One Dark", // keep',
      '  "buffer_font_size": 15,',
      '  "vim_mode": true',
      "}",
      "",
    ].join("\n");
    const fs = new MockFsProvider({ [path]: original }, PROJECT, HOME);
    const after = await plan(fs, "zed", ".config/zed/settings.json", "local-server", LOCAL);
    expect(after).toContain("// my Zed settings");
    expect(after).toContain('"theme": "One Dark", // keep');
    expect(after).toContain('"buffer_font_size": 15,');
    expect(parseJsonc(after)).toEqual({
      theme: "One Dark",
      buffer_font_size: 15,
      vim_mode: true,
      context_servers: {
        "local-server": { command: "npx", args: ["-y", "@acme/mcp-server"], env: { REGION: "us-east-1" } },
      },
    });
  });

  it("removes a server and leaves the rest of the settings", async () => {
    const fs = new MockFsProvider({ [path]: raw("zed", "settings.jsonc") }, PROJECT, HOME);
    const after = await plan(fs, "zed", ".config/zed/settings.json", "remote-server", null);
    const doc = parseJsonc(after) as Record<string, unknown>;
    expect(Object.keys(doc.context_servers as object)).toEqual(["local-server"]);
    expect(doc.theme).toBe("One Dark");
    expect(doc.vim_mode).toBe(true);
    expect(after).toContain("// Editor look and feel.");
  });

  it("targets the project .zed/settings.json at project scope", async () => {
    const store = await resolveWriteStore(getSurface("zed"), "mcp-server", "project", new MockFsProvider({}, PROJECT, HOME), HOME);
    expect(store?.path).toBe(".zed/settings.json");
    expect(store?.syntax).toBe("jsonc");
  });
});

describe("kilo project config (one of two files)", () => {
  const kilo = getSurface("kilo");
  const ROOT_FILE = `${PROJECT}/kilo.jsonc`;
  const DIR_FILE = `${PROJECT}/.kilo/kilo.jsonc`;
  const body = (names: string[]) =>
    `// kilo\n{\n  "model": "x",\n  "mcp": {\n${names.map((n) => `    "${n}": { "type": "local", "command": ["a"] }`).join(",\n")}\n  }\n}\n`;

  async function write(fs: MockFsProvider, name: string, value: McpServer | null) {
    const store = await resolveWriteStore(kilo, "mcp-server", "project", fs, HOME);
    return planStoreWrite(fs, store!, `${PROJECT}/${store!.path}`, { kind: "mcp-server", name, value });
  }

  it("edits the server in .kilo/kilo.jsonc when that is the only file, creating nothing else", async () => {
    const fs = new MockFsProvider({ [DIR_FILE]: body(["one"]) }, PROJECT, HOME);
    const plan = await write(fs, "one", LOCAL);
    if (!plan.supported) throw new Error(plan.reason);
    expect(plan.changes.map((c) => c.path)).toEqual([DIR_FILE]);
    expect(plan.changes[0]!.after).toContain("// kilo");
    expect(plan.changes[0]!.after).toContain('"model": "x"');
  });

  it("removes a server from .kilo/kilo.jsonc", async () => {
    const fs = new MockFsProvider({ [DIR_FILE]: body(["one", "two"]) }, PROJECT, HOME);
    const plan = await write(fs, "one", null);
    if (!plan.supported) throw new Error(plan.reason);
    expect(plan.changes.map((c) => c.path)).toEqual([DIR_FILE]);
    expect(Object.keys((parseJsonc(plan.changes[0]!.after!) as { mcp: object }).mcp)).toEqual(["two"]);
  });

  it("adds a server to .kilo/kilo.jsonc rather than creating kilo.jsonc", async () => {
    const fs = new MockFsProvider({ [DIR_FILE]: body(["one"]) }, PROJECT, HOME);
    const plan = await write(fs, "new", REMOTE);
    if (!plan.supported) throw new Error(plan.reason);
    expect(plan.changes.map((c) => c.path)).toEqual([DIR_FILE]);
  });

  it("writes kilo.jsonc when neither file exists, and when only kilo.jsonc does", async () => {
    const none = await write(new MockFsProvider({}, PROJECT, HOME), "x", LOCAL);
    if (!none.supported) throw new Error(none.reason);
    expect(none.changes.map((c) => c.path)).toEqual([ROOT_FILE]);
    const root = await write(new MockFsProvider({ [ROOT_FILE]: body(["one"]) }, PROJECT, HOME), "x", LOCAL);
    if (!root.supported) throw new Error(root.reason);
    expect(root.changes.map((c) => c.path)).toEqual([ROOT_FILE]);
  });

  it("refuses when both files exist, naming both", async () => {
    const fs = new MockFsProvider({ [ROOT_FILE]: body(["a"]), [DIR_FILE]: body(["b"]) }, PROJECT, HOME);
    const plan = await write(fs, "a", LOCAL);
    expect(plan.supported).toBe(false);
    if (!plan.supported) {
      expect(plan.reason).toContain(ROOT_FILE);
      expect(plan.reason).toContain(DIR_FILE);
    }
  });
});

describe("zed on Windows", () => {
  it("has no user store there: no vendor page states the path", async () => {
    const zed = getSurface("zed");
    const user = zed.stores.find((s) => s.scope === "user")!;
    expect(user.platforms).toEqual(["darwin", "linux"]);
    const fs = new MockFsProvider({}, PROJECT, HOME);
    expect(await resolveWriteStore(zed, "mcp-server", "user", fs, HOME, "win32")).toBeNull();
    expect((await resolveWriteStore(zed, "mcp-server", "user", fs, HOME, "linux"))?.path).toBe(".config/zed/settings.json");
    expect(homeWriteScope("win32").files.has(".config/zed/settings.json")).toBe(false);
    expect(homeWriteScope("win32").files.has("AppData/Roaming/Zed/settings.json")).toBe(false);
    expect(homeWriteScope("linux").files.has(".config/zed/settings.json")).toBe(true);
    // Not read either: a file at the Unix path is ignored on Windows.
    const withFile = new MockFsProvider({ [`${HOME}/.config/zed/settings.json`]: '{"context_servers":{"a":{"command":"x"}}}' }, PROJECT, HOME);
    const obs = await observeSurface(withFile, zed, { ...OPTS, platform: "win32" });
    expect(obs.resources.filter((r) => r.kind === "mcp-server")).toEqual([]);
  });
});

describe("grok-cli citation", () => {
  it("cites the MCP page that documents the fields", () => {
    expect(getSurface("grok-cli").docs).toContain("https://docs.grok.com/build/features/mcp-servers");
  });
});

describe("amp", () => {
  it("keeps `amp.mcpServers` as one literal key, not a nested path", async () => {
    const fs = new MockFsProvider({}, PROJECT, HOME);
    const after = await plan(fs, "amp", ".config/amp/settings.json", "local-server", LOCAL);
    expect(Object.keys(parseJsonc(after))).toEqual(["amp.mcpServers"]);
  });
});

describe("goose", () => {
  it("passes over builtin and platform extensions silently: not servers, not skipped", async () => {
    const config = [
      "extensions:",
      "  developer:",
      "    type: builtin",
      "    name: developer",
      "    enabled: true",
      "    bundled: true",
      "  computercontroller:",
      "    type: platform",
      "    name: computercontroller",
      "    enabled: true",
      "",
    ].join("\n");
    const fs = new MockFsProvider({ [`${HOME}/.config/goose/config.yaml`]: config }, PROJECT, HOME);
    const obs = await observeSurface(fs, getSurface("goose"), OPTS);
    expect(obs.skipped).toEqual([]);
    expect(obs.resources.filter((r) => r.kind === "mcp-server")).toEqual([]);
  });

  it("refuses to overwrite a builtin extension with an MCP server of the same name", async () => {
    const config = "extensions:\n  developer:\n    type: builtin\n    name: developer\n    enabled: true\n";
    const fs = new MockFsProvider({ [`${HOME}/.config/goose/config.yaml`]: config }, PROJECT, HOME);
    const store = getSurface("goose").stores.find((s) => s.kind === "mcp-server")!;
    const result = await planStoreWrite(fs, store, `${HOME}/${store.path}`, { kind: "mcp-server", name: "developer", value: LOCAL });
    expect(result.supported).toBe(false);
    if (!result.supported) expect(result.reason).toContain("built-in");
  });

  it("writes the fields Goose requires and keeps other config", async () => {
    const original = "GOOSE_PROVIDER: anthropic\nextensions:\n  developer:\n    type: builtin\n    name: developer\n    enabled: true\n";
    const fs = new MockFsProvider({ [`${HOME}/.config/goose/config.yaml`]: original }, PROJECT, HOME);
    const after = await plan(fs, "goose", ".config/goose/config.yaml", "remote-server", REMOTE);
    const doc = parseYaml(after) as { GOOSE_PROVIDER: string; extensions: Record<string, unknown> };
    expect(doc.GOOSE_PROVIDER).toBe("anthropic");
    expect(doc.extensions.developer).toEqual({ type: "builtin", name: "developer", enabled: true });
    expect(doc.extensions["remote-server"]).toEqual({
      type: "streamable_http",
      name: "remote-server",
      enabled: true,
      uri: "https://example.com/mcp",
      headers: { Authorization: "Bearer example-token" },
    });
  });
});

describe("env references on stores that expand none (envRef: none)", () => {
  const withRef: McpServer = { transport: "stdio", command: "x", env: { API_KEY: "${ACME_KEY}" } };

  it.each(["zed", "antigravity", "cline"] as const)("%s refuses a ${NAME} reference and names the field", async (id) => {
    const surface = getSurface(id);
    const store = surface.stores.find((s) => s.kind === "mcp-server" && s.scope === "user")!;
    expect(store.mcp?.envRef).toBe("none");
    const fs = new MockFsProvider({}, PROJECT, HOME);
    const result = await planStoreWrite(fs, store, `${HOME}/${store.path}`, { kind: "mcp-server", name: "x", value: withRef });
    expect(result.supported).toBe(false);
    if (!result.supported) expect(result.reason).toContain("env.API_KEY");
  });

  it("refuses a reference in headers and url too", async () => {
    const store = getSurface("zed").stores.find((s) => s.kind === "mcp-server" && s.scope === "user")!;
    const fs = new MockFsProvider({}, PROJECT, HOME);
    const http: McpServer = { transport: "http", url: "https://example.com/${HOST}", headers: { Authorization: "Bearer ${TOKEN}" } };
    const result = await planStoreWrite(fs, store, `${HOME}/${store.path}`, { kind: "mcp-server", name: "x", value: http });
    expect(result.supported).toBe(false);
    if (!result.supported) expect(result.reason).toContain("url");
  });

  it("still writes a literal value", async () => {
    const fs = new MockFsProvider({}, PROJECT, HOME);
    const after = await plan(fs, "zed", ".config/zed/settings.json", "x", LOCAL);
    expect(after).toContain("us-east-1");
  });

  it("writes a reference where the tool expands it (kiro keeps ${NAME})", async () => {
    const fs = new MockFsProvider({}, PROJECT, HOME);
    const after = await plan(fs, "kiro", ".kiro/settings/mcp.json", "x", withRef);
    expect(JSON.parse(after).mcpServers.x.env.API_KEY).toBe("${ACME_KEY}");
  });
});
