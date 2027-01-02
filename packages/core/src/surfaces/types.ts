import type { HarnessResourceKind } from "../portability/types.js";
import type { EnvRefDialect } from "../compile/env-refs.js";
import type { NativePluginInstaller } from "../plugins/installer.js";
import type { SubagentNaming } from "../codecs/subagents.js";
import type { McpDialect } from "./mcp-dialects.js";

/**
 * Surface model (design.md §2, D1).
 *
 * A surface is one installation form of a harness with its own config store —
 * Claude Code and Claude Desktop are different surfaces of the same product,
 * while the ChatGPT desktop app, Codex CLI, and Codex IDE extension are one
 * surface (they share `~/.codex/config.toml`). Surfaces are the unit of
 * comparison: each surface gets its own column in the machine grid.
 */
export const SURFACE_IDS = [
  "claude-code",
  "claude-desktop",
  "copilot-vscode",
  "copilot-cli",
  "codex",
  "grok-build",
  "pi",
  "opencode",
  "devin",
  "gemini",
  "junie",
  "grok-cli",
  "antigravity",
  "zed",
  "cline",
  "goose",
  "kilo",
  "kiro",
  "qwen",
  "amp",
] as const;

export type SurfaceId = (typeof SURFACE_IDS)[number];

/**
 * Surfaces with a compile adapter today — the legacy compile-target set.
 * Maps keyed `Record<CompileSurfaceId, ...>` regain compile-time
 * exhaustiveness over exactly this set: adding an id here without extending
 * every such map fails to compile. Tasks 6–8 extend it as new surfaces
 * (claude-desktop, copilot-cli, pi) gain adapters.
 */
export const COMPILE_SURFACE_IDS = [
  "claude-code",
  "grok-build",
  "copilot-vscode",
  "codex",
  "opencode",
  "devin",
  "gemini",
  "junie",
  "grok-cli",
  "antigravity",
  "zed",
  "cline",
  "goose",
  "kilo",
  "kiro",
  "qwen",
  "amp",
] as const;

export type CompileSurfaceId = (typeof COMPILE_SURFACE_IDS)[number];

/** Narrowing guard: whether `id` has a compile adapter today. */
export function isCompileSurface(id: SurfaceId): id is CompileSurfaceId {
  return (COMPILE_SURFACE_IDS as readonly SurfaceId[]).includes(id);
}

/**
 * Surface ids that were renamed (cursor, windsurf) and their current ids.
 * Use this, not {@link SURFACE_ALIASES}, wherever a field holds adapter or
 * harness ids: `agents-md` is a real adapter id there and must not become
 * `codex`.
 */
export const RENAMED_SURFACE_IDS: Readonly<Record<string, SurfaceId>> = {
  cursor: "grok-build",
  windsurf: "devin",
};

/** Resolve a renamed id to its current id; every other name (agents-md included) passes through. */
export function resolveRenamedSurfaceId(name: string): string {
  return Object.prototype.hasOwnProperty.call(RENAMED_SURFACE_IDS, name)
    ? RENAMED_SURFACE_IDS[name]
    : name;
}

/**
 * Names accepted at every input boundary (harness.yaml `targets`, CLI flags,
 * bundles, persisted state) that are not canonical surface ids. Legacy ids
 * `cursor` and `windsurf` resolve to their renamed surfaces; `agents-md`
 * means "write AGENTS.md for any AGENTS.md-reading tool" and resolves to the
 * codex surface (AGENTS.md + `.agents/skills`, no MCP file), the most generic
 * member of the AGENTS.md family. Writers always emit canonical ids.
 *
 * The `cursor`/`windsurf` entries mirror `aliases` on the registry
 * descriptors; a test keeps the two in step.
 */
export const SURFACE_ALIASES: Readonly<Record<string, SurfaceId>> = {
  ...RENAMED_SURFACE_IDS,
  "agents-md": "codex",
};

/** Resolve an alias to its canonical surface id; any other name passes through. */
export function resolveSurfaceAlias(name: string): string {
  return Object.prototype.hasOwnProperty.call(SURFACE_ALIASES, name)
    ? SURFACE_ALIASES[name]
    : name;
}

