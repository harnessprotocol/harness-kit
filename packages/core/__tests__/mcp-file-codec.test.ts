import { describe, expect, it } from "vitest";
import { McpFileParseError, readMcpMap, writeMcpEntry } from "../src/codecs/mcp-file.js";
import { fakeSecret } from "./helpers/fake-secret.js";

const entry = { command: "npx", args: ["-y", "pkg"] };

describe("jsonc", () => {
  const text = `{
  // note
  "theme": "dark",
  "context_servers": {
    // keep me
    "a": { "command": "a" }
  }
}
`;
  it("preserves comments and other keys", () => {
    const out = writeMcpEntry(text, "jsonc", ["context_servers"], "b", entry);
    expect(out).toContain("// note");
    expect(out).toContain("// keep me");
    expect(out).toContain('"theme": "dark"');
    expect(readMcpMap(out, "jsonc", ["context_servers"]).entries).toEqual({
      a: { command: "a" },
      b: entry,
    });
  });
  it("adds, replaces and removes one entry", () => {
    const added = writeMcpEntry(text, "jsonc", ["context_servers"], "b", entry);
    const replaced = writeMcpEntry(added, "jsonc", ["context_servers"], "b", { command: "z" });
    expect(readMcpMap(replaced, "jsonc", ["context_servers"]).entries.b).toEqual({ command: "z" });
    const removed = writeMcpEntry(replaced, "jsonc", ["context_servers"], "b", null);
    expect(removed).toBe(text);
  });
  it("removing an entry keeps a sibling's trailing comment", () => {
    const src = '{\n  "m": {\n    "a": 1, // about a\n    "b": 2\n  }\n}\n';
    expect(writeMcpEntry(src, "jsonc", ["m"], "b", null)).toBe('{\n  "m": {\n    "a": 1 // about a\n  }\n}\n');
  });
  it("adding an entry keeps the last property's trailing comment on its line", () => {
    const src = '{\n  "m": {\n    "a": 1 // about a\n  }\n}\n';
    const out = writeMcpEntry(src, "jsonc", ["m"], "b", { command: "b" });
    expect(out).toContain('"a": 1, // about a\n');
    expect(readMcpMap(out, "jsonc", ["m"]).entries).toEqual({ a: 1, b: { command: "b" } });
    const root = writeMcpEntry('{\n  "x": 1 // last\n}\n', "jsonc", ["m"], "b", { command: "b" });
    expect(root).toContain('"x": 1, // last\n');
    expect(JSON.parse(root.replace(/\/\/.*/g, ""))).toEqual({ x: 1, m: { b: { command: "b" } } });
  });
  it("non-object root throws McpFileParseError on write", () => {
    expect(() => writeMcpEntry('{"m": 5}', "jsonc", ["m"], "b", entry)).toThrow(McpFileParseError);
  });
  it("creates the root when absent, keeping indent", () => {
    const out = writeMcpEntry('{\n    "x": 1 // c\n}\n', "jsonc", ["mcp"], "a", { command: "a" });
    expect(out).toContain("// c");
    expect(out).toContain('    "mcp"');
  });
  it("literal dotted root key", () => {
    const out = writeMcpEntry("{}", "jsonc", ["amp.mcpServers"], "a", { command: "a" });
    expect(JSON.parse(out)).toEqual({ "amp.mcpServers": { a: { command: "a" } } });
    expect(readMcpMap(out, "jsonc", ["amp.mcpServers"]).entries).toEqual({ a: { command: "a" } });
  });
  it("nested root", () => {
    const out = writeMcpEntry("{}", "jsonc", ["mcp", "servers"], "a", { command: "a" });
    expect(JSON.parse(out)).toEqual({ mcp: { servers: { a: { command: "a" } } } });
  });
  it("invalid file returns error, never throws on read", () => {
    const r = readMcpMap("{ nope", "jsonc", ["a"]);
    expect(r.entries).toEqual({});
    expect(r.error).toBeTruthy();
  });
  it("write refuses to modify an unparseable file", () => {
    expect(() => writeMcpEntry("{ nope", "jsonc", ["a"], "x", entry)).toThrow(McpFileParseError);
  });
  it("accepts comments and trailing commas", () => {
    const r = readMcpMap('{ /* c */ "a": { "x": { "command": "c", }, }, }', "jsonc", ["a"]);
    expect(r.error).toBeUndefined();
    expect(r.entries).toEqual({ x: { command: "c" } });
  });
});

describe("json", () => {
  it("adds, replaces and removes one entry", () => {
    const a = writeMcpEntry("", "json", ["mcpServers"], "a", entry);
    expect(a).toBe(`${JSON.stringify({ mcpServers: { a: entry } }, null, 2)}\n`);
    const b = writeMcpEntry(a, "json", ["mcpServers"], "b", { url: "https://x" });
    expect(Object.keys(readMcpMap(b, "json", ["mcpServers"]).entries)).toEqual(["a", "b"]);
    expect(writeMcpEntry(b, "json", ["mcpServers"], "b", null)).toBe(a);
  });
  it("preserves other keys, literal dotted and nested roots", () => {
    const out = writeMcpEntry('{"other":1}', "json", ["amp.mcpServers"], "a", entry);
    expect(JSON.parse(out)).toEqual({ other: 1, "amp.mcpServers": { a: entry } });
    const nested = writeMcpEntry("{}", "json", ["mcp", "servers"], "a", entry);
    expect(JSON.parse(nested).mcp.servers.a).toEqual(entry);
  });
  it("invalid file returns error and write throws", () => {
    expect(readMcpMap("{ nope", "json", ["a"]).error).toBeTruthy();
    expect(() => writeMcpEntry("{ nope", "json", ["a"], "x", entry)).toThrow(McpFileParseError);
  });
});

