# harness-sync

Syncs AI tool configurations bidirectionally across all 17 supported targets: Claude Code, Grok Build, GitHub Copilot, Codex, OpenCode, Devin, Gemini CLI, Junie, Grok Build CLI, Antigravity, Zed, Cline, Goose, Kilo Code, Kiro, Qwen Code and Amp. Inventories installed skills, instruction blocks, and MCP server configs on each detected platform, reports what's out of sync, and lets you push or pull changes.

## Usage

```
/harness-sync
/harness-sync --target grok-build
/harness-sync --target devin
```

Cursor is now Grok Build and Windsurf is now Devin. The old ids `cursor` and `windsurf` still work.

Without a flag, detects all platforms present in the project and compares them.

## What It Does

1. Detects which AI tools are configured in the project (any of the 17 supported targets)
2. Inventories skills, MCP configs, and harness instruction blocks on each platform — every target except Claude Code, Grok Build and Copilot shares one `AGENTS.md`, inventoried once
3. Reports divergence — what's missing, what differs, what's in sync
4. Asks which sync direction you want (push or pull)
5. Detects and surfaces conflicts — shows both versions side by side, never overwrites silently
6. Executes the sync, touching only divergent items
7. Re-scans to verify platforms are now in sync

## Flags

| Flag | Description |
|------|-------------|
| `--target <tool>` | Restrict scope to one platform: any of the 17 target ids (`claude-code`, `grok-build`, `copilot`, `codex`, `opencode`, `devin`, `gemini`, `junie`, `grok-cli`, `antigravity`, `zed`, `cline`, `goose`, `kilo`, `kiro`, `qwen`, `amp`). Useful when you only want to push from one platform to another specific one, ignoring unrelated platforms. All platforms are still inventoried for the divergence report. |

## Divergence Report

After inventorying each platform, you'll see a report like:

```
Divergence detected:

Skills:
  ✓ research  — all platforms
  ✓ explain   — all platforms
  ✗ orient    — Claude Code only (missing from Grok Build, Copilot)

MCP:
  △ postgres  — Claude Code, Grok Build (missing from Copilot)
  ✗ filesystem — Claude Code only

Instructions:
  CLAUDE.md ↔ .cursor/rules/harness.mdc: content differs (my-harness:operational block)
```

## Sync Directions

**Push** — pick any detected platform as the source of truth, write its content to the others. Uses harness-compile logic for consistent output (marker blocks, frontmatter, MCP merging).

**Pull** — read native changes from any non-Claude-Code platform's config files (Grok Build, Copilot, or the shared `AGENTS.md` for every other target), merge them back into `harness.yaml`, then recompile everything. This modifies your `harness.yaml` source of truth — you'll be asked to confirm before any changes are written.

## Conflict Handling

If the same harness block was modified independently on two platforms, both versions are shown side by side:

```
Conflict: my-harness:operational

Claude Code (CLAUDE.md):
  [content A]

Grok Build (.cursor/rules/harness.mdc):
  [content B]

How would you like to resolve this?
1. Use Claude Code version (overwrite Grok Build)
2. Use Grok Build version (overwrite Claude Code)
3. Edit manually first, then re-run /harness-sync
4. Skip this conflict for now
```

Conflicts are never silently resolved.

## Skill Inventory

Skills are tracked by install location and labelled accordingly:

| Location | Tag | Notes |
|----------|-----|-------|
| `~/.claude/skills/` | `(global)` | Claude Code global install via plugin marketplace |
| `.cursor/skills/` | `(local)` | Grok Build project-local skill file |
| `~/.cursor/skills/` | `(global)` | Grok Build global skills (if directory exists) |
| `.github/skills/` | `(local)` | Copilot project-local skill file |
| `.agents/skills/` | `(shared)` | agentskills.io shared location: Codex, Grok Build CLI, Antigravity, Zed, Cline, Goose, Kilo Code, Kiro, Qwen Code, Amp |
| `.opencode/skills/` | `(local)` | OpenCode project-local skill file |
| `.windsurf/skills/`, `.devin/skills/` | `(local)` | Devin project-local skill file |
| `.gemini/skills/` | `(local)` | Gemini CLI project-local skill file |
| `.junie/skills/` | `(local)` | Junie project-local skill file |
| `.grok/skills/`, `.kiro/skills/`, `.qwen/skills/` | `(local)` | Grok Build CLI, Kiro and Qwen Code project-local skill files |

Global and project-local installs are not interchangeable — the sync report distinguishes them.

## Sync Summary

After execution you'll see what changed:

```
Sync complete:

  Added:   .cursor/skills/orient/SKILL.md
  Updated: .cursor/mcp.json (added filesystem server)
  Updated: .cursor/rules/harness.mdc (my-harness:operational block)
  Skipped: .github/ (Copilot not detected)

All platforms are now in sync.
```

## Related Skills

- `/harness-compile` — compile a harness.yaml into native configs (push uses harness-compile logic)
- `/harness-validate` — validate a harness.yaml before syncing
- `/harness-export` — capture your current setup into a harness.yaml
- `/harness-import` — install plugins from a harness.yaml
