---
sidebar_position: 3
title: IDE Support Matrix
---

# IDE Support Matrix

Quick reference for feature support by editor — useful when deciding where to invest harness configuration.

## GitHub Copilot Features by Editor

| Feature | VS Code | Visual Studio | JetBrains | Eclipse | Xcode | GitHub.com | CLI |
|---|---|---|---|---|---|---|---|
| Code completions | ✅ | ✅ | ✅ | ✅ | ✅ | N/A | ✅ |
| Chat (inline/sidebar) | ✅ | ✅ | ✅ | ❌ | ❌ | ✅ | ✅ |
| copilot-instructions.md | ✅ | ✅ | ✅ | ❌ | ❌ | ✅ | ✅ |
| Path-scoped instructions (.github/instructions/) | ✅ | 🔄 | 🔄 | ❌ | ❌ | ❌ | ❌ |
| Prompt files (.github/prompts/) | ✅ | ❌ | 🔄 | ❌ | ❌ | ❌ | ❌ |
| Agent mode (.github/agents/) | ✅ | ❌ | 🔄 | ❌ | ❌ | ❌ | ❌ |
| MCP servers | ✅ | ❌ | 🔄 | ❌ | ❌ | ❌ | ❌ |
| CLAUDE.md native support (chat.useClaudeMdFile) | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Native plugin install | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ |

> 🔄 = Preview or actively rolling out. Check release notes for current status.

## harness-kit Plugin Portability

`/harness-compile` automates the "copy SKILL.md" column for all 17 compile targets — the table below describes what's portable, not that you have to do it by hand. Every target except Claude Code, Copilot (VS Code) and Grok Build reads a shared `AGENTS.md` file, so their portability story is identical. The `agents-md` target is an alias: it compiles for any tool that reads AGENTS.md (same output as `codex`).

Cursor is now Grok Build (id `grok-build`) and Windsurf is now Devin (id `devin`). The old ids `cursor` and `windsurf` still work as input everywhere; output writes the new ids.

| Plugin | Claude Code | Copilot CLI | VS Code (Copilot) | Grok Build | Codex / OpenCode / Devin / Gemini CLI (legacy) / Junie / Grok Build CLI / Antigravity / Zed / Cline / Goose / Kilo / Kiro / Qwen Code / Amp |
|---|---|---|---|---|---|
| explain | ✅ native | ✅ native | ✅ copy SKILL.md | ✅ copy SKILL.md | ✅ copy SKILL.md |
| review | ✅ native | ✅ native | ✅ copy SKILL.md | ✅ copy SKILL.md | ✅ copy SKILL.md |
| rubber-ducky | ✅ native | ✅ native | ✅ copy SKILL.md | ✅ copy SKILL.md | ✅ copy SKILL.md |
| docgen | ✅ native | ✅ native | ✅ copy SKILL.md | ✅ copy SKILL.md | ✅ copy SKILL.md |
| research | ✅ native | ✅ native | ✅ copy SKILL.md | ✅ copy SKILL.md | ✅ copy SKILL.md |
| lineage | ✅ native | ✅ native | ✅ copy SKILL.md | ✅ copy SKILL.md | ✅ copy SKILL.md |
| orient | ✅ native | ✅ native | 🔄 MCP required | 🔄 MCP required | 🔄 MCP required |
| capture | ✅ native | ✅ native | 🔄 MCP required | 🔄 MCP required | 🔄 MCP required |
| membrain | ✅ native | ✅ native | 🔄 MCP required | 🔄 MCP required | 🔄 MCP required |
| open-pr | ✅ native | ✅ native | ✅ copy SKILL.md | ✅ copy SKILL.md | ✅ copy SKILL.md |
| merge-pr | ✅ native | ✅ native | ✅ copy SKILL.md | ✅ copy SKILL.md | ✅ copy SKILL.md |
| pr-sweep | ✅ native | ✅ native | ✅ copy SKILL.md | ✅ copy SKILL.md | ✅ copy SKILL.md |
| dependabot-sweep | ✅ native | ✅ native | ✅ copy SKILL.md | ✅ copy SKILL.md | ✅ copy SKILL.md |
| harness-share | ✅ native | ✅ native | ✅ copy SKILL.md | ✅ copy SKILL.md | ✅ copy SKILL.md |
| stats | ✅ native | ✅ native | ✅ copy SKILL.md | ✅ copy SKILL.md | ✅ copy SKILL.md |
| iterm-notify | ✅ native | ❌ hooks only | ❌ hooks only | ❌ hooks only | ❌ hooks only |
| frontend-design | ✅ native | ✅ native | ✅ copy SKILL.md | ✅ copy SKILL.md | ✅ copy SKILL.md |

