// What a visitor compares: how much context an item costs and what it reaches for. Worked out
// from the archived files at scan time (specs/marketplace-kit/design.md). Files are untrusted:
// nothing is executed, and every pattern is linear.
import type { ExtractedFile } from "./archive.js";
import { pluginContents, type Contents } from "./contents.js";

export type Access = "found" | "none-found" | "unknown";

export interface ItemFacts {
  context: {
    /** Estimated tokens loaded when a session starts; null when there is nothing to measure. */
    startTokens: number | null;
    /** Estimated tokens loaded when the item is used. */
    useTokens: number | null;
    /** A bundled MCP server adds tool definitions these figures cannot include. */
    mcp: boolean;
  };
  access: { shell: Access; network: Access; files: Access; env: Access; envNames: string[] };
  /** Null when served from a scan made before contents were recorded. */
  contents: Contents | null;
}

const MAX_ENV_NAMES = 20;
/** Far past any real frontmatter; bounds the work a hostile file can cause. */
const MAX_FRONTMATTER_LINES = 200;
const CHARS_PER_TOKEN = 4;

const SKILL_FILE = /(^|\/)SKILL\.md$/;
const PART_FILE = /^(commands|agents)\/.*\.md$/;
const SHELL_EXT = /\.(sh|bash|zsh|ps1)$/i;
const CODE_EXT = /\.(sh|bash|zsh|ps1|py|js|mjs|cjs|ts|rb|pl|go|rs)$/i;
const CODE_DIR = /(^|\/)(hooks|scripts|bin)\//;
const ASSET_EXT = /\.(png|jpe?g|gif|webp|ico|svg|pdf|woff2?|ttf|otf|mp4|webm)$/i;
const SHELL_LANG = /^(sh|bash|shell|zsh|console|powershell)$/i;

const SHELL_CALL = /child_process|\bsubprocess\b|\bos\.system\s*\(|\bexecSync\b|\bspawnSync\b|!`[^`\n]{1,500}`/;
const NETWORK =
  /\b(curl|wget|npx|ssh|scp|rsync)\b|\bfetch\s{0,5}\(|\brequests\.|\bhttpx\b|\burllib\b|\baxios\b|\bhttps?\.(get|request)\b|\bsocket\.|net\.Socket|\bWebSocket\b|\bInvoke-(WebRequest|RestMethod)\b|\bgit\s{1,5}(clone|push|pull|fetch)\b|\b(npm|pnpm|yarn|pip|pip3|brew|cargo|apt-get)\s{1,5}(install|add)\b/;
const FILE_CODE = /\b(readFile|writeFile|appendFile|readdir|unlink|mkdir|rmtree|copyfile)|\bopen\s{0,5}\(|\bfs\.|\bPath\s{0,5}\(/;
const FILE_SHELL = /(^|[\s;&|(])(cat|cp|mv|rm|mkdir|touch|tee|sed|find|ls|chmod)\s|[^<>=-]>>?\s{0,3}["'~./$A-Za-z_]/m;

/** Variables the shell or the host tool sets itself; reading one says nothing about the item. */
const HOST_VARS = new Set(["HOME", "PATH", "PWD", "OLDPWD", "IFS", "BASH_SOURCE", "SHELL", "USER", "TMPDIR", "RANDOM", "ARGUMENTS", "LINENO", "FUNCNAME", "PIPESTATUS"]);

interface Code {
  text: string;
  shell: boolean;
}

/** Fenced blocks of a markdown file. An unterminated fence runs to the end. */
function fences(markdown: string): Code[] {
  const blocks: Code[] = [];
  let lines: string[] | null = null;
  let shell = false;
  for (const line of markdown.split("\n")) {
    const fence = /^\s{0,3}(?:```|~~~)\s{0,3}([A-Za-z0-9_-]{0,20})/.exec(line);
    if (fence) {
      if (lines) {
        blocks.push({ text: lines.join("\n"), shell });
        lines = null;
      } else {
        lines = [];
        shell = SHELL_LANG.test(fence[1]!);
      }
    } else lines?.push(line);
  }
  if (lines) blocks.push({ text: lines.join("\n"), shell });
  return blocks;
}

function frontmatter(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return out;
  let key = "";
  for (let i = 1; i < Math.min(lines.length, MAX_FRONTMATTER_LINES); i++) {
    const line = lines[i]!.replace(/\r$/, "");
    if (line.trim() === "---") return out;
    const field = /^([A-Za-z][A-Za-z0-9_-]{0,60}):(.*)$/.exec(line);
    if (field) {
      key = field[1]!.toLowerCase();
      const value = field[2]!.trim();
      out.set(key, /^[>|][+-]?$/.test(value) ? "" : value);
    } else if (key && /^\s/.test(line)) {
      out.set(key, `${out.get(key)} ${line.trim()}`.trim());
    }
  }
  // No closing line: not frontmatter.
  return new Map();
}

