/**
 * Demo-only machine: an in-memory home folder behind the Tauri path and fs
 * plugins and the guarded write commands, so the real app scans, plans and
 * applies against canned files. Nothing here touches the real disk. Anything
 * it does not handle falls through to the e2e bridge mock.
 */
export const DEMO_HOME = "/Users/you";

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

const skill = (name: string, description: string, body: string) =>
  ["---", `name: ${name}`, `description: ${description}`, "---", "", body, ""].join("\n");

const GITHUB = {
  command: "npx",
  args: ["-y", "@modelcontextprotocol/server-github"],
  env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" },
};
const LINEAR = { command: "npx", args: ["-y", "mcp-remote", "https://mcp.linear.app/sse"] };
const PLAYWRIGHT = { command: "npx", args: ["-y", "@playwright/mcp@latest"] };
const POSTGRES = { command: "uvx", args: ["mcp-server-postgres", "${DATABASE_URL}"] };

const INSTRUCTIONS = [
  "# Working agreements",
  "",
  "- Run the tests before you say a change works.",
  "- Conventional commits. Never commit to main.",
  "- Ask before deleting anything.",
  "",
].join("\n");

export const HARNESS_YAML = [
  "$schema: https://harnessprotocol.io/schema/v2/harness.schema.json",
  'version: "2"',
  "kind: profile",
  "scope: personal",
  "metadata:",
  "  name: my-harness",
  "  description: One setup for every AI coding tool I use.",
  "instructions:",
  "  operational: |",
  ...INSTRUCTIONS.trimEnd().split("\n").map((line) => (line ? `    ${line}` : "")),
  "    - Prefer small pull requests.",
  "",
].join("\n");

// Instructions compiled from an older harness.yaml (before "Prefer small pull
// requests" was added), so Drift has real, stale files to diff and fix.
const STALE_BLOCK = (name: string) =>
  [
    `<!-- BEGIN harness:my-harness:${name} -->`,
    ...INSTRUCTIONS.trimEnd().split("\n"),
    `<!-- END harness:my-harness:${name} -->`,
    "",
  ].join("\n");

const FILES: Record<string, string> = {
  "CLAUDE.md": STALE_BLOCK("operational"),
  "AGENTS.md": STALE_BLOCK("operational"),
  // Claude Code: the most complete setup on the machine.
  ".claude.json": json({ mcpServers: { github: GITHUB, linear: LINEAR, playwright: PLAYWRIGHT, postgres: POSTGRES } }),
  ".claude/settings.json": json({ permissions: { allow: ["Read", "Grep", "Glob", "Bash(pnpm test:*)"] } }),
  ".claude/CLAUDE.md": INSTRUCTIONS,
  ".claude/skills/code-review/SKILL.md": skill(
    "code-review",
    "Review the current diff for bugs, with severity labels.",
    "Read the diff, then report findings ranked by severity.",
  ),
  ".claude/skills/release-notes/SKILL.md": skill(
    "release-notes",
    "Draft release notes from the commits since the last tag.",
    "Group commits by type and write one line per change.",
  ),
  ".claude/skills/explain/SKILL.md": skill(
    "explain",
    "Layered explanation of a file, directory or concept.",
    "Summary first, then components, then how they connect.",
  ),
  // Claude Desktop: GitHub only.
  "Library/Application Support/Claude/claude_desktop_config.json": json({ mcpServers: { github: GITHUB } }),
  // Codex: GitHub set up differently (read-only flag), its own instructions.
  ".codex/config.toml": [
    'model = "gpt-5.6"',
    "",
    "[mcp_servers.github]",
    'command = "npx"',
    'args = ["-y", "@modelcontextprotocol/server-github", "--read-only"]',
    "",
    "[mcp_servers.github.env]",
    'GITHUB_TOKEN = "${GITHUB_TOKEN}"',
    "",
    "[mcp_servers.playwright]",
    'command = "npx"',
    'args = ["-y", "@playwright/mcp@latest"]',
    "",
  ].join("\n"),
  ".codex/AGENTS.md": "# Working agreements\n\n- Run the tests before you say a change works.\n",
  // Cursor: GitHub and Linear, one skill.
  ".cursor/mcp.json": json({ mcpServers: { github: GITHUB, linear: LINEAR } }),
  ".cursor/skills/code-review/SKILL.md": skill(
    "code-review",
    "Review the current diff for bugs, with severity labels.",
    "Read the diff, then report findings ranked by severity.",
  ),
  // Copilot CLI: Playwright only.
  ".copilot/mcp-config.json": json({ mcpServers: { playwright: PLAYWRIGHT } }),
  ".copilot/copilot-instructions.md": INSTRUCTIONS,
  // The personal profile.
  ".harness/harness.yaml": HARNESS_YAML,
};

