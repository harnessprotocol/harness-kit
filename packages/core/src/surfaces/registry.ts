import { SURFACE_IDS } from "./types.js";
import type { SurfaceDescriptor, SurfaceId } from "./types.js";
import {
  AMP_DIALECT,
  ANTIGRAVITY_DIALECT,
  CLINE_DIALECT,
  COPILOT_CLI_DIALECT,
  COPILOT_PORTABLE_DIALECT,
  DEVIN_DIALECT,
  GEMINI_DIALECT,
  GOOSE_DIALECT,
  GROK_CLI_DIALECT,
  JUNIE_DIALECT,
  KIRO_DIALECT,
  OPENCODE_V1_DIALECT,
  OPENCODE_V2_DIALECT,
  PI_DIALECT,
  QWEN_DIALECT,
  ZED_DIALECT,
} from "./mcp-dialects.js";

/**
 * The Surface registry: pure per-surface path/binary/store metadata that keys
 * the cross-harness portability engine (design.md §2–3). This supersedes the
 * legacy compile-target metadata in adapters/target-metadata.ts (now also
 * keyed by `SurfaceId`); the capability matrix in portability/capabilities.ts
 * derives its cells for all 11 surfaces from this registry.
 *
 * Store paths are project-relative (scope "project") or home-relative
 * (scope "user"); `pathByPlatform` overrides `path` per OS. Each surface's
 * `verifiedAt` says when its paths were last checked against vendor docs.
 *
 * The table is keyed by SurfaceId so that adding an id to SURFACE_IDS
 * without a registry entry fails to compile.
 */