describe("yaml", () => {
  const text = `# top note
theme: dark
extensions:
  # keep me
  a:
    cmd: a   # inline
`;
  it("preserves comments and other keys", () => {
    const out = writeMcpEntry(text, "yaml", ["extensions"], "b", { cmd: "b" });
    expect(out).toContain("# top note");
    expect(out).toContain("# keep me");
    expect(out).toContain("# inline");
    expect(out).toContain("theme: dark");
    expect(readMcpMap(out, "yaml", ["extensions"]).entries).toEqual({ a: { cmd: "a" }, b: { cmd: "b" } });
  });
  it("adds, replaces and removes one entry", () => {
    const added = writeMcpEntry(text, "yaml", ["extensions"], "b", { cmd: "b" });
    const replaced = writeMcpEntry(added, "yaml", ["extensions"], "b", { cmd: "c" });
    expect(readMcpMap(replaced, "yaml", ["extensions"]).entries.b).toEqual({ cmd: "c" });
    expect(writeMcpEntry(replaced, "yaml", ["extensions"], "b", null)).toBe(text);
  });
  it("null root value takes the entry and keeps comments", () => {
    const src = "# top\nextensions:\ntheme: dark # t\n";
    const out = writeMcpEntry(src, "yaml", ["extensions"], "a", { cmd: "a" });
    expect(out).toContain("# top");
    expect(out).toContain("# t");
    expect(readMcpMap(out, "yaml", ["extensions"]).entries).toEqual({ a: { cmd: "a" } });
    expect(readMcpMap(src, "yaml", ["extensions"]).entries).toEqual({});
  });
  it("literal dotted root key", () => {
    const out = writeMcpEntry("", "yaml", ["amp.mcpServers"], "a", { cmd: "a" });
    expect(readMcpMap(out, "yaml", ["amp.mcpServers"]).entries).toEqual({ a: { cmd: "a" } });
    expect(out).not.toContain("amp:");
  });
  it("nested root", () => {
    const out = writeMcpEntry("", "yaml", ["mcp", "servers"], "a", { cmd: "a" });
    expect(readMcpMap(out, "yaml", ["mcp", "servers"]).entries).toEqual({ a: { cmd: "a" } });
  });
  it("invalid file returns error, never throws on read", () => {
    const r = readMcpMap("a: [1, 2\nb: : :", "yaml", ["a"]);
    expect(r.entries).toEqual({});
    expect(r.error).toBeTruthy();
  });
  it("write refuses to modify an unparseable file", () => {
    expect(() => writeMcpEntry("a: [1, 2\nb: : :", "yaml", ["a"], "x", entry)).toThrow(McpFileParseError);
  });
});

describe("toml", () => {
  const text = `# top note
model = "x"

[unrelated]
k = 1 # inline

[servers.a]
command = "a"
`;
  it("preserves comments and other tables", () => {
    const out = writeMcpEntry(text, "toml", ["servers"], "b", entry);
    expect(out.startsWith(text)).toBe(true);
    expect(readMcpMap(out, "toml", ["servers"]).entries).toEqual({ a: { command: "a" }, b: entry });
  });
  it("adds, replaces and removes one entry", () => {
    const added = writeMcpEntry(text, "toml", ["servers"], "b", {
      command: "b",
      env: { TOKEN: fakeSecret("ghp_", "x".repeat(36)) },
      nested: { deep: true, n: 3 },
    });
    expect(readMcpMap(added, "toml", ["servers"]).entries.b).toMatchObject({
      command: "b",
      nested: { deep: true, n: 3 },
    });
    const replaced = writeMcpEntry(added, "toml", ["servers"], "b", { command: "c" });
    expect(readMcpMap(replaced, "toml", ["servers"]).entries.b).toEqual({ command: "c" });
    expect(writeMcpEntry(replaced, "toml", ["servers"], "b", null)).toBe(text);
  });
  it("literal dotted root key", () => {
    const out = writeMcpEntry("", "toml", ["amp.mcpServers"], "a", { command: "a" });
    expect(out).toContain('["amp.mcpServers".a]');
    expect(readMcpMap(out, "toml", ["amp.mcpServers"]).entries).toEqual({ a: { command: "a" } });
  });
  it("nested root", () => {
    const out = writeMcpEntry("", "toml", ["mcp", "servers"], "a", { command: "a" });
    expect(out).toContain("[mcp.servers.a]");
    expect(readMcpMap(out, "toml", ["mcp", "servers"]).entries).toEqual({ a: { command: "a" } });
  });
  it("invalid file returns error, never throws on read", () => {
    const r = readMcpMap("a = = 1", "toml", ["a"]);
    expect(r.entries).toEqual({});
    expect(r.error).toBeTruthy();
  });
  it("write refuses to modify an unparseable file", () => {
    expect(() => writeMcpEntry("a = = 1", "toml", ["a"], "x", entry)).toThrow(McpFileParseError);
  });
});
