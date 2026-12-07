# Harness registry refresh: research notes (verified 2026-12-07)

Facts gathered from vendor docs on 2026-12-07 by four research passes. "UNVERIFIED" means
no vendor source confirmed it. Re-check anything marked before shipping it.

## Renames, acquisitions, shutdowns since Aug 2026

| Old | Now | Date | Source |
|---|---|---|---|
| Cursor (Anysphere) | Grok Build (SpaceX Super Intelligence); desktop = "Agents Window", CLI = `grok` TUI | 2026-11-30 (acquisition closed 2026-08-14) | 9to5mac.com/2026/11/30/spacex-gives-cursor-a-new-name-and-faster-interface, docs.grok.com/build, grok.com/product/build/changelog |
| Windsurf (Cognition) | Devin Desktop; Cascade replaced by Devin Local | 2026-06-02 | docs.devin.ai/desktop/devin-desktop-faq, docs.devin.ai/desktop/changelog |
| Gemini CLI | Antigravity CLI (`agy`, binary name UNVERIFIED by vendor); Gemini CLI kept for enterprise/API-key users | announced 2026-05-19, consumer cutoff 2026-06-18 | github.com/google-gemini/gemini-cli/discussions/27274 |
| VS Code `.vscode/mcp.json` ("Local harness") | portable `.mcp.json` + `~/.copilot/mcp-config.json` | deprecated; removal Feb 2027 | code.visualstudio.com/docs/agents/reference/mcp-configuration |
| OpenCode 1.x | OpenCode 2.x (repo anomalyco/opencode); MCP under `mcp.servers` | 2026 | opencode.ai/docs/mcp-servers |
| pi (badlogic/pi-mono) | earendil-works/pi, pi.dev; now has built-in MCP | 2026 | repo docs packages/coding-agent/docs |
| Roo Code | shut down, repo archived (users to Kilo, Zoo Code) | 2026-05-15 | Roo docs sunset.md |
| Codex docs | developers.openai.com/codex -> learn.chatgpt.com/docs | 2026 | 308 redirect |

## Existing surfaces: corrections

### Grok Build desktop (was `cursor`)
- App: `/Applications/Grok Build.app` (new) or `/Applications/Cursor.app` (upgraded), same bundle id. CLI shims `cursor`, `grok-build`.
- Config dir unchanged: `.cursor/`, `~/.cursor/` (staff, 2026-12-01: "nothing changes for now").
- MCP `.cursor/mcp.json` / `~/.cursor/mcp.json`, `mcpServers`, remote `url` + `headers`.
- Rules `.cursor/rules/*.mdc`, `~/.cursor/rules`, AGENTS.md. Skills `.agents/skills`, `.cursor/skills` (+ user), also reads `.claude/skills`, `.codex/skills`.
- Hooks `.cursor/hooks.json` (version 1, camelCase events). Permissions `.cursor/permissions.json` / `~/.cursor/permissions.json`. Agents `~/.cursor/agents/`, commands `~/.cursor/commands/`.
- Plugins: `.cursor-plugin/plugin.json` and Agent Plugins `plugin.json`; local `~/.cursor/plugins/local/`.

### Grok Build CLI (new surface; replaces `cursor-agent`)
- Binary `grok` (also links `agent`, `cursor-agent` when free). Legacy `cursor-agent` channel still exists.
- Config `~/.grok/config.toml` ($GROK_HOME), project `.grok/config.toml` (only `[mcp_servers]`, `[plugins]`, `[permission]`).
- MCP TOML `[mcp_servers.<name>]`: command/args/env, remote url/headers; `${VAR}`, `${VAR:-default}`; also merges `~/.claude.json`, `.cursor/mcp.json`, `.mcp.json`.
- Rules AGENTS.md, CLAUDE.md, `.grok/rules/*.md`, `~/.grok/rules/`; does NOT read `.mdc`.
- Skills `.grok/skills`, `~/.grok/skills`, `~/.agents/skills`. Agents `.grok/agents`. Hooks `~/.grok/hooks/*.json` (PascalCase). Plugins `~/.grok/plugins/`, `grok plugin install`, `grok plugin marketplace add`.
- Permissions `[permission]` allow/deny/ask in config.toml.

