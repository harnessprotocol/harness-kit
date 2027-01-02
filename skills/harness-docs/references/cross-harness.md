# Cross-Harness Usage

<!-- Source: website/content/docs/cross-harness/setup-guide.mdx and ide-support.md, plugins/harness-share/skills/harness-compile/SKILL.md -->

harness-kit plugins are plain markdown. Any tool that reads prompt files or instruction markdown can use the workflows. The skill format follows the [Agent Skills specification](https://agentskills.io).

## Automated: `/harness-compile`

The `harness-share` plugin's `/harness-compile` skill writes native config for **17 targets** from one `harness.yaml`: instruction files, MCP server configs and skill copies. Without a plugin, the CLI does the same: `npx @harnessprotocol/cli compile`.

Cursor is now Grok Build and Windsurf is now Devin. The old ids `cursor` and `windsurf` still work and mean `grok-build` and `devin`.

Every target after `copilot` in the table reads its instructions from one shared `AGENTS.md` at the project root. An `AGENTS.md` alone does not say which tool is in use, so ask.

| Target | Tool | Detected by | Project MCP file | Skills directory |
|---|---|---|---|---|
| `claude-code` | Claude Code | `CLAUDE.md`, `.claude/`, `.mcp.json` | `.mcp.json` | (plugin system) |
| `grok-build` | Grok Build (was Cursor) | `.cursor/`, `.cursor/rules/`, `.cursor/mcp.json`, `.cursor/skills/` | `.cursor/mcp.json` | `.cursor/skills/` |
| `copilot` | GitHub Copilot | `.github/`, `.vscode/mcp.json`, `.github/skills/` | `.vscode/mcp.json` | `.github/skills/` |
| `codex` | OpenAI Codex | `.codex/` | none (global `~/.codex/config.toml`) | `.agents/skills/` |
| `opencode` | OpenCode | `opencode.json`, `opencode.jsonc`, `.opencode/` | `opencode.json` or `opencode.jsonc` | `.opencode/skills/` |
| `devin` | Devin (was Windsurf) | `.devin/`, `.windsurf/` | `.devin/mcp_config.json` | `.windsurf/skills/` |
| `gemini` | Gemini CLI | `.gemini/` | `.gemini/settings.json` | `.gemini/skills/` |
| `junie` | Junie | `.junie/` | `.junie/mcp/mcp.json` | `.junie/skills/` |
| `grok-cli` | Grok Build CLI (`grok`) | `.grok/` | `.grok/config.toml` (TOML) | `.agents/skills/` |
| `antigravity` | Antigravity | `.agents/mcp_config.json` | `.agents/mcp_config.json` | `.agents/skills/` |
| `zed` | Zed | `.zed/` | `.zed/settings.json` | `.agents/skills/` |
| `cline` | Cline | (no project indicator) | none (user scope only) | `.agents/skills/` |
| `goose` | Goose | (no project indicator) | none (user scope only) | `.agents/skills/` |
| `kilo` | Kilo Code | `.kilo/`, `kilo.jsonc` | `kilo.jsonc` or `.kilo/kilo.jsonc` | `.agents/skills/` |
| `kiro` | Kiro | `.kiro/` | `.kiro/settings/mcp.json` | `.agents/skills/` |
| `qwen` | Qwen Code | `.qwen/` | `.qwen/settings.json` | `.agents/skills/` |
| `amp` | Amp | `.amp/` | `.amp/settings.json` | `.agents/skills/` |

Codex also reads `.codex/config.toml` in a project you have trusted. Cline and Goose read MCP servers only from your home folder: `~/.cline/data/settings/cline_mcp_settings.json` and `~/.config/goose/config.yaml`.

Codex, Copilot CLI, pi, Zed and Amp load a project's MCP servers only after you trust the project in that app.

## By hand

Use these for a one-off setup, or for a tool the table doesn't list.

**Copilot CLI** installs the plugins directly:

```
copilot plugin install harnessprotocol/harness-kit
```

**Copilot in VS Code:** copy a `SKILL.md` to `.github/copilot-instructions.md`. To limit it to some paths, use `.github/instructions/<name>.instructions.md` with an `applyTo` glob:

```markdown
---
applyTo: "src/**"
---

[SKILL.md content here]
```

VS Code also reads `CLAUDE.md` when `chat.useClaudeMdFile` is on, so one file can serve both tools.

**Grok Build (formerly Cursor):** copy a `SKILL.md` to `.cursor/rules/<name>.mdc`. Use `globs:` in the frontmatter to limit it to some paths.

**Tools that read `AGENTS.md`:** add the `SKILL.md` to it:

```bash
cat plugins/research/skills/research/SKILL.md >> AGENTS.md
```

## What works where

| Feature | Claude Code | Copilot CLI | Grok Build | AGENTS.md tools |
|---------|-------------|-------------|------------|-----------------|
| Marketplace install and update | Yes | Yes | By hand, or `/harness-compile` | By hand, or `/harness-compile` |
| Plugin hooks | Yes | No | No | No |
| Bundled scripts | Run by the skill | Run by hand | Run by hand | Run by hand |
| `SKILL.md` workflows | Yes | Yes | Yes | Yes |
| MCP servers | Yes | Yes | Yes | Yes (Cline and Goose: home folder only) |

Plugins that need an MCP server, such as `membrain`, work in any of these once the server is set up.

For support by editor, see [IDE support](https://harnesskit.ai/docs/cross-harness/ide-support).