export function buildDemoFsScript(): string {
  const files = Object.fromEntries(
    Object.entries(FILES).map(([path, content]) => [`${DEMO_HOME}/${path}`, content]),
  );
  return `
    (function() {
      const HOME = ${JSON.stringify(DEMO_HOME)};
      const HARNESS_YAML = ${JSON.stringify(HARNESS_YAML)};
      const FILES = ${JSON.stringify(files)};
      const dirs = new Set([HOME]);
      const addParents = (p) => {
        let d = p.slice(0, p.lastIndexOf("/"));
        while (d.length > 1) { dirs.add(d); d = d.slice(0, d.lastIndexOf("/")); }
      };
      Object.keys(FILES).forEach(addParents);
      const info = (isDirectory) => ({ isFile: !isDirectory, isDirectory, isSymlink: false, size: 0,
        mtime: null, atime: null, birthtime: null, readonly: false, fileAttributes: null,
        dev: null, ino: null, mode: null, nlink: null, uid: null, gid: null, rdev: null,
        blksize: null, blocks: null });
      const missing = (p) => Promise.reject("No such file or directory: " + p);
      const base = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = function(cmd, args) {
        const p = args && args.path;
        switch (cmd) {
          case "plugin:path|resolve_directory": return Promise.resolve(HOME);
          case "read_harness_file":
            return Promise.resolve({ found: true, content: HARNESS_YAML, path: "~/.harness/harness.yaml" });
          case "plugin:fs|exists": return Promise.resolve(p in FILES || dirs.has(p));
          case "plugin:fs|read_text_file":
          case "plugin:fs|read_file":
            return p in FILES ? Promise.resolve(Array.from(new TextEncoder().encode(FILES[p]))) : missing(p);
          case "plugin:fs|lstat":
          case "plugin:fs|stat":
            if (p in FILES) return Promise.resolve(info(false));
            if (dirs.has(p)) return Promise.resolve(info(true));
            return missing(p);
          case "plugin:fs|read_dir": {
            if (!dirs.has(p)) return missing(p);
            const names = new Set();
            for (const q of [...Object.keys(FILES), ...dirs]) {
              if (q.startsWith(p + "/")) names.add(q.slice(p.length + 1).split("/")[0]);
            }
            return Promise.resolve([...names].map(name => {
              const isDirectory = dirs.has(p + "/" + name);
              return { name, isDirectory, isFile: !isDirectory, isSymlink: false };
            }));
          }
          case "plugin:fs|mkdir": dirs.add(p); addParents(p + "/x"); return Promise.resolve(null);
          case "guarded_write_file": FILES[p] = args.content; addParents(p); return Promise.resolve(null);
          case "guarded_rename_file":
            if (!(args.from in FILES)) return missing(args.from);
            FILES[args.to] = FILES[args.from]; delete FILES[args.from]; addParents(args.to);
            return Promise.resolve(null);
          case "guarded_remove_file": delete FILES[p]; return Promise.resolve(null);
          case "record_transaction": return Promise.resolve(null);
          case "which_plugin_installer": return Promise.resolve("/usr/local/bin/" + args.binary);
          case "read_claude_md": {
            const full = p.startsWith("~/") ? HOME + p.slice(1) : p;
            return full in FILES ? Promise.resolve(FILES[full]) : missing(full);
          }
          case "apply_surface_transaction":
            for (const file of args.files) {
              const target = HOME + "/" + file.relativePath;
              if (file.content === null) delete FILES[target];
              else { FILES[target] = file.content; addParents(target); }
            }
            return Promise.resolve(null);
          default: return base(cmd, args);
        }
      };
      window.__TAURI__ = { invoke: window.__TAURI_INTERNALS__.invoke };
    })();
  `;
}
