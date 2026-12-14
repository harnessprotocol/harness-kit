// What a plugin holds, worked out from the archived files the way Claude Code loads them
// (specs/marketplace-contents/design.md). Files are untrusted: nothing is executed or read from
// disk, and a declaration that cannot be followed gives null, never zero.
import type { ExtractedFile } from "./archive.js";

/** Number found per type. 0: none found in these files. null: unknown. */
export interface Contents {
  skills: number | null;
  commands: number | null;
  agents: number | null;
  /** Hook handlers. */
  hooks: number | null;
  /** Entries in `modules`: what makes a plugin a mod. */
  mods: number | null;
  mcpServers: number | null;
}

export const CONTENT_TYPES = ["skills", "commands", "agents", "hooks", "mods", "mcpServers"] as const;

const MANIFEST = ".claude-plugin/plugin.json";
const HOOKS_FILE = "hooks/hooks.json";
const MCP_FILE = ".mcp.json";
/** Far past any real manifest; bounds the work a hostile one can cause. */
const MAX_DECLARED = 200;

type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
const list = (value: unknown): unknown[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

/** A declared path as an archive path ("" is the plugin's root), or null when it leaves the folder. */
function localPath(value: unknown): string | null {
  if (typeof value !== "string" || value === "" || value.startsWith("/") || value.includes("\\")) return null;
  const parts = value.split("/").filter((p) => p !== "" && p !== ".");
  return parts.includes("..") ? null : parts.join("/");
}

export function pluginContents(files: ExtractedFile[]): Contents {
  const byPath = new Map(files.map((f) => [f.path, f.bytes]));
  const paths = [...byPath.keys()];
  const broken = new Set<keyof Contents>();

  /** The file as a JSON object; undefined when it is absent or is anything else. */
  const read = (path: string): Json | undefined => {
    const bytes = byPath.get(path);
    if (!bytes) return undefined;
    try {
      return object(JSON.parse(new TextDecoder("utf-8").decode(bytes)));
    } catch {
      return undefined;
    }
  };
  const fail = (...types: Array<keyof Contents>) => types.forEach((t) => broken.add(t));

  const parsed = read(MANIFEST);
  if (byPath.has(MANIFEST) && !parsed) fail(...CONTENT_TYPES);
  const manifest = parsed ?? {};

  const declared = (key: string, type: keyof Contents): unknown[] => {
    const entries = list(manifest[key]);
    if (entries.length > MAX_DECLARED) fail(type);
    return entries.slice(0, MAX_DECLARED);
  };

  /** The .md files a declared file or folder stands for. */
  const markdownAt = (path: string): string[] =>
    byPath.has(path)
      ? path.endsWith(".md")
        ? [path]
        : []
      : paths.filter((p) => p.endsWith(".md") && (path === "" || p.startsWith(`${path}/`)));

  /** Commands and agents: a manifest key replaces the default folder. */
  const parts = (key: "commands" | "agents"): number => {
    if (manifest[key] === undefined) return markdownAt(key).length;
    // `commands` may also be a map of name to { source } or { content }.
    const map = key === "commands" ? object(manifest[key]) : undefined;
    if (map) return Object.keys(map).length;
    const found = new Set<string>();
    for (const entry of declared(key, key)) {
      const path = localPath(entry);
      const matches = path === null ? [] : markdownAt(path);
      if (!matches.length) fail(key);
      for (const m of matches) found.add(m);
    }
    return found.size;
  };

  // Skills: a manifest key adds to the default folder.
  const skills = new Set(paths.filter((p) => /^skills\/[^/]+\/SKILL\.md$/.test(p)));
  for (const entry of declared("skills", "skills")) {
    const path = localPath(entry);
    const prefix = path ? `${path}/` : "";
    const own = `${prefix}SKILL.md`;
    const matches =
      path === null
        ? []
        : byPath.has(own)
          ? [own]
          : paths.filter((p) => p.startsWith(prefix) && /^[^/]+\/SKILL\.md$/.test(p.slice(prefix.length)));
    if (!matches.length) fail("skills");
    for (const m of matches) skills.add(m);
  }
  if (manifest.skills === undefined && byPath.has("SKILL.md") && !paths.some((p) => p.startsWith("skills/"))) skills.add("SKILL.md");

  // Hooks and mods: hooks/hooks.json and the manifest's `hooks` merge.
  let hooks = 0;
  let mods = 0;
  const hookFiles = new Set<string>();
  const addHooks = (doc: Json, events: Json) => {
    mods += list(doc.modules).filter((m) => typeof m === "string").length;
    for (const [event, matchers] of Object.entries(events)) {
      if (event === "modules") continue;
      for (const matcher of list(matchers)) hooks += list(object(matcher)?.hooks).length;
    }
  };
  const addHookFile = (path: string | null) => {
    if (path !== null && hookFiles.has(path)) return;
    const doc = path === null ? undefined : read(path);
    if (!doc) return fail("hooks", "mods");
    hookFiles.add(path!);
    addHooks(doc, object(doc.hooks) ?? {});
  };
  if (byPath.has(HOOKS_FILE)) addHookFile(HOOKS_FILE);
  for (const entry of declared("hooks", "hooks")) {
    const inline = object(entry);
    if (inline) addHooks(inline, object(inline.hooks) ?? inline);
    else addHookFile(localPath(entry));
  }

  // MCP servers: .mcp.json and the manifest merge, and a repeated name counts once.
  const servers = new Set<string>();
  const addServers = (map: Json) => {
    for (const [name, value] of Object.entries(map)) if (object(value)) servers.add(name);
  };
  const addServerFile = (path: string | null) => {
    const doc = path === null ? undefined : read(path);
    if (!doc) return fail("mcpServers");
    addServers(object(doc.mcpServers) ?? doc);
  };
  if (byPath.has(MCP_FILE)) addServerFile(MCP_FILE);
  for (const entry of declared("mcpServers", "mcpServers")) {
    const inline = object(entry);
    if (inline) addServers(inline);
    // A packaged server, by path or address: one server we do not open.
    else if (typeof entry === "string" && /\.(mcpb|dxt)$/i.test(entry)) servers.add(entry);
    else addServerFile(localPath(entry));
  }

  const result = (type: keyof Contents, count: number): number | null => (count > 0 ? count : broken.has(type) ? null : 0);
  return {
    skills: result("skills", skills.size),
    commands: result("commands", parts("commands")),
    agents: result("agents", parts("agents")),
    hooks: result("hooks", hooks),
    mods: result("mods", mods),
    mcpServers: result("mcpServers", servers.size),
  };
}