/**
 * Every spelling a persisted row may carry for `id`: the canonical id first,
 * then legacy aliases that resolve to it. Readers of stored surface ids query
 * with these instead of rewriting rows in place.
 */
export function surfaceSpellings(id: string): string[] {
  const canonical = resolveRenamedSurfaceId(id);
  return [
    canonical,
    ...Object.keys(RENAMED_SURFACE_IDS).filter((alias) => RENAMED_SURFACE_IDS[alias] === canonical),
  ];
}

/** Product-family renames, same rule as {@link SURFACE_ALIASES}. */
export const FAMILY_ALIASES: Readonly<Record<string, string>> = {
  cursor: "grok",
  windsurf: "devin",
};

/** Resolve a legacy product-family name; any other name passes through. */
export function resolveFamilyAlias(name: string): string {
  return Object.prototype.hasOwnProperty.call(FAMILY_ALIASES, name)
    ? FAMILY_ALIASES[name]
    : name;
}

/** @deprecated Use {@link SURFACE_ALIASES}. */
export const TARGET_ALIASES = SURFACE_ALIASES;

/** @deprecated Use {@link resolveSurfaceAlias}. */
export function resolveTargetAlias<T extends string>(name: T): T | SurfaceId {
  return resolveSurfaceAlias(name) as T | SurfaceId;
}

/** The harness products surfaces belong to (multiple surfaces may share one). */
export const PRODUCT_FAMILIES = [
  "claude", "copilot", "codex", "grok", "pi", "opencode",
  "devin", "gemini", "junie", "antigravity", "zed", "cline", "goose", "kilo", "kiro", "qwen", "amp",
] as const;

/** The harness product a surface belongs to (multiple surfaces may share one). */
export type ProductFamily = (typeof PRODUCT_FAMILIES)[number];

/** Whether a store applies on `platform` (see {@link ConfigStore.platforms}). */
export function storeAppliesOn(store: ConfigStore, platform: "darwin" | "win32" | "linux"): boolean {
  return store.platforms === undefined || store.platforms.includes(platform);
}

/** Note: "user" corresponds to "personal" in the portability layer vocabulary (HarnessScope). */
export type SurfaceScope = "user" | "project";

/**
 * Format families handled by generic executors, plus irregular formats that
 * implement a code codec (design.md §3, D2).
 */
export type StoreFormatId =
  | "json-mcpservers"      // { mcpServers: {...} } and variants via shape.rootKey
  | "mcp-config"           // any MCP map in json/jsonc/toml/yaml, entry shape described by ConfigStore.mcp
  | "json-generic"         // settings-style JSON
  | "toml-codex"           // code codec (read-only for now)
  | "json-opencode"        // code codec (merged opencode.json)
  | "skills-dir"           // SKILL.md tree
  | "markdown-instructions" // one markdown file; with shape.directory, every *.md/*.mdc in the dir
  | "json-claude-plugins"  // code codec (Claude Code installed_plugins.json)
  | "toml-codex-plugins"  // code codec ([plugins."name@marketplace"] in config.toml)
  | "json-hooks"           // `hooks` map in a settings or hooks file; with shape.directory, every *.json in the dir (read-only)
  | "toml-hooks"           // `[hooks]` in Codex config.toml (read-only)
  | "subagents-dir"        // one subagent per file, .md or Codex .toml, subfolders included (read-only)
  | "dir-copilot-plugins"; // code codec (installed-plugins/{marketplace}/{plugin}/ directory tree, read-only)

/**
 * Per-OS path overrides. The entry for the current platform wins; a missing
 * key falls back to the accompanying `path` field, which holds the
 * darwin/default value.
 */
export type PlatformPathOverrides = Partial<Record<"darwin" | "win32" | "linux", string>>;

