# Spec: harness registry refresh (December 2026)

**Status:** Approved 2026-12-07
**Workflow:** Design-first. The harnesses' own config formats fix the requirements.
**Research:** [research.md](research.md) (vendor-verified 2026-12-07)
**Design:** [design.md](design.md)

## Why

harness-kit's value is accurate knowledge of where each AI coding tool keeps its config.
Since the last check (Aug 2026), two supported products were renamed (Cursor is now Grok
Build, Windsurf is now Devin), Gemini CLI was replaced by Antigravity for most users, VS
Code deprecated the MCP file we write, OpenCode 2 changed its MCP shape, pi gained MCP,
and Roo Code shut down. Wrong paths mean the Machine grid shows false gaps and writes land
where no tool reads them. Accuracy comes first; new harnesses follow in the same PR.

## Goals

1. Every existing surface matches its vendor docs as of 2026-12-07.
2. Renamed products carry their new names without breaking any user's stored config.
3. The eight most-used harnesses we lack are supported: Antigravity, Zed, Cline, Goose,
   Kilo Code, Kiro, Qwen Code, Amp. Plus the Grok Build CLI as its own surface.
4. MCP entry shapes are described as data where possible, so the next harness with a
   new shape is a registry entry, not a new codec.
5. Each surface records when it was last verified and where, so staleness is visible.

## Non-goals

- New editors or UI pages per harness. New surfaces appear in the existing Machine grid,
  row drawer, Profile compile and Marketplace "Install to" flows only.
- Syncing hooks, subagents or custom commands. They have no shared format yet.
- Emitting Agent Plugins 1.0 manifests from harness-kit plugins (follow-up).
- MCP OAuth login flows. We read and write OAuth config fields; we never run a login.
- Warp, Crush, Continue, Auggie, Factory Droid, Trae, JetBrains AI Assistant.

## Anti-goals (failure even if it works)

- Any existing user's harness.yaml, state DB row, cached definitions bundle or saved
  preference that names `cursor` or `windsurf` stops working.
- A write that strips comments from a JSONC file a user maintains by hand.
- A registry fact shipped without a vendor source, or marked verified when it isn't.

## Acceptance criteria

### Renames and aliases

- **AC-1** WHEN a harness.yaml target, CLI `--target`, definitions bundle, state DB record
  or stored desktop preference names `cursor` THE SYSTEM SHALL treat it as `grok-build`.
- **AC-2** WHEN any of those inputs names `windsurf` THE SYSTEM SHALL treat it as `devin`.
- **AC-3** WHEN the app or CLI displays the `grok-build` surface THE SYSTEM SHALL label it
  "Grok Build" and WHEN it displays `devin` THE SYSTEM SHALL label it "Devin".
- **AC-4** WHEN harness-kit writes a harness.yaml or state record THE SYSTEM SHALL write the
  new id, never the alias.
- **AC-5** WHEN detection runs on a machine with `/Applications/Cursor.app`, `Grok Build.app`,
  `~/.cursor` or `.cursor/` THE SYSTEM SHALL detect `grok-build`; WHEN it finds `Devin.app`,
  `Windsurf.app`, `~/.config/devin`, `~/.codeium/windsurf`, `.devin/` or `.windsurf/` THE
  SYSTEM SHALL detect `devin`.

### Corrected existing surfaces

- **AC-6** WHEN observing `copilot-vscode` THE SYSTEM SHALL read both the portable files
  (workspace `.mcp.json`, `~/.copilot/mcp-config.json`; `mcpServers`, `${NAME}`) and the
  deprecated files (`.vscode/mcp.json`, user-profile `mcp.json`; `servers`, `${env:NAME}`).
  WHEN writing project MCP THE SYSTEM SHALL write `.mcp.json` if VS Code's user settings set
  `chat.mcp.workspaceRootConfig.enabled` to true, and `.vscode/mcp.json` otherwise.
- **AC-7** WHEN observing `copilot-cli` THE SYSTEM SHALL read project MCP from `.mcp.json`
  and `.github/mcp.json`, read installed plugins from `~/.copilot/installed-plugins/`, and
  read skills from `.agents/skills` and `~/.agents/skills` as well.
- **AC-8** WHEN observing or writing `opencode` THE SYSTEM SHALL read both the V1 (`mcp.<name>`)
  and V2 (`mcp.servers.<name>`) shapes, and SHALL write V2 unless the file already holds V1
  entries, in which case it SHALL write V1.
- **AC-9** WHEN observing `pi` THE SYSTEM SHALL read MCP from `~/.pi/agent/mcp.json` and
  `.pi/mcp.json`, and SHALL no longer list `mcp-server` as not applicable for pi.
