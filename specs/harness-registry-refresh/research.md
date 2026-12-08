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
- Permissions: top-level `permissions` rule array (V1 `permission` map retired). Each rule is `{ "action": "shell", "resource": "git push *", "effect": "allow"|"deny"|"ask" }`; the last matching rule wins; no match means `ask` (https://opencode.ai/docs/permissions, checked 2026-12-07). Compile writes harness `permissions.tools` as `shell` rules appended last into a V2 file, and keeps the `permission.bash` map only for a file that holds V1 servers. Skills `.opencode/skills`, `.claude/skills`, `.agents/skills` (+ global equivalents).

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

## Dropped at build (Task 8, re-verified 2026-12-07)

Re-checked each UNVERIFIED row against vendor pages. No surface was dropped: all nine have a vendor-confirmed MCP store. Kinds below stay out of `stores` and render "unmanaged locally".

### Verified at build
- Antigravity: https://antigravity.google/docs/mcp. `~/.gemini/config/mcp_config.json` (CLI and IDE), `<workspace>/.agents/mcp_config.json`; root `mcpServers`; remote `serverUrl` (`url` also works), streamable HTTP only, `httpUrl`/`sseUrl` unsupported; `disabled` boolean; binary `agy` (`agy mcp add`, `agy mcp list`). The page documents no `${VAR}` interpolation, so the dialect is `envRef: "none"`.
- Zed: https://zed.dev/docs/ai/mcp. `context_servers`; local `command`/`args`/`env`, remote `url`/`headers` (no OAuth fields needed), no per-server disabled field, no interpolation. Settings path `~/.config/zed/settings.json` (macOS and Linux), `%APPDATA%\Zed\settings.json` (Windows), project `.zed/settings.json`: https://zed.dev/docs/configuring-zed (the fetched page text confirmed `.zed/settings.json` and JSONC mapping of `**/.zed/*.json` and `**/{zed,Zed}/settings.json`; the user path came from the docs as quoted by a search summary, not from the fetched page text).
- Cline: https://docs.cline.bot/cline-cli/mcp-servers. `~/.cline/data/settings/cline_mcp_settings.json` (override `CLINE_MCP_SETTINGS_PATH`); `type` `streamableHttp` or `sse` (default `sse` when omitted); `disabled`, `autoApprove`. Binary `cline` (npm `cline`): https://docs.cline.bot/cline-cli/overview.
- Goose: https://goose-docs.ai/docs/guides/config-files. `extensions` map in `~/.config/goose/config.yaml` (Windows `%APPDATA%\Block\goose\config\config.yaml`); `type` stdio|streamable_http, `name`, `enabled`, `timeout`, `cmd`/`args`/`envs`/`env_keys`, `uri`, and `headers` (the earlier UNVERIFIED headers row is now confirmed). SSE unsupported. No interpolation documented.
- Kilo: https://kilo.ai/docs/automate/mcp/using-in-kilo-code. `~/.config/kilo/kilo.jsonc`, `kilo.jsonc` or `.kilo/kilo.jsonc`; top-level `mcp`; `type` local|remote, `command` array, `environment`, `enabled`, `{env:NAME}`. Binary `kilo` (npm `@kilocode/cli`): https://kilo.ai/docs/cli.
- Kiro: https://kiro.dev/docs/mcp/configuration/. `~/.kiro/settings/mcp.json` and `.kiro/settings/mcp.json`, shared by the IDE and kiro-cli; `mcpServers`, no `type`, `${VAR}`, `disabled`. Skills `.kiro/skills`, `~/.kiro/skills` (+ `.agents/skills` from CLI 3.7.1): https://kiro.dev/docs/skills/. Binary `kiro-cli`: https://kiro.dev/docs/cli/.
- Zed trust: https://zed.dev/docs/worktree-trust. Every worktree starts in Restricted Mode, which stops `.zed/settings.json` from being parsed and its MCP servers from starting until the user trusts the worktree; global servers are not restricted (shipped 2025-12-17, https://zed.dev/blog/secure-by-default). The project store is trust-gated.
- Qwen Code: https://qwenlm.github.io/qwen-code-docs/en/users/features/mcp/. `~/.qwen/settings.json`, `.qwen/settings.json`; `url` = SSE, `httpUrl` = streamable HTTP, `headers`, `${VAR}`/`$VAR` in `env`; no disabled field. Overview https://qwenlm.github.io/qwen-code-docs/en/users/overview/: binary `qwen`, context file `QWEN.md` or `AGENTS.md`, skills `.qwen/skills`.
- Amp: https://ampcode.com/docs/customize/mcp. `amp.mcpServers` in `~/.config/amp/settings.json` or `.amp/settings.json`; workspace servers need `amp mcp approve <name>` (modelled as trust-gated); `${VAR}` in `url`, `headers`, `env`. AGENTS.md: project plus `~/.config/amp/AGENTS.md`, `~/.config/AGENTS.md` (https://ampcode.com/docs/customize/agents-md). Skills `.agents/skills`, `~/.agents/skills`, `~/.config/amp/skills`, `~/.config/agents/skills`, `.claude/skills` (https://ampcode.com/docs/customize/skills).

### Left out (unverified; render "unmanaged locally")
- Zed: skills (`.agents/skills`) and instructions (`~/.config/zed/AGENTS.md`); the rules page returned 404. Binary `zed` not confirmed, so no `requiredBinary`.
- Cline: skills and rules paths (`.cline/skills`, `.cline/rules`); the CLI overview page names neither. The IDE extension's globalStorage MCP file is undocumented (C12).
- Kilo: skills and instructions paths; the CLI page names no directory.
- Kiro: steering path (the CLI page links to /docs/steering/, not fetched).
- Qwen: user-scope skills (`~/.qwen/skills`); the overview names only `.qwen/skills`, modelled at project scope.
- Goose: binary name (only third-party pages), project-scope config, instructions, skills.
- Amp: project-scope skills beyond `.agents/skills`; `.claude/skills` is read but already belongs to Claude Code.
- All nine: permissions and plugin stores, and every env-reference spelling the vendor does not document (Antigravity, Zed, Cline, Goose use `envRef: "none"`, and a write that carries `${NAME}` is refused).

### Corrections
- Goose entries need `name` (and `enabled`) beside `type`; the dialect now has `nameField` to write the entry key into `name`.
- Kilo project writes now go to the file that exists (`kilo.jsonc` or `.kilo/kilo.jsonc`), refuse when both exist, and default to `kilo.jsonc` (same rule as OpenCode, shared helper).
- Goose `builtin` and `platform` extensions (https://goose-docs.ai/docs/guides/config-files: "Supported extension types are `builtin`, `platform`, `stdio`, and `streamable_http`") are not MCP servers; reads pass over them silently and writes refuse to replace one.
- Zed Windows path dropped: no vendor page states it (https://zed.dev/docs/configuring-zed, /docs/ai/mcp and /docs/windows name none). The user store applies to darwin and linux only (`platforms`); on Windows it is neither read nor written and the write allowlist omits it. The darwin/linux path `~/.config/zed/settings.json` rests on https://zed.dev/docs/configuring-zed, where it appears as a comment in an example, with no OS named.
- Grok Build CLI MCP fields are documented at https://docs.grok.com/build/features/mcp-servers (command, args, env, url, headers, `${VAR}`; `~/.grok/config.toml` and `.grok/config.toml`); that page, not /build, is the citation, and it has a verbatim example.