/** One config file or directory a surface reads a resource kind from. */
export interface ConfigStore {
  kind: HarnessResourceKind;
  scope: SurfaceScope;
  formatId: StoreFormatId;
  /**
   * Project-relative (scope "project") or home-relative (scope "user") path.
   * Holds the darwin/default value; a matching pathByPlatform entry wins.
   */
  path: string;
  /** Per-OS overrides: the current platform's entry wins; a missing key falls back to `path`. */
  pathByPlatform?: PlatformPathOverrides;
  shape?: {
    /** Root object key holding the server map (default "mcpServers"). */
    rootKey?: string;
    /** Env-reference spelling the tool resolves (default "plain": `${NAME}`; "vscode": `${env:NAME}`). */
    envRefDialect?: EnvRefDialect;
    /**
     * The path is a directory of instruction files (*.md/*.mdc), not a single
     * file — e.g. Cursor's .cursor/rules. Also set on every other store whose
     * path is a directory to list, except skills and Copilot plugins.
     */
    directory?: true;
    /** `subagents-dir` only: where a subagent's name comes from; "toml" reads Codex's files. */
    subagents?: SubagentNaming | "toml";
  };
  /**
   * Files whose `enabledPlugins` map records whether each install in THIS
   * store is active — Claude Code keeps the install list and the enable/
   * disable state in different files (`claude plugin disable` writes
   * `enabledPlugins` into settings, not into the install record). Later
   * entries override earlier ones, and an entry is consulted only for
   * installs of its own scope. Paths are relative to that scope's root.
   */
  enablement?: Array<{ scope: SurfaceScope; path: string }>;
  /** Inventory from this store may be incomplete or ambiguous (e.g. VS Code profile dirs). */
  needsConfirmation?: boolean;
  /** File syntax when the formatId alone does not say (e.g. JSON with comments). */
  syntax?: "json" | "jsonc" | "toml" | "yaml";
  /** Entry shape of an `mcp-config` store (replaces `shape.rootKey` / `shape.envRefDialect`). */
  mcp?: McpDialect;
  /** `false`: HarnessKit reads this store but never writes it. */
  writable?: false;
  /**
   * The only operating systems the vendor documents this store for. Absent =
   * every OS. On another OS the store does not exist for HarnessKit: it is
   * neither read nor written, and the write allowlist omits it.
   */
  platforms?: Array<"darwin" | "win32" | "linux">;
  /**
   * Other project-relative paths at the same scope that hold the same config
   * (Kilo's `kilo.jsonc` and `.kilo/kilo.jsonc`). A write goes to the one
   * that exists, and is refused when more than one does.
   */
  siblingPaths?: string[];
  /**
   * The store only takes effect while another file holds a given value
   * (e.g. an experimental flag in a settings file). `jsonPath` addresses the
   * value inside `file`, read at `scope`.
   */
  writeWhen?: {
    /** Path of the file to read, relative to `scope`'s root; JSONC. */
    file: string;
    /** Per-OS overrides of `file`: the current platform's entry wins. */
    pathByPlatform?: PlatformPathOverrides;
    scope: SurfaceScope;
    jsonPath: string[];
    equals: unknown;
  };
  /** The harness asks the user to trust the project before it reads this store. */
  trustGated?: true;
  /** The vendor deprecates this store after this month (YYYY-MM). */
  deprecatedAfter?: string;
}

/**
 * Formats recording a surface's *registered plugin marketplaces* (AC-4).
 * Marketplaces are not a `HarnessResourceKind` — they are where plugins come
 * from, not configuration a user holds — so they travel beside the resource
 * pipeline rather than through it.
 */
export type MarketplaceFormatId =
  | "json-claude-marketplaces" // Claude Code known_marketplaces.json
  | "toml-codex-marketplaces"; // [marketplaces.ID] in ~/.codex/config.toml

/** One file a surface records its registered plugin marketplaces in. */
export interface MarketplaceStore {
  scope: SurfaceScope;
  formatId: MarketplaceFormatId;
  /**
   * Project-relative (scope "project") or home-relative (scope "user") path.
   * Holds the darwin/default value; a matching pathByPlatform entry wins.
   */
  path: string;
  /** Per-OS overrides: the current platform's entry wins; a missing key falls back to `path`. */
  pathByPlatform?: PlatformPathOverrides;
}