### Devin Desktop + Devin CLI (was `windsurf`)
- App `/Applications/Devin.app`; shell `devin-desktop` (legacy `windsurf`, `surf`); CLI `devin`.
- MCP user `~/.config/devin/mcp_config.json`, project `.devin/mcp_config.json`, `.devin/mcp_config.local.json`. Legacy `~/.codeium/windsurf/mcp_config.json` still read. Vendor docs disagree on which user file the editor uses.
- Shape `mcpServers`; remote `url` (or legacy `serverUrl`), `transport` http|sse (no `type`), `headers`, `oauthClientId/Secret/Resource/Scopes`; `${env:VAR}`, `${file:/path}`.
- Rules `.devin/rules/*.md`, AGENTS.md, CLAUDE.md, `~/.config/devin/AGENTS.md`. Skills `.devin/skills`, `.agents/skills`, `.windsurf/skills`, `~/.config/devin/skills`, `~/.agents/skills`.
- Hooks `.devin/hooks.v1.json` (Claude-compatible). Agents `.devin/agents/*.md`. Plugins `.devin-plugin/plugin.json`, `devin plugins install`.
- Permissions allow/deny/ask in `~/.config/devin/config.json`, `.devin/config.json`.

### Copilot (VS Code)
- `.vscode/mcp.json` (`servers`, `${env:NAME}`, `inputs`) is DEPRECATED, removal Feb 2027.
- Portable: workspace `.mcp.json` + `~/.copilot/mcp-config.json`, `mcpServers`, `type` stdio|http|sse, `${NAME}`/`${NAME:-default}`, flat `oauthClientId`. Workspace file needs experimental `chat.mcp.workspaceRootConfig.enabled`.
- Instructions `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md`, AGENTS.md. Skills `.github/skills`, `~/.copilot/skills`. Agents `.github/agents/*.agent.md`. Hooks `.github/hooks/*.json`.

### Copilot CLI
- Settings `~/.copilot/settings.json` (config.json is internal state). Project MCP `.mcp.json`, `.github/mcp.json` (trust-gated); local entry `type: "local"`.
- Skills `.github/skills`, `.claude/skills`, `.agents/skills`, `~/.copilot/skills`, `~/.agents/skills`.
- Plugins installed at `~/.copilot/installed-plugins/{marketplace}/{plugin}/` (enumerable now). `copilot plugin marketplace add|list|...`.

### Claude Code
- Paths hold. Remote `type` http (alias `streamable-http`), sse (deprecated), ws; `headersHelper`; `${VAR:-default}`; a `url` with no `type` is rejected. `claude plugin enable|disable|update|validate|list` exist.

### Claude Desktop
- Adds Linux path `~/.config/Claude/claude_desktop_config.json`. Extensions are `.mcpb`.

### Codex
- MCP remote: `url`, `auth` (oauth|chatgpt), `bearer_token_env_var`, `http_headers`, `env_http_headers`; no env interpolation. `codex mcp login --oauth-client-registration auto|cimd|dcr`.
- Skills `.agents/skills`, `~/.agents/skills` (`~/.codex/skills` deprecation UNVERIFIED). Agents `.codex/agents/*.toml`. Hooks `~/.codex/hooks.json`, `.codex/hooks.json`.

### Gemini CLI (legacy) / Antigravity (new)
- Gemini: `~/.gemini/settings.json` + `.gemini/settings.json`, `mcpServers`, `url` (SSE) / `httpUrl`; GEMINI.md; skills `.gemini/skills`, `.agents/skills`.
- Antigravity: MCP `~/.gemini/config/mcp_config.json`, `.agents/mcp_config.json`; `serverUrl` (or `url`), streamable HTTP only, no `type`. Rules `.agents/rules/*.md`, AGENTS.md/GEMINI.md. Skills `.agents/skills`, `~/.gemini/config/skills`. Hooks `~/.gemini/config/hooks.json`, `.agents/hooks.json`. Plugins `~/.gemini/config/plugins/<name>/`, `agy plugin install`.

### OpenCode 2.x
- `mcp.servers.<name>` (V1 put names directly under `mcp`); local `command` array, `environment`; remote `url`, `headers`, `oauth` (snake_case) or `false`; `disabled: true`; `{env:NAME}`.
- Permissions: top-level `permissions` rule array (V1 `permission` map retired). Skills `.opencode/skills`, `.claude/skills`, `.agents/skills` (+ global equivalents).