function json(text: string | undefined): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text ?? "");
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const tokens = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN);

export function itemFacts(files: ExtractedFile[]): ItemFacts {
  const decoder = new TextDecoder("utf-8");
  const texts = new Map<string, string>();
  let unreadable = false;
  for (const f of files) {
    if (ASSET_EXT.test(f.path)) continue;
    if (f.bytes.subarray(0, 8192).includes(0)) unreadable = true;
    else texts.set(f.path, decoder.decode(f.bytes));
  }

  const manifest = json(texts.get(".claude-plugin/plugin.json"));
  const isPlugin = texts.has(".claude-plugin/plugin.json");
  const parts = [...texts].filter(([path]) => (isPlugin ? SKILL_FILE.test(path) || PART_FILE.test(path) : path === "SKILL.md"));

  const code: Code[] = [];
  const tools: string[] = [];
  for (const [path, text] of texts) {
    if (path.toLowerCase().endsWith(".md")) {
      code.push(...fences(text));
      const front = frontmatter(text);
      tools.push(front.get("allowed-tools") ?? "", front.get("tools") ?? "");
    } else if (CODE_EXT.test(path) || CODE_DIR.test(path) || text.startsWith("#!")) {
      const shell = SHELL_EXT.test(path) || /^#!.{0,100}\b(ba|z|da)?sh\b/.test(text);
      code.push({ text, shell });
    }
  }

  const mcp = texts.has(".mcp.json") || manifest.mcpServers !== undefined;
  const hooks = texts.has("hooks/hooks.json") || manifest.hooks !== undefined;
  const hookText = texts.get("hooks/hooks.json");
  if (hookText) code.push({ text: hookText, shell: true });

  const declared = tools.join(" ");
  const any = (pattern: RegExp, only?: (c: Code) => boolean): boolean => code.some((c) => (!only || only(c)) && pattern.test(c.text));

  const env = new Set<string>();
  const addEnv = (name: string | undefined) => {
    if (name && /^[A-Z_][A-Z0-9_]{1,63}$/.test(name) && !HOST_VARS.has(name) && !name.startsWith("CLAUDE_")) env.add(name);
  };
  for (const c of code) {
    for (const m of c.text.matchAll(/\bprocess\.env(?:\.|\[\s{0,3}['"])([A-Z_][A-Z0-9_]{0,63})/g)) addEnv(m[1]);
    for (const m of c.text.matchAll(/\bos\.(?:environ(?:\.get)?\s{0,3}[[(]|getenv\s{0,3}\()\s{0,3}['"]([A-Z_][A-Z0-9_]{0,63})/g)) addEnv(m[1]);
    if (!c.shell) continue;
    // A name the script assigns itself is its own variable, not something it reads from outside.
    const own = new Set<string>();
    for (const m of c.text.matchAll(/(?:^|[\s;(])(?:for\s{1,3}|read\s{1,3}(?:-r\s{1,3})?)?([A-Z_][A-Z0-9_]{0,63})(?:=|\s{1,3}in\s)/gm)) own.add(m[1]!);
    for (const m of c.text.matchAll(/\$\{?([A-Z_][A-Z0-9_]{0,63})/g)) if (!own.has(m[1]!)) addEnv(m[1]);
  }
  const requires = manifest.requires as { env?: Array<{ name?: unknown }> } | undefined;
  if (Array.isArray(requires?.env)) for (const e of requires.env) if (typeof e?.name === "string") addEnv(e.name);

  // Anything we could not read, or a server whose code we cannot see, may reach further.
  const absent: Access = unreadable || mcp ? "unknown" : "none-found";
  const access = (found: boolean): Access => (found ? "found" : absent);

  const announced = parts.reduce((n, [, text]) => {
    const front = frontmatter(text);
    return n + (front.get("name")?.length ?? 0) + (front.get("description")?.length ?? 0);
  }, 0);

  return {
    contents: pluginContents(files),
    context: {
      // No frontmatter means nothing to measure, which is not the same as costing nothing.
      startTokens: announced ? tokens(announced) : null,
      useTokens: parts.length ? tokens(parts.reduce((n, [, text]) => n + text.length, 0)) : null,
      mcp,
    },
    access: {
      shell: access(hooks || /\bBash\b/.test(declared) || code.some((c) => c.shell && c.text.trim() !== "") || any(SHELL_CALL)),
      network: access(/\bWeb(Fetch|Search)\b/.test(declared) || any(NETWORK)),
      files: access(
        /\b(Read|Write|Edit|MultiEdit|Glob|Grep|NotebookEdit)\b/.test(declared) || any(FILE_CODE) || any(FILE_SHELL, (c) => c.shell),
      ),
      env: access(env.size > 0),
      envNames: [...env].sort().slice(0, MAX_ENV_NAMES),
    },
  };
}