/**
 * How a surface installs plugins (AC-18, AC-19).
 *
 * `native` drives the surface's own installer through ProcessRunner — the
 * only correct mechanism where one exists, since writing the install record
 * by hand would leave it disagreeing with the tool's cache. `unpack` is for
 * surfaces with no plugin model at all (pi, opencode): HarnessKit writes the
 * plugin's SKILLS into surface-native locations itself and records the paths
 * so a later uninstall can remove exactly those. Instructions and MCP servers
 * are not unpacked (see plugins/unpack.ts).
 *
 * Absent means neither is available and plugin cells stay read-only.
 *
 * Independent of `notApplicable`. pi lists `plugin` as not-applicable AND
 * declares an unpack model: the first says pi has no plugin concept (true,
 * and why it is never a gap target), the second says HarnessKit can still
 * place a plugin's contents there when a user explicitly asks. Cell status
 * describes the harness; this describes what we can do to it.
 */
export type PluginInstallModel =
  | ({ kind: "native" } & NativePluginInstaller)
  | { kind: "unpack" };

/** Detection probe: the probe path existing on disk ⇒ surface detected. */
export interface DetectProbe {
  scope: SurfaceScope;
  /** Holds the darwin/default value; a matching pathByPlatform entry wins. */
  path: string;
  /** Per-OS overrides: the current platform's entry wins; a missing key falls back to `path`. */
  pathByPlatform?: PlatformPathOverrides;
}

/** Pure-data description of one surface (compiled into the definitions bundle). */
export interface SurfaceDescriptor {
  id: SurfaceId;
  label: string;
  family: ProductFamily;
  priority: boolean;
  /** CLI binary (or binaries; any one suffices) probed for tool availability (used by `harness doctor`). */
  requiredBinary?: string | string[];
  /** Detection probes: any listed path existing ⇒ surface detected. */
  detect: DetectProbe[];
  /** ISO date (YYYY-MM-DD) the descriptor's paths and formats were last checked against vendor docs. */
  verifiedAt: string;
  /** Vendor documentation URLs the descriptor was verified against; never empty. */
  docs: string[];
  /** Other names users and tools call this surface (e.g. a former product name). */
  aliases?: string[];
  /** macOS `.app` bundle names looked up under `/Applications` and `~/Applications`. */
  appBundles?: string[];
  /**
   * Project-relative paths that only suggest this surface, because other
   * harnesses read them too (e.g. `AGENTS.md`). They never detect it alone.
   */
  ambiguousDetect?: string[];
  /** Skills directory layout for compile output: flat = skills/name/, nested = skills/owner/repo/name/. Absent = flat. */
  skillsLayout?: "nested";
  /** The tool reads its project skills directory natively; no deploy step beyond writing the files. */
  skillsReadDirect?: true;
  /**
   * Compile-target overrides. The compile target (`getTarget`) is derived
   * from the stores above; these fields exist only where that derivation
   * cannot reproduce the value the compiler writes today.
   */
  /** Instruction file the compiler writes when it differs from the project instructions store (e.g. one `.mdc` inside Cursor's rules directory). */
  compileInstructionFile?: string;
  /** Compile-target label when it differs from `label`. */
  compileLabel?: string;
  /** Compile-target binary when it differs from `requiredBinary`. */
  compileRequiredBinary?: string;
  /** Compile-target project skills dir when it differs from the first project skills store; `null` = installed through the plugin system. */
  compileSkillsDir?: string | null;
  /** Compile-target personal skills dir when it differs from the first user skills store. */
  compileGlobalSkillsDir?: string;
  stores: ConfigStore[];
  /**
   * Resource kinds this harness has no concept of. Three-state semantics per
   * kind: listed in `stores` = managed here; listed in `notApplicable` = the
   * harness lacks the concept entirely; in neither = the harness has the
   * concept but no locally managed store, so the grid cell renders
   * "unmanaged locally" (e.g. claude-desktop skills, which are cloud-side).
   */
  notApplicable: HarnessResourceKind[];
  /**
   * Where this surface records its registered plugin marketplaces (AC-4).
   * Absent means HarnessKit cannot enumerate this surface's marketplaces —
   * which is NOT the same as the surface having no plugin model. Read it
   * together with `notApplicable`: `plugin` listed there means the harness
   * has no plugin concept at all; `plugin` absent from both `stores` and
   * `notApplicable` means it has one HarnessKit does not yet read locally.
   */
  marketplaces?: MarketplaceStore[];
  /** How this surface installs plugins; absent = plugin cells are read-only. */
  pluginInstall?: PluginInstallModel;
  /** Distinct clients sharing this surface's config store. */
  mergedClients?: string[];
}