> MCP-required plugins work in tools that support MCP servers. Codex supports MCP via the `--mcp` flag, a global `~/.codex/config.toml`, or a trusted project's `.codex/config.toml`; OpenCode via `opencode.json`; legacy Gemini CLI via `.gemini/settings.json`; Junie via `.junie/mcp/mcp.json`; Devin via `.devin/mcp_config.json` or `~/.config/devin/mcp_config.json`. The full list of MCP files for every harness is in the table below.

## Harness Config Stores

Paths for the nine harnesses added in the registry refresh. Project paths are relative to the repo root and user paths to your home directory. Each path comes from the vendor's docs, checked on 2026-12-07.

| Harness | Id | MCP servers | Skills | Instructions |
|---|---|---|---|---|
| Grok Build CLI | `grok-cli` | `~/.grok/config.toml`, `.grok/config.toml` | `~/.grok/skills`, `~/.agents/skills`, `.grok/skills` | `AGENTS.md`, `.grok/rules` |
| Antigravity | `antigravity` | `~/.gemini/config/mcp_config.json`, `.agents/mcp_config.json` | `~/.gemini/config/skills`, `.agents/skills` | `AGENTS.md`, `.agents/rules` |
| Zed | `zed` | `~/.config/zed/settings.json` (macOS and Linux), `.zed/settings.json` | not modelled | not modelled |
| Cline | `cline` | `~/.cline/data/settings/cline_mcp_settings.json` | not modelled | not modelled |
| Goose | `goose` | `~/.config/goose/config.yaml` (Windows: `%APPDATA%\Block\goose\config\config.yaml`) | not modelled | not modelled |
| Kilo Code | `kilo` | `~/.config/kilo/kilo.jsonc`, `kilo.jsonc` or `.kilo/kilo.jsonc` | not modelled | not modelled |
| Kiro | `kiro` | `~/.kiro/settings/mcp.json`, `.kiro/settings/mcp.json` | `~/.kiro/skills`, `.kiro/skills` | not modelled |
| Qwen Code | `qwen` | `~/.qwen/settings.json`, `.qwen/settings.json` | `.qwen/skills` | `AGENTS.md` |
| Amp | `amp` | `~/.config/amp/settings.json`, `.amp/settings.json` | `~/.config/amp/skills`, `~/.agents/skills`, `.agents/skills` | `~/.config/amp/AGENTS.md`, `AGENTS.md` |

"Not modelled" means no vendor page documents the path, so harness-kit shows the cell as unmanaged locally instead of guessing. Zed's user path is not modelled on Windows for the same reason.

Cursor's old stores now belong to Grok Build: `.cursor/mcp.json`, `.cursor/rules` and `.cursor/skills`. Windsurf's stores now belong to Devin: `~/.config/devin/mcp_config.json` and `.devin/mcp_config.json`. harness-kit still reads `~/.codeium/windsurf/mcp_config.json` but never writes it.

Codex, Copilot CLI, pi, Zed and Amp load project-level MCP servers only after you approve or trust the project in that app. In Zed, leave Restricted Mode by trusting the worktree. Until you do, a project config that harness-kit wrote has no effect.

## Checking Stale Definitions

`harness doctor` warns about harness definitions that were last verified against vendor docs more than 120 days ago. Add `--json` for machine-readable output. It only warns and never fails.

## MCP as Universal Fallback

MCP has the broadest cross-tool support of any harness-kit feature. The `orient`, `capture`, and `membrain` plugins depend on MCP — any tool supporting MCP can run these plugins. MCP is the forward-compatible path for bringing harness-kit capabilities to new editors as support expands.

## Last Updated

Last updated: 2026-12-07