const SURFACE_TABLE: Record<SurfaceId, Omit<SurfaceDescriptor, "id">> = {
  "claude-code": {
    label: "Claude Code",
    verifiedAt: "2026-12-07",
    docs: ["https://code.claude.com/docs/en/plugins"],
    family: "claude",
    priority: true,
    requiredBinary: "claude",
    // Claude Code installs skills through the plugin system, not a project dir.
    compileSkillsDir: null,
    detect: [
      { scope: "project", path: "CLAUDE.md" },
      { scope: "project", path: ".claude" },
      { scope: "project", path: ".mcp.json" },
      { scope: "user", path: ".claude" },
    ],
    stores: [
      { kind: "mcp-server", scope: "user", formatId: "json-mcpservers", path: ".claude.json" },
      { kind: "permissions", scope: "user", formatId: "json-generic", path: ".claude/settings.json" },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".claude/skills" },
      { kind: "instructions", scope: "user", formatId: "markdown-instructions", path: ".claude/CLAUDE.md" },
      { kind: "mcp-server", scope: "project", formatId: "json-mcpservers", path: ".mcp.json" },
      { kind: "permissions", scope: "project", formatId: "json-generic", path: ".claude/settings.json" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".claude/skills" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: "CLAUDE.md" },
      // One user-scoped file records BOTH scopes: project-local installs are
      // entries carrying a projectPath. The codec stamps each entry's own
      // scope and filters project installs to the observed project root, so
      // this store is declared once, at user scope, not twice.
      {
        kind: "plugin",
        scope: "user",
        formatId: "json-claude-plugins",
        path: ".claude/plugins/installed_plugins.json",
        // `claude plugin enable/disable` writes `enabledPlugins` into
        // settings, not into the install record, so enablement is read from
        // there. Order is precedence, verified against `claude plugin list`
        // with an isolated CLAUDE_CONFIG_DIR: the PROJECT files override the
        // user file (and do so for user-scope installs too), while
        // `~/.claude/settings.local.json` is NOT consulted at all — a `true`
        // there does not override a `false` in `~/.claude/settings.json`.
        // Managed/enterprise settings are out of scope.
        enablement: [
          { scope: "user", path: ".claude/settings.json" },
          { scope: "project", path: ".claude/settings.json" },
          { scope: "project", path: ".claude/settings.local.json" },
        ],
      },
      { kind: "hook", scope: "user", formatId: "json-hooks", path: ".claude/settings.json" },
      { kind: "hook", scope: "project", formatId: "json-hooks", path: ".claude/settings.json" },
      { kind: "hook", scope: "project", formatId: "json-hooks", path: ".claude/settings.local.json" },
      { kind: "subagent", scope: "user", formatId: "subagents-dir", path: ".claude/agents", shape: { directory: true, subagents: "frontmatter" } },
      { kind: "subagent", scope: "project", formatId: "subagents-dir", path: ".claude/agents", shape: { directory: true, subagents: "frontmatter" } },
    ],
    notApplicable: [],
    marketplaces: [
      { scope: "user", formatId: "json-claude-marketplaces", path: ".claude/plugins/known_marketplaces.json" },
    ],
    // Verbs and flags read from `claude plugin --help`, not assumed.
    // `--scope` takes user/project/local; HarnessKit's project scope maps to
    // `project` (the committed settings file) rather than `local`, because a
    // sync between machines should land somewhere a team shares.
    pluginInstall: {
      kind: "native",
      binary: "claude",
      installArgs: ["plugin", "install"],
      uninstallArgs: ["plugin", "uninstall"],
      installSelector: "identity",
      uninstallSelector: "identity",
      // `--scope` takes user/project/local. HarnessKit's two scopes map to
      // user/project, but `nativeValues` lets a copy REPRODUCE the scope the
      // source actually used: reproducing a `local` install (private, in
      // settings.local.json) as `project` (committed, team-shared) would
      // escalate it from private to shared without the user asking.
      scope: {
        flag: "--scope",
        values: { user: "user", project: "project" },
        nativeValues: ["user", "project", "local"],
      },
    },
  },
  "claude-desktop": {
    label: "Claude Desktop",
    verifiedAt: "2026-12-07",
    docs: ["https://modelcontextprotocol.io/docs/develop/connect-local-servers"],
    family: "claude",
    priority: true,
    detect: [
      {
        scope: "user",
        path: "Library/Application Support/Claude/claude_desktop_config.json",
        pathByPlatform: {
          darwin: "Library/Application Support/Claude/claude_desktop_config.json",
          linux: ".config/Claude/claude_desktop_config.json",
          win32: "AppData/Roaming/Claude/claude_desktop_config.json",
        },
      },
    ],
    stores: [
      {
        kind: "mcp-server",
        scope: "user",
        formatId: "json-mcpservers",
        path: "Library/Application Support/Claude/claude_desktop_config.json",
        pathByPlatform: {
          darwin: "Library/Application Support/Claude/claude_desktop_config.json",
          linux: ".config/Claude/claude_desktop_config.json",
          win32: "AppData/Roaming/Claude/claude_desktop_config.json",
        },
      },
    ],
    notApplicable: ["plugin", "permissions"],
  },
  "copilot-vscode": {
    label: "GitHub Copilot (VS Code)",
    verifiedAt: "2027-01-02",
    docs: ["https://code.visualstudio.com/docs/agents/reference/mcp-configuration"],
    family: "copilot",
    priority: true,
    requiredBinary: "code",
    // Legacy compile target values, kept until a later task corrects them.
    compileLabel: "GitHub Copilot",
    compileRequiredBinary: "copilot",
    compileGlobalSkillsDir: ".copilot/skills",
    ambiguousDetect: [".github", "AGENTS.md"],
    detect: [
      { scope: "project", path: ".github/copilot-instructions.md" },
      { scope: "project", path: ".vscode/mcp.json" },
      { scope: "project", path: ".github/skills" },
      {
        scope: "user",
        path: "Library/Application Support/Code/User/mcp.json",
        pathByPlatform: {
          darwin: "Library/Application Support/Code/User/mcp.json",
          linux: ".config/Code/User/mcp.json",
          win32: "AppData/Roaming/Code/User/mcp.json",
        },
      },
    ],
    stores: [
      // The Copilot harness reads this file directly, whether or not the
      // experimental `chat.mcp.workspaceRootConfig.enabled` setting is on: that
      // setting only offers it in VS Code's guided setup.
      {
        kind: "mcp-server",
        scope: "project",
        formatId: "mcp-config",
        path: ".mcp.json",
        syntax: "jsonc",
        mcp: COPILOT_PORTABLE_DIALECT,
      },
      // The deprecated Local harness's file, which the vendor removes in Feb
      // 2027. Still read, so existing servers show up and can be copied out.
      {
        kind: "mcp-server",
        scope: "project",
        formatId: "json-mcpservers",
        path: ".vscode/mcp.json",
        shape: { rootKey: "servers", envRefDialect: "vscode" },
        deprecatedAfter: "2027-02",
        writable: false,
      },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: ".github/copilot-instructions.md" },
      {
        kind: "instructions",
        scope: "project",
        formatId: "markdown-instructions",
        path: ".github/instructions",
        // *.instructions.md files. The directory writer appends `.md` to an
        // entry name, and a name read from here already ends in
        // `.instructions.md`, so a write would mangle it: read-only.
        shape: { directory: true },
        writable: false,
      },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".github/skills" },
      // The user file VS Code and Copilot CLI share. VS Code's guided setup
      // writes it as "Copilot Global".
      {
        kind: "mcp-server",
        scope: "user",
        formatId: "mcp-config",
        path: ".copilot/mcp-config.json",
        syntax: "json",
        mcp: COPILOT_CLI_DIALECT,
      },
      // The default profile's Local harness file, deprecated with the project
      // one and read-only for the same reason.
      {
        kind: "mcp-server",
        scope: "user",
        formatId: "json-mcpservers",
        path: "Library/Application Support/Code/User/mcp.json",
        pathByPlatform: {
          darwin: "Library/Application Support/Code/User/mcp.json",
          linux: ".config/Code/User/mcp.json",
          win32: "AppData/Roaming/Code/User/mcp.json",
        },
        shape: { rootKey: "servers", envRefDialect: "vscode" },
        deprecatedAfter: "2027-02",
        writable: false,
        // VS Code profiles keep per-profile copies of User/ — inventory from
        // the default profile dir may be incomplete.
        needsConfirmation: true,
      },
    ],
    notApplicable: [],
  },
  "copilot-cli": {
    label: "GitHub Copilot CLI",
    verifiedAt: "2026-12-07",
    docs: [
      "https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference",
      "https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers",
      "https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference",
    ],
    family: "copilot",
    priority: true,
    requiredBinary: "copilot",
    detect: [{ scope: "user", path: ".copilot" }],
    stores: [
      {
        kind: "mcp-server",
        scope: "user",
        formatId: "mcp-config",
        path: ".copilot/mcp-config.json",
        syntax: "json",
        mcp: COPILOT_CLI_DIALECT,
      },
      { kind: "permissions", scope: "user", formatId: "json-generic", path: ".copilot/settings.json" },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".copilot/skills" },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "instructions", scope: "user", formatId: "markdown-instructions", path: ".copilot/copilot-instructions.md" },
      // `.mcp.json` is shared with Claude Code and VS Code, so it keeps the
      // portable `type: "stdio"` spelling and is read-only here: a write would
      // silently change those harnesses too (C11). `.github/mcp.json` is the
      // CLI's own and its project write target. The CLI loads both only after
      // the user trusts the project. Both read as JSONC.
      {
        kind: "mcp-server",
        scope: "project",
        formatId: "mcp-config",
        path: ".mcp.json",
        syntax: "jsonc",
        mcp: COPILOT_PORTABLE_DIALECT,
        trustGated: true,
        writable: false,
      },
      {
        kind: "mcp-server",
        scope: "project",
        formatId: "mcp-config",
        path: ".github/mcp.json",
        syntax: "jsonc",
        mcp: COPILOT_CLI_DIALECT,
        trustGated: true,
      },
      { kind: "permissions", scope: "project", formatId: "json-generic", path: ".github/copilot/settings.json" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".github/skills" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".claude/skills" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: "AGENTS.md" },
      // `installed-plugins/{marketplace}/{plugin}/`, with `_direct/{plugin}`
      // for plugins installed without a marketplace. Read-only: installs go
      // through `copilot plugin`.
      { kind: "plugin", scope: "user", formatId: "dir-copilot-plugins", path: ".copilot/installed-plugins" },
      { kind: "hook", scope: "user", formatId: "json-hooks", path: ".copilot/settings.json" },
      { kind: "hook", scope: "user", formatId: "json-hooks", path: ".copilot/hooks", shape: { directory: true } },
      { kind: "hook", scope: "project", formatId: "json-hooks", path: ".github/hooks", shape: { directory: true }, trustGated: true },
      { kind: "hook", scope: "project", formatId: "json-hooks", path: ".github/copilot/settings.json", trustGated: true },
      { kind: "hook", scope: "project", formatId: "json-hooks", path: ".github/copilot/settings.local.json", trustGated: true },
      // The CLI also runs the hooks in a repository's Claude Code settings.
      { kind: "hook", scope: "project", formatId: "json-hooks", path: ".claude/settings.json", trustGated: true },
      { kind: "hook", scope: "project", formatId: "json-hooks", path: ".claude/settings.local.json", trustGated: true },
      { kind: "subagent", scope: "user", formatId: "subagents-dir", path: ".copilot/agents", shape: { directory: true, subagents: "path-dashes" } },
      { kind: "subagent", scope: "project", formatId: "subagents-dir", path: ".github/agents", shape: { directory: true, subagents: "path-dashes" } },
    ],
    notApplicable: [],
    // `copilot plugin uninstall --help` documents its argument as
    // "plugin-name or plugin-name@marketplace-name" and its own example uses
    // the qualified form. An earlier reading of the TOP-LEVEL help saw only
    // `<name>` and recorded a selector asymmetry that does not exist; dropping
    // the marketplace also drops the disambiguator when two marketplaces
    // provide the same plugin name.
    //
    // The plugin store above enumerates installs from the config directory;
    // writes still go through the installer below.
    pluginInstall: {
      kind: "native",
      binary: "copilot",
      installArgs: ["plugin", "install"],
      uninstallArgs: ["plugin", "uninstall"],
      installSelector: "identity",
      uninstallSelector: "identity",
    },
  },
  codex: {
    label: "OpenAI Codex",
    verifiedAt: "2026-12-07",
    docs: ["https://learn.chatgpt.com/docs/extend/mcp", "https://learn.chatgpt.com/docs/config-file/config-reference"],
    family: "codex",
    priority: true,
    requiredBinary: "codex",
    skillsReadDirect: true,
    // Legacy compile target value (the registry's user skills dir is .agents/skills).
    compileGlobalSkillsDir: ".codex/skills",
    ambiguousDetect: ["AGENTS.md"],
    // One surface: the ChatGPT desktop app, Codex CLI, and Codex IDE
    // extension all read the same ~/.codex/config.toml.
    mergedClients: ["chatgpt-desktop", "codex-cli", "codex-ide"],
    detect: [
      { scope: "user", path: ".codex" },
      { scope: "project", path: ".codex" },
    ],
    stores: [
      { kind: "mcp-server", scope: "user", formatId: "toml-codex", path: ".codex/config.toml" },
      { kind: "instructions", scope: "user", formatId: "markdown-instructions", path: ".codex/AGENTS.md" },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".agents/skills" },
      // Codex reads project config only after the user trusts the project.
      { kind: "mcp-server", scope: "project", formatId: "toml-codex", path: ".codex/config.toml", trustGated: true },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: "AGENTS.md" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "plugin", scope: "user", formatId: "toml-codex-plugins", path: ".codex/config.toml" },
      { kind: "plugin", scope: "project", formatId: "toml-codex-plugins", path: ".codex/config.toml", trustGated: true },
      { kind: "hook", scope: "user", formatId: "json-hooks", path: ".codex/hooks.json" },
      { kind: "hook", scope: "user", formatId: "toml-hooks", path: ".codex/config.toml" },
      { kind: "hook", scope: "project", formatId: "json-hooks", path: ".codex/hooks.json", trustGated: true },
      { kind: "hook", scope: "project", formatId: "toml-hooks", path: ".codex/config.toml", trustGated: true },
      { kind: "subagent", scope: "user", formatId: "subagents-dir", path: ".codex/agents", shape: { directory: true, subagents: "toml" } },
      { kind: "subagent", scope: "project", formatId: "subagents-dir", path: ".codex/agents", shape: { directory: true, subagents: "toml" } },
    ],
    notApplicable: [],
    marketplaces: [
      { scope: "user", formatId: "toml-codex-marketplaces", path: ".codex/config.toml" },
      { scope: "project", formatId: "toml-codex-marketplaces", path: ".codex/config.toml" },
    ],
    // `codex plugin add|remove` with no scope option, and `--json` — the only
    // machine-readable install result of the three.
    pluginInstall: {
      kind: "native",
      binary: "codex",
      installArgs: ["plugin", "add"],
      uninstallArgs: ["plugin", "remove"],
      installSelector: "identity",
      uninstallSelector: "identity",
      jsonFlag: "--json",
    },
  },
  "grok-build": {
    label: "Grok Build",
    aliases: ["cursor"],
    verifiedAt: "2026-12-07",
    docs: ["https://docs.grok.com/build"],
    family: "grok",
    priority: true,
    // The desktop's shell shims. The legacy `cursor-agent` CLI is now the
    // `grok-cli` surface, binary `grok`. Compile reports `grok-build`.
    requiredBinary: ["grok-build", "cursor"],
    appBundles: ["Grok Build.app", "Cursor.app"],
    skillsLayout: "nested",
    // The compiler writes one .mdc file inside the rules directory store.
    compileInstructionFile: ".cursor/rules/harness.mdc",
    ambiguousDetect: ["AGENTS.md"],
    detect: [
      { scope: "project", path: ".cursor" },
      { scope: "project", path: ".cursor/rules" },
      { scope: "project", path: ".cursor/mcp.json" },
      { scope: "project", path: ".cursor/skills" },
      { scope: "user", path: ".cursor" },
    ],
    stores: [
      { kind: "mcp-server", scope: "user", formatId: "json-mcpservers", path: ".cursor/mcp.json", shape: { envRefDialect: "vscode" } },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".cursor/skills" },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "permissions", scope: "user", formatId: "json-generic", path: ".cursor/cli-config.json" },
      {
        kind: "instructions",
        scope: "user",
        formatId: "markdown-instructions",
        path: ".cursor/rules",
        shape: { directory: true },
      },
      { kind: "mcp-server", scope: "project", formatId: "json-mcpservers", path: ".cursor/mcp.json", shape: { envRefDialect: "vscode" } },
      {
        kind: "instructions",
        scope: "project",
        formatId: "markdown-instructions",
        // A directory of .mdc rule files, not a single markdown file.
        path: ".cursor/rules",
        shape: { directory: true },
      },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".cursor/skills" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "hook", scope: "user", formatId: "json-hooks", path: ".cursor/hooks.json" },
      { kind: "hook", scope: "project", formatId: "json-hooks", path: ".cursor/hooks.json" },
      { kind: "subagent", scope: "user", formatId: "subagents-dir", path: ".cursor/agents", shape: { directory: true, subagents: "frontmatter-or-file" } },
      { kind: "subagent", scope: "project", formatId: "subagents-dir", path: ".cursor/agents", shape: { directory: true, subagents: "frontmatter-or-file" } },
    ],
    notApplicable: [],
  },
  pi: {
    label: "pi",
    verifiedAt: "2026-12-07",
    docs: ["https://github.com/earendil-works/pi", "https://pi.dev"],
    family: "pi",
    priority: true,
    requiredBinary: "pi",
    detect: [
      { scope: "project", path: ".pi" },
      { scope: "user", path: ".pi" },
    ],
    stores: [
      // Built-in MCP (packages/coding-agent/docs): streamable HTTP and stdio
      // only, `${NAME}` refs. The project file takes effect only after the
      // user trusts the project.
      {
        kind: "mcp-server",
        scope: "user",
        formatId: "mcp-config",
        path: ".pi/agent/mcp.json",
        syntax: "json",
        mcp: PI_DIALECT,
      },
      { kind: "permissions", scope: "user", formatId: "json-generic", path: ".pi/agent/settings.json" },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".pi/agent/skills" },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "instructions", scope: "user", formatId: "markdown-instructions", path: ".pi/agent/APPEND_SYSTEM.md" },
      { kind: "instructions", scope: "user", formatId: "markdown-instructions", path: ".pi/agent/AGENTS.md" },
      {
        kind: "mcp-server",
        scope: "project",
        formatId: "mcp-config",
        path: ".pi/mcp.json",
        syntax: "json",
        mcp: PI_DIALECT,
        trustGated: true,
      },
      { kind: "permissions", scope: "project", formatId: "json-generic", path: ".pi/settings.json" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".pi/skills" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: ".pi/APPEND_SYSTEM.md" },
    ],
    // `plugin` STAYS not-applicable: pi has no plugin concept, and the cell
    // status describes the harness, not what HarnessKit can do to it. AC-19's
    // unpack is a separate question — an explicit "put this plugin's contents
    // into pi's native skill and instruction locations", never a gap to be
    // closed by a copy. Conflating the two would make a not-applicable cell
    // start appearing in gap lists.
    notApplicable: ["plugin", "hook", "subagent"],
    pluginInstall: { kind: "unpack" },
  },
  opencode: {
    label: "OpenCode",
    verifiedAt: "2026-12-07",
    docs: ["https://opencode.ai/docs/mcp-servers", "https://opencode.ai/docs/config"],
    family: "opencode",
    priority: true,
    ambiguousDetect: ["AGENTS.md"],
    detect: [
      { scope: "project", path: "opencode.json" },
      { scope: "project", path: "opencode.jsonc" },
      { scope: "project", path: ".opencode" },
      { scope: "user", path: ".config/opencode" },
    ],
    stores: [
      // The codec picks V1 or V2 per file (C5); `mcp` records the V2 default.
      { kind: "mcp-server", scope: "user", formatId: "json-opencode", path: ".config/opencode/opencode.json", syntax: "jsonc", mcp: OPENCODE_V2_DIALECT },
      // Writes target `.json` (the first writable store); the json-opencode
      // writer redirects to `.jsonc` when only that file exists, and refuses
      // when both do.
      { kind: "mcp-server", scope: "user", formatId: "json-opencode", path: ".config/opencode/opencode.jsonc", syntax: "jsonc", mcp: OPENCODE_V2_DIALECT },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".config/opencode/skills" },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".claude/skills" },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "instructions", scope: "user", formatId: "markdown-instructions", path: ".config/opencode/AGENTS.md" },
      { kind: "mcp-server", scope: "project", formatId: "json-opencode", path: "opencode.json", syntax: "jsonc", mcp: OPENCODE_V2_DIALECT },
      { kind: "mcp-server", scope: "project", formatId: "json-opencode", path: "opencode.jsonc", syntax: "jsonc", mcp: OPENCODE_V2_DIALECT },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".opencode/skills" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".claude/skills" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: "AGENTS.md" },
      { kind: "subagent", scope: "user", formatId: "subagents-dir", path: ".config/opencode/agents", shape: { directory: true, subagents: "path" } },
      { kind: "subagent", scope: "project", formatId: "subagents-dir", path: ".opencode/agents", shape: { directory: true, subagents: "path" } },
    ],
    notApplicable: [],
    pluginInstall: { kind: "unpack" },
  },
  // ── Legacy surfaces retained at current fidelity (data carried over ──
  // from adapters/target-metadata.ts TARGETS).
  devin: {
    label: "Devin",
    aliases: ["windsurf"],
    verifiedAt: "2026-12-07",
    docs: [
      "https://docs.devin.ai/cli/extensibility/mcp/configuration",
      "https://docs.devin.ai/desktop/devin-desktop-faq",
      "https://docs.devin.ai/cli/extensibility/skills/overview",
    ],
    family: "devin",
    priority: false,
    // Project scope keeps the legacy folder, which Devin still reads. It reads
    // no ~/.windsurf, so personal skills go to the shared folder it documents;
    // its own ~/.config/devin/skills is %APPDATA% on Windows.
    compileSkillsDir: ".windsurf/skills",
    compileGlobalSkillsDir: ".agents/skills",
    // Devin Desktop (`devin-desktop`, formerly Windsurf) and the Devin CLI
    // (`devin`) read the same ~/.config/devin and .devin/ (C2).
    requiredBinary: ["devin", "devin-desktop"],
    appBundles: ["Devin.app", "Windsurf.app"],
    mergedClients: ["devin-desktop", "devin-cli"],
    ambiguousDetect: ["AGENTS.md"],
    detect: [
      { scope: "project", path: ".devin" },
      { scope: "project", path: ".windsurf" },
      { scope: "user", path: ".config/devin" },
      { scope: "user", path: ".codeium/windsurf" },
    ],
    stores: [
      // C10: vendor docs disagree on the user file; the Desktop's own "Open
      // MCP config file" opens this one, so writes go here and the legacy
      // ~/.codeium/windsurf file is read-only.
      { kind: "mcp-server", scope: "user", formatId: "mcp-config", path: ".config/devin/mcp_config.json", syntax: "json", mcp: DEVIN_DIALECT },
      { kind: "mcp-server", scope: "user", formatId: "mcp-config", path: ".codeium/windsurf/mcp_config.json", syntax: "json", mcp: DEVIN_DIALECT, writable: false },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".config/devin/skills" },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "instructions", scope: "user", formatId: "markdown-instructions", path: ".config/devin/AGENTS.md" },
      { kind: "mcp-server", scope: "project", formatId: "mcp-config", path: ".devin/mcp_config.json", syntax: "json", mcp: DEVIN_DIALECT },
      // Personal, uncommitted override next to the shared file.
      { kind: "mcp-server", scope: "project", formatId: "mcp-config", path: ".devin/mcp_config.local.json", syntax: "json", mcp: DEVIN_DIALECT, writable: false },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".devin/skills" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".windsurf/skills" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: "AGENTS.md" },
      // *.md rule files, one per instruction.
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: ".devin/rules", shape: { directory: true } },
    ],
    notApplicable: [],
  },
  gemini: {
    label: "Gemini CLI (legacy)",
    // Legacy compile target label.
    compileLabel: "Gemini CLI",
    verifiedAt: "2026-12-07",
    docs: ["https://www.geminicli.com/docs/reference/configuration"],
    family: "gemini",
    priority: false,
    requiredBinary: "gemini",
    ambiguousDetect: ["AGENTS.md"],
    detect: [
      { scope: "project", path: ".gemini" },
      // Not `~/.gemini` itself: Antigravity keeps its config in `~/.gemini/config/`,
      // so that directory alone would show a Gemini CLI column on every
      // Antigravity machine. `settings.json` is Gemini CLI's own file.
      { scope: "user", path: ".gemini/settings.json" },
    ],
    stores: [
      { kind: "mcp-server", scope: "user", formatId: "mcp-config", path: ".gemini/settings.json", syntax: "jsonc", mcp: GEMINI_DIALECT },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".gemini/skills" },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "mcp-server", scope: "project", formatId: "mcp-config", path: ".gemini/settings.json", syntax: "jsonc", mcp: GEMINI_DIALECT },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".gemini/skills" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: "AGENTS.md" },
      { kind: "hook", scope: "user", formatId: "json-hooks", path: ".gemini/settings.json" },
      { kind: "hook", scope: "project", formatId: "json-hooks", path: ".gemini/settings.json" },
      { kind: "subagent", scope: "user", formatId: "subagents-dir", path: ".gemini/agents", shape: { directory: true, subagents: "frontmatter" } },
      { kind: "subagent", scope: "project", formatId: "subagents-dir", path: ".gemini/agents", shape: { directory: true, subagents: "frontmatter" } },
    ],
    notApplicable: [],
  },
  junie: {
    label: "Junie",
    verifiedAt: "2026-12-07",
    docs: [
      "https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html",
      "https://junie.jetbrains.com/docs/agent-skills.html",
    ],
    family: "junie",
    priority: false,
    requiredBinary: "junie",
    ambiguousDetect: ["AGENTS.md"],
    detect: [
      { scope: "project", path: ".junie" },
      { scope: "user", path: ".junie" },
    ],
    stores: [
      { kind: "mcp-server", scope: "user", formatId: "mcp-config", path: ".junie/mcp/mcp.json", syntax: "json", mcp: JUNIE_DIALECT },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".junie/skills" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".junie/skills" },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: "AGENTS.md" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: ".junie/AGENTS.md" },
      { kind: "mcp-server", scope: "project", formatId: "mcp-config", path: ".junie/mcp/mcp.json", syntax: "json", mcp: JUNIE_DIALECT },
    ],
    notApplicable: [],
  },
  // ── Surfaces added in the 2026-12 registry refresh. A store is declared only
  // where a vendor page confirms its path and shape (C13); kinds left out
  // render "unmanaged locally". Plugin cells stay read-only: no installer.
  "grok-cli": {
    // Compiled through the AGENTS.md family (D6): AGENTS.md plus the shared .agents/skills.
    compileInstructionFile: "AGENTS.md",
    compileSkillsDir: ".agents/skills",
    label: "Grok Build CLI",
    verifiedAt: "2026-12-07",
    docs: ["https://docs.grok.com/build/features/mcp-servers"],
    family: "grok",
    priority: true,
    // `agent` and `cursor-agent` are generic names other tools use, so only
    // `grok` proves the CLI; `cursor-agent` is never required (AC-15).
    requiredBinary: "grok",
    ambiguousDetect: ["AGENTS.md"],
    detect: [
      { scope: "user", path: ".grok" },
      { scope: "project", path: ".grok" },
    ],
    stores: [
      // The project file honours only [mcp_servers], [plugins] and [permission].
      { kind: "mcp-server", scope: "user", formatId: "mcp-config", path: ".grok/config.toml", syntax: "toml", mcp: GROK_CLI_DIALECT },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".grok/skills" },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "instructions", scope: "user", formatId: "markdown-instructions", path: ".grok/rules", shape: { directory: true } },
      { kind: "mcp-server", scope: "project", formatId: "mcp-config", path: ".grok/config.toml", syntax: "toml", mcp: GROK_CLI_DIALECT },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".grok/skills" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: "AGENTS.md" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: ".grok/rules", shape: { directory: true } },
      { kind: "hook", scope: "user", formatId: "json-hooks", path: ".grok/hooks", shape: { directory: true } },
      { kind: "hook", scope: "project", formatId: "json-hooks", path: ".grok/hooks", shape: { directory: true } },
      { kind: "subagent", scope: "user", formatId: "subagents-dir", path: ".grok/agents", shape: { directory: true, subagents: "frontmatter-or-file" } },
      { kind: "subagent", scope: "project", formatId: "subagents-dir", path: ".grok/agents", shape: { directory: true, subagents: "frontmatter-or-file" } },
    ],
    notApplicable: [],
  },
  antigravity: {
    // Compiled through the AGENTS.md family (D6): AGENTS.md plus the shared .agents/skills.
    compileInstructionFile: "AGENTS.md",
    compileSkillsDir: ".agents/skills",
    label: "Antigravity",
    verifiedAt: "2026-12-07",
    docs: ["https://antigravity.google/docs/mcp", "https://github.com/google-gemini/gemini-cli/discussions/27274"],
    family: "antigravity",
    priority: true,
    requiredBinary: "agy",
    ambiguousDetect: ["AGENTS.md"],
    detect: [
      { scope: "user", path: ".gemini/config" },
      { scope: "project", path: ".agents/mcp_config.json" },
    ],
    stores: [
      { kind: "mcp-server", scope: "user", formatId: "mcp-config", path: ".gemini/config/mcp_config.json", syntax: "json", mcp: ANTIGRAVITY_DIALECT },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".gemini/config/skills" },
      { kind: "mcp-server", scope: "project", formatId: "mcp-config", path: ".agents/mcp_config.json", syntax: "json", mcp: ANTIGRAVITY_DIALECT },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: "AGENTS.md" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: ".agents/rules", shape: { directory: true } },
    ],
    notApplicable: [],
  },
  zed: {
    // Compiled through the AGENTS.md family (D6): AGENTS.md plus the shared .agents/skills.
    compileInstructionFile: "AGENTS.md",
    compileSkillsDir: ".agents/skills",
    compileGlobalSkillsDir: ".agents/skills",
    label: "Zed",
    verifiedAt: "2026-12-07",
    docs: ["https://zed.dev/docs/ai/mcp", "https://zed.dev/docs/configuring-zed"],
    family: "zed",
    priority: true,
    appBundles: ["Zed.app"],
    detect: [
      { scope: "user", path: ".config/zed" },
      { scope: "project", path: ".zed" },
    ],
    stores: [
      // The settings file holds every Zed setting; a write replaces only the
      // one entry under context_servers and keeps comments and the rest.
      {
        kind: "mcp-server",
        scope: "user",
        formatId: "mcp-config",
        path: ".config/zed/settings.json",
        // No vendor page states the Windows path, so the store is not modelled there.
        platforms: ["darwin", "linux"],
        syntax: "jsonc",
        mcp: ZED_DIALECT,
      },
      // Every worktree starts in Restricted Mode, which skips this file until the user trusts it.
      { kind: "mcp-server", scope: "project", formatId: "mcp-config", path: ".zed/settings.json", syntax: "jsonc", mcp: ZED_DIALECT, trustGated: true },
    ],
    notApplicable: [],
  },
  cline: {
    // Compiled through the AGENTS.md family (D6): AGENTS.md plus the shared .agents/skills.
    compileInstructionFile: "AGENTS.md",
    compileSkillsDir: ".agents/skills",
    // Cline's skills page lists only its own folder for personal skills.
    compileGlobalSkillsDir: ".cline/skills",
    label: "Cline",
    verifiedAt: "2026-12-07",
    docs: [
      "https://docs.cline.bot/cline-cli/mcp-servers",
      "https://docs.cline.bot/cline-cli/overview",
      "https://docs.cline.bot/customization/skills",
    ],
    family: "cline",
    priority: true,
    requiredBinary: "cline",
    detect: [{ scope: "user", path: ".cline" }],
    stores: [
      // The CLI's own settings file (C12). The IDE extensions keep theirs in
      // editor global storage, which no vendor page documents.
      {
        kind: "mcp-server",
        scope: "user",
        formatId: "mcp-config",
        path: ".cline/data/settings/cline_mcp_settings.json",
        syntax: "json",
        mcp: CLINE_DIALECT,
      },
    ],
    notApplicable: [],
  },
  goose: {
    // Compiled through the AGENTS.md family (D6): AGENTS.md plus the shared .agents/skills.
    compileInstructionFile: "AGENTS.md",
    compileSkillsDir: ".agents/skills",
    compileGlobalSkillsDir: ".agents/skills",
    label: "Goose",
    verifiedAt: "2026-12-07",
    docs: ["https://goose-docs.ai/docs/guides/config-files", "https://goose-docs.ai/docs/getting-started/using-extensions"],
    family: "goose",
    priority: true,
    detect: [
      {
        scope: "user",
        path: ".config/goose",
        pathByPlatform: { darwin: ".config/goose", linux: ".config/goose", win32: "AppData/Roaming/Block/goose/config" },
      },
    ],
    stores: [
      {
        kind: "mcp-server",
        scope: "user",
        formatId: "mcp-config",
        path: ".config/goose/config.yaml",
        pathByPlatform: {
          darwin: ".config/goose/config.yaml",
          linux: ".config/goose/config.yaml",
          win32: "AppData/Roaming/Block/goose/config/config.yaml",
        },
        syntax: "yaml",
        mcp: GOOSE_DIALECT,
      },
    ],
    notApplicable: [],
  },
  kilo: {
    // Compiled through the AGENTS.md family (D6): AGENTS.md plus the shared .agents/skills.
    compileInstructionFile: "AGENTS.md",
    compileSkillsDir: ".agents/skills",
    compileGlobalSkillsDir: ".agents/skills",
    label: "Kilo Code",
    verifiedAt: "2026-12-07",
    docs: ["https://kilo.ai/docs/automate/mcp/using-in-kilo-code", "https://kilo.ai/docs/cli"],
    family: "kilo",
    priority: true,
    requiredBinary: "kilo",
    detect: [
      { scope: "user", path: ".config/kilo" },
      { scope: "project", path: ".kilo" },
      { scope: "project", path: "kilo.jsonc" },
    ],
    stores: [
      // The standalone CLI's config (C12): OpenCode's entry shape under `mcp`.
      { kind: "mcp-server", scope: "user", formatId: "mcp-config", path: ".config/kilo/kilo.jsonc", syntax: "jsonc", mcp: OPENCODE_V1_DIALECT },
      // Kilo reads either project file. Writes go to the one that exists, refuse
      // when both do, and default to `kilo.jsonc` (same rule as OpenCode).
      { kind: "mcp-server", scope: "project", formatId: "mcp-config", path: "kilo.jsonc", syntax: "jsonc", mcp: OPENCODE_V1_DIALECT, siblingPaths: [".kilo/kilo.jsonc"] },
      { kind: "mcp-server", scope: "project", formatId: "mcp-config", path: ".kilo/kilo.jsonc", syntax: "jsonc", mcp: OPENCODE_V1_DIALECT, siblingPaths: ["kilo.jsonc"] },
    ],
    notApplicable: [],
  },
  kiro: {
    // Compiled through the AGENTS.md family (D6): AGENTS.md plus the shared .agents/skills.
    compileInstructionFile: "AGENTS.md",
    compileSkillsDir: ".agents/skills",
    label: "Kiro",
    verifiedAt: "2026-12-07",
    docs: ["https://kiro.dev/docs/mcp/configuration/", "https://kiro.dev/docs/skills/", "https://kiro.dev/docs/cli/"],
    family: "kiro",
    priority: true,
    requiredBinary: "kiro-cli",
    // The IDE and kiro-cli share ~/.kiro/settings/mcp.json (C12).
    mergedClients: ["kiro-ide", "kiro-cli"],
    detect: [
      { scope: "user", path: ".kiro" },
      { scope: "project", path: ".kiro" },
    ],
    stores: [
      { kind: "mcp-server", scope: "user", formatId: "mcp-config", path: ".kiro/settings/mcp.json", syntax: "json", mcp: KIRO_DIALECT },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".kiro/skills" },
      { kind: "mcp-server", scope: "project", formatId: "mcp-config", path: ".kiro/settings/mcp.json", syntax: "json", mcp: KIRO_DIALECT },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".kiro/skills" },
    ],
    notApplicable: [],
  },
  qwen: {
    // Compiled through the AGENTS.md family (D6): AGENTS.md plus the shared .agents/skills.
    compileInstructionFile: "AGENTS.md",
    compileSkillsDir: ".agents/skills",
    compileGlobalSkillsDir: ".agents/skills",
    label: "Qwen Code",
    verifiedAt: "2026-12-07",
    docs: [
      "https://qwenlm.github.io/qwen-code-docs/en/users/features/mcp/",
      "https://qwenlm.github.io/qwen-code-docs/en/users/overview/",
    ],
    family: "qwen",
    priority: false,
    requiredBinary: "qwen",
    ambiguousDetect: ["AGENTS.md"],
    detect: [
      { scope: "user", path: ".qwen" },
      { scope: "project", path: ".qwen" },
    ],
    stores: [
      { kind: "mcp-server", scope: "user", formatId: "mcp-config", path: ".qwen/settings.json", syntax: "jsonc", mcp: QWEN_DIALECT },
      { kind: "mcp-server", scope: "project", formatId: "mcp-config", path: ".qwen/settings.json", syntax: "jsonc", mcp: QWEN_DIALECT },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".qwen/skills" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: "AGENTS.md" },
    ],
    notApplicable: [],
  },
  amp: {
    // Compiled through the AGENTS.md family (D6): AGENTS.md plus the shared .agents/skills.
    compileInstructionFile: "AGENTS.md",
    compileSkillsDir: ".agents/skills",
    label: "Amp",
    verifiedAt: "2026-12-07",
    docs: [
      "https://ampcode.com/docs/customize/mcp",
      "https://ampcode.com/docs/customize/agents-md",
      "https://ampcode.com/docs/customize/skills",
    ],
    family: "amp",
    priority: false,
    requiredBinary: "amp",
    ambiguousDetect: ["AGENTS.md"],
    detect: [
      { scope: "user", path: ".config/amp" },
      { scope: "project", path: ".amp" },
    ],
    stores: [
      // `amp.mcpServers` is one literal key, not a nested path.
      { kind: "mcp-server", scope: "user", formatId: "mcp-config", path: ".config/amp/settings.json", syntax: "jsonc", mcp: AMP_DIALECT },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".config/amp/skills" },
      { kind: "skill", scope: "user", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "instructions", scope: "user", formatId: "markdown-instructions", path: ".config/amp/AGENTS.md" },
      // Workspace servers run only after `amp mcp approve <name>`.
      { kind: "mcp-server", scope: "project", formatId: "mcp-config", path: ".amp/settings.json", syntax: "jsonc", mcp: AMP_DIALECT, trustGated: true },
      { kind: "skill", scope: "project", formatId: "skills-dir", path: ".agents/skills" },
      { kind: "instructions", scope: "project", formatId: "markdown-instructions", path: "AGENTS.md" },
    ],
    notApplicable: [],
  },
};

/** All supported surfaces, in SURFACE_IDS order. */
export const SURFACES: SurfaceDescriptor[] = SURFACE_IDS.map((id) => ({
  id,
  ...SURFACE_TABLE[id],
}));

/** Ids of the surfaces the engine actively targets (legacy surfaces excluded). */
export const PRIORITY_SURFACES: SurfaceId[] = SURFACES.filter((s) => s.priority).map(
  (s) => s.id,
);

export function getSurface(id: SurfaceId): SurfaceDescriptor {
  const surface = SURFACES.find((s) => s.id === id);
  if (!surface) {
    const valid = SURFACES.map((s) => s.id).join(", ");
    throw new Error(`Unknown surface: ${id}. Valid surface ids: ${valid}`);
  }
  return surface;
}