### Junie
- MCP project `.junie/mcp/mcp.json`, user `~/.junie/mcp/mcp.json`, shared `~/.jetbrains/mcp/mcp.json`. Instructions `.junie/AGENTS.md`, AGENTS.md, legacy `.junie/guidelines.md`. Skills `.junie/skills`, `~/.junie/skills`, `.agents/skills`.

### pi
- MCP now built in: `~/.pi/agent/mcp.json`, `.pi/mcp.json` (trust-gated), `mcpServers`, streamable HTTP only, `${NAME}`. Instructions AGENTS.md, CLAUDE.md, APPEND_SYSTEM.md. Skills also `.agents/skills`, `~/.agents/skills`.

### Vendor doc URLs for surfaces above (from the verification passes)
- Claude Code: https://code.claude.com/docs/en/mcp, https://code.claude.com/docs/en/settings, https://code.claude.com/docs/en/plugins/cli-reference
- Claude Desktop: https://modelcontextprotocol.io/docs/develop/connect-local-servers
- Copilot CLI: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference, https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers, https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference
- Copilot VS Code: https://code.visualstudio.com/docs/agents/reference/mcp-configuration
- Codex: https://learn.chatgpt.com/docs/extend/mcp, https://learn.chatgpt.com/docs/config-file/config-reference
- Gemini CLI: https://www.geminicli.com/docs/reference/configuration
- OpenCode: https://opencode.ai/docs/mcp-servers, https://opencode.ai/docs/config
- Junie: https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html, https://junie.jetbrains.com/docs/agent-skills.html
- pi: https://github.com/earendil-works/pi (packages/coding-agent/docs)
- Grok Build: https://docs.grok.com/build
- Devin: https://docs.devin.ai/cli/extensibility/mcp/configuration, https://docs.devin.ai/desktop/devin-desktop-faq

## Candidate new harnesses (ranked)

| # | Harness | MCP user / project | Root key, format | Notes |
|---|---|---|---|---|
| 1 | Google Antigravity (`agy`) | `~/.gemini/config/mcp_config.json` / `.agents/mcp_config.json` | `mcpServers`, `serverUrl` | Gemini CLI successor |
| 2 | Zed | Zed settings.json (path not in docs) | `context_servers` | 96.5k stars; `.agents/skills`, `~/.config/zed/AGENTS.md` |
| 3 | Cline | `~/.cline/data/settings/cline_mcp_settings.json` | `mcpServers`, `type` streamableHttp/sse | 72.1k stars; `.cline/rules`, `.cline/skills` |
| 4 | Goose | `~/.config/goose/config.yaml` | YAML `extensions:`, `uri`, `cmd`, `envs` | 57.4k stars; Open Plugins |
| 5 | Kilo Code | `~/.config/kilo/kilo.jsonc` / `kilo.jsonc`, `.kilo/kilo.jsonc` | `mcp`, OpenCode-like | 28.2k stars |
| 6 | Kiro CLI (`kiro-cli`) | `~/.kiro/settings/mcp.json` / `.kiro/settings/mcp.json` | `mcpServers`, no `type` | replaces Amazon Q Developer |
| 7 | Qwen Code | `~/.qwen/settings.json` / `.qwen/settings.json` | `mcpServers`, `url`/`httpUrl` | 31.2k stars |
| 8 | Amp (`amp`) | `~/.config/amp/settings.json` / `.amp/settings.json` | `amp.mcpServers` | CLI only |

Not researched: Warp, Crush, Continue, Auggie, Factory Droid, Trae, JetBrains AI Assistant.

## Cross-cutting

- `.agents/skills` + `~/.agents/skills` and AGENTS.md are read by nearly every harness. Agent Skills moved to the Agentic AI Foundation 2026-10-22.
- Agent Plugins 1.0 (agent-plugins.org): root `plugin.json` with `$schema`, `skills/`, root `mcp.json`, vendor parts under `extensions`. Read by VS Code, Copilot CLI, Grok Build; documented for Codex.
- MCP: streamable HTTP is the default remote transport, SSE deprecated almost everywhere; OAuth (CIMD/DCR) and `headers` are standard in remote entries.
- MCP entry shapes diverge: root key (`mcpServers`, `servers`, `mcp.servers`, `mcp`, `context_servers`, `extensions`, `amp.mcpServers`, TOML `mcp_servers`), URL field (`url`, `serverUrl`, `httpUrl`, `uri`), transport field (`type`, `transport`, none), env syntax (`${VAR}`, `${env:VAR}`, `{env:VAR}`, none).
