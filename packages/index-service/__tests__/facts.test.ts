import { describe, expect, it } from "vitest";
import { itemFacts } from "../src/facts.js";
import type { ScanRecord } from "../src/types.js";
import { factsView } from "../src/http/views.js";

const files = (entries: Record<string, string | Uint8Array>) =>
  Object.entries(entries).map(([path, text]) => ({ path, bytes: typeof text === "string" ? new TextEncoder().encode(text) : text }));

const skill = (front: string, body = "") => `---\n${front}\n---\n${body}`;
const PLUGIN = ".claude-plugin/plugin.json";

describe("context cost (C-9)", () => {
  it("counts name and description at session start and the whole file on use", () => {
    const text = skill("name: pdf\ndescription: reads pdf files", "x".repeat(400));
    const { context } = itemFacts(files({ "SKILL.md": text }));
    expect(context).toEqual({ startTokens: Math.ceil(("pdf".length + "reads pdf files".length) / 4), useTokens: Math.ceil(text.length / 4), mcp: false });
  });

  it("reads a folded description", () => {
    const { context } = itemFacts(files({ "SKILL.md": skill("name: ab\ndescription: >\n  one two\n  three") }));
    expect(context.startTokens).toBe(Math.ceil(("ab".length + "one two three".length) / 4));
  });

  it("adds up a plugin's skills, commands and agents", () => {
    const one = skill("name: a\ndescription: bb");
    const { context } = itemFacts(files({ [PLUGIN]: "{}", "skills/a/SKILL.md": one, "commands/c.md": "go", "agents/d.md": "go", "README.md": "x".repeat(999) }));
    expect(context.useTokens).toBe(Math.ceil((one.length + 4) / 4));
  });

  it("C-11: has no figure when there is no skill file, and flags a bundled server", () => {
    expect(itemFacts(files({ "README.md": "hi" })).context).toEqual({ startTokens: null, useTokens: null, mcp: false });
    expect(itemFacts(files({ "SKILL.md": "no frontmatter" })).context.startTokens).toBeNull();
    expect(itemFacts(files({ [PLUGIN]: "{}", ".mcp.json": "{}" })).context.mcp).toBe(true);
    expect(itemFacts(files({ [PLUGIN]: JSON.stringify({ mcpServers: {} }) })).context.mcp).toBe(true);
  });
});

describe("access (C-10, C-11)", () => {
  const access = (entries: Record<string, string | Uint8Array>) => itemFacts(files(entries)).access;

  it("is none found for plain prose, including a URL", () => {
    expect(access({ "SKILL.md": skill("name: a", "Read https://example.com and think about curl.") })).toEqual({
      shell: "none-found", network: "none-found", files: "none-found", env: "none-found", envNames: [],
    });
  });

  it("finds shell, network, files and variables in a script", () => {
    const script = "#!/bin/sh\nOUT=x\nfor F in a; do cat \"$F\"; done\ncurl -H \"$API_TOKEN\" https://x.dev > \"$OUT\"\necho $HOME ${CLAUDE_PLUGIN_ROOT}\n";
    expect(access({ "SKILL.md": "x", "scripts/run.sh": script })).toEqual({
      shell: "found", network: "found", files: "found", env: "found", envNames: ["API_TOKEN"],
    });
  });

  it("reads a fenced shell block and declared tools", () => {
    expect(access({ "SKILL.md": "Run:\n```bash\nls\n```\n" }).shell).toBe("found");
    const declared = access({ "SKILL.md": skill("name: a\nallowed-tools: Bash, Read, WebFetch") });
    expect([declared.shell, declared.files, declared.network]).toEqual(["found", "found", "found"]);
  });

  it("does not treat a TypeScript comparison as writing a file, or a ts fence as shell", () => {
    const found = access({ "SKILL.md": "```ts\nif (a > b) return x >= 1;\n```" });
    expect([found.shell, found.files]).toEqual(["none-found", "none-found"]);
  });

  it("finds variables in node and python and in the manifest", () => {
    const { envNames } = access({
      [PLUGIN]: JSON.stringify({ requires: { env: [{ name: "FROM_MANIFEST" }, { name: "bad name" }] } }),
      "scripts/a.mjs": "process.env.NODE_ONE; process.env['NODE_TWO']",
      "scripts/b.py": "os.environ['PY_ONE']\nos.getenv(\"PY_TWO\")\nos.environ.get('PY_THREE')",
    });
    expect(envNames).toEqual(["FROM_MANIFEST", "NODE_ONE", "NODE_TWO", "PY_ONE", "PY_THREE", "PY_TWO"]);
  });

  it("says unknown, not none found, when a file cannot be read or a server is bundled", () => {
    const binary = access({ "SKILL.md": "x", "scripts/tool": new Uint8Array([127, 0, 1]) });
    expect([binary.shell, binary.network, binary.files, binary.env]).toEqual(["unknown", "unknown", "unknown", "unknown"]);
    expect(access({ [PLUGIN]: "{}", ".mcp.json": "{}" }).network).toBe("unknown");
    expect(access({ "SKILL.md": "x", "logo.png": new Uint8Array([0]) }).shell).toBe("none-found");
  });

  it("stays fast on hostile input", () => {
    const start = Date.now();
    access({ "SKILL.md": "---\nname: a\n" + " b\n".repeat(300_000), "scripts/a.sh": "$".repeat(100_000) + ">".repeat(100_000) + " ".repeat(200_000) });
    expect(Date.now() - start).toBeLessThan(2000);
  });
});

describe("factsView", () => {
  const record = (facts: unknown) => ({ itemId: "gh:x/y", digest: "d", label: "", report: { facts } }) as unknown as ScanRecord;

  it("is null for a version scanned before facts were recorded", () => {
    expect(factsView(null)).toBeNull();
    expect(factsView(record(undefined))).toBeNull();
  });

  it("turns anything unrecognised into unknown", () => {
    expect(factsView(record({ context: { startTokens: -1, useTokens: "9" }, access: { shell: "safe", envNames: ["OK_NAME", "<b>"] } }))).toEqual({
      context: { startTokens: null, useTokens: null, mcp: false },
      access: { shell: "unknown", network: "unknown", files: "unknown", env: "unknown", envNames: ["OK_NAME"] },
      contents: null,
    });
  });
});