- **AC-10** WHEN observing `gemini` THE SYSTEM SHALL read user `~/.gemini/settings.json` as well
  as project `.gemini/settings.json`, and SHALL label the surface "Gemini CLI (legacy)".
- **AC-11** WHEN observing `claude-desktop` on Linux THE SYSTEM SHALL read
  `~/.config/Claude/claude_desktop_config.json`.
- **AC-12** WHEN writing a remote MCP server for `claude-code` THE SYSTEM SHALL always emit a
  `type` field.
- **AC-13** WHEN observing `devin` THE SYSTEM SHALL read MCP from `~/.config/devin/mcp_config.json`,
  `.devin/mcp_config.json` and the legacy `~/.codeium/windsurf/mcp_config.json`, and SHALL
  write only the `~/.config/devin` and `.devin` files.
- **AC-14** WHEN a surface's docs list `.agents/skills` THE SYSTEM SHALL include it as a skills
  store for that surface (Codex, Grok Build, Copilot CLI, Gemini, Devin, pi, Junie, OpenCode).
- **AC-15** WHEN probing for the Grok Build CLI binary THE SYSTEM SHALL accept `grok`, and SHALL
  NOT require `cursor-agent`.

### New surfaces

- **AC-16** WHEN any of `grok-cli`, `antigravity`, `zed`, `cline`, `goose`, `kilo`, `kiro`,
  `qwen`, `amp` is installed THE SYSTEM SHALL detect it, show it as a Machine grid column,
  and read and write its MCP servers, plus skills and instructions wherever a vendor
  documents their paths; undocumented kinds SHALL render "unmanaged locally".
- **AC-17** WHEN writing to a JSONC file (Zed settings, `kilo.jsonc`, `opencode.jsonc`, Copilot
  settings) THE SYSTEM SHALL preserve existing comments, key order and formatting outside
  the edited server entry.
- **AC-18** WHEN writing to a YAML file (Goose `config.yaml`) or a TOML file (`grok-cli`
  `config.toml`) THE SYSTEM SHALL preserve content outside the edited entry.
- **AC-19** WHEN a surface's store is documented as trust-gated (Codex, Copilot CLI, pi, Zed,
  Amp project files) THE SYSTEM SHALL note that in the row drawer after a write.

### MCP shape as data

- **AC-20** WHEN a store's MCP entries differ only by root key path, URL field, transport field
  and values, command form, env field name, env interpolation syntax or disabled flag THE
  SYSTEM SHALL describe the store with an MCP dialect descriptor and no new code.
- **AC-21** WHEN a server round-trips through any dialect (read, normalize, write) THE SYSTEM
  SHALL produce an entry the tool accepts, verified by a fixture test per surface built from
  the vendor doc example.
- **AC-22** WHEN a remote server has no transport the target supports (SSE into Antigravity or
  pi) THE SYSTEM SHALL refuse the write with a reason naming the transport.

### Verification metadata

- **AC-23** WHEN a surface is defined THE SYSTEM SHALL record `verifiedAt` (date) and `docs`
  (vendor URLs), and a unit test SHALL fail if either is missing.
- **AC-24** WHEN `harness doctor` runs THE SYSTEM SHALL report any surface whose `verifiedAt` is
  more than 120 days old.

### Docs

- **AC-25** WHEN the PR merges THE SYSTEM's website docs (cross-harness pages, installation,
  quick start, FAQ) SHALL name Grok Build and Devin, list the new surfaces, and drop Roo Code.
- **AC-26** WHEN the PR merges, harness-protocol's `protocol/instructions.md` and its website
  mirror SHALL say Grok Build where they say Cursor (separate editorial PR in that repo).

## Boundaries

- ✅ Always: cite a vendor URL for every path in the registry; keep old ids working; run core,
  CLI and desktop test suites plus `tsc` before claiming done.
- ⚠️ Ask first: adding a runtime dependency to `packages/core` (`jsonc-parser` planned, see
  design); any change under `apps/desktop/src-tauri` (state DB id migration); widening the
  plugin installer allowlist (`grok plugin install`, `agy plugin install`, `devin plugins install`).
- 🚫 Never: commit secrets or whole token-shaped fixtures; write `~/.codeium/windsurf`; run
  any vendor login or OAuth flow.

## Unchanged behavior

- WHEN a user's config already works for Claude Code, Claude Desktop, Codex or Junie THE
  SYSTEM SHALL CONTINUE TO read and write it exactly as today, apart from AC-12 and AC-14.
- WHEN a definitions bundle from before this change is loaded THE SYSTEM SHALL CONTINUE TO
  accept it (aliases applied).
- WHEN a surface is not installed THE SYSTEM SHALL CONTINUE TO hide its column (decision of
  2026-09-27).
