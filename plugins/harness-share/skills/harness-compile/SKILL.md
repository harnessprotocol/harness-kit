---
name: harness-compile
description: Use when user invokes /harness-compile or wants to compile a harness.yaml into native config files for any of the 17 supported targets (Claude Code, Grok Build, GitHub Copilot, Codex, OpenCode, Devin, Gemini CLI, Junie, Grok Build CLI, Antigravity, Zed, Cline, Goose, Kilo Code, Kiro, Qwen Code, Amp). Generates CLAUDE.md, AGENT.md, .mcp.json, .cursor/rules/, .github/copilot-instructions.md, AGENTS.md, and related files from a single harness.yaml source. Supports --target, --dry-run, and --clean flags.
disable-model-invocation: true
---

# Compile a Harness Configuration

You are compiling a `harness.yaml` file into native configuration files for one or more AI coding tools. Each target tool gets its own idiomatic output: instruction files, MCP server configs, skill files, and permission settings.

This skill implements the Harness Protocol compiler mapping defined at harnessprotocol.ai. The output is deterministic — the same `harness.yaml` always produces the same files.

**The 17 supported targets:** `claude-code`, `grok-build`, `copilot`, `codex`, `opencode`, `devin`, `gemini`, `junie`, `grok-cli`, `antigravity`, `zed`, `cline`, `goose`, `kilo`, `kiro`, `qwen`, `amp`. Every target after `copilot` (the AGENTS.md family) reads operational instructions from a single shared `AGENTS.md` file at the project root — see Step 3 for how that sharing works.

Cursor is now **Grok Build** and Windsurf is now **Devin**. The old ids `cursor` and `windsurf` still work and mean `grok-build` and `devin`; always write and report the new ids. Grok Build keeps its `.cursor/` paths.

**Target reference** (project paths; every step below uses this table):

| Target | Tool | Detected by | Project MCP file | Skills directory |
|---|---|---|---|---|
| `claude-code` | Claude Code | `CLAUDE.md`, `.claude/`, `.mcp.json` | `.mcp.json` | (plugin system) |
| `grok-build` | Grok Build (was Cursor) | `.cursor/`, `.cursor/rules/`, `.cursor/mcp.json`, `.cursor/skills/` | `.cursor/mcp.json` | `.cursor/skills/` |
| `copilot` | GitHub Copilot | `.github/`, `.vscode/mcp.json`, `.github/skills/` | `.mcp.json` | `.github/skills/` |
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

## Workflow Order (MANDATORY)

**Follow these steps in order. Do not skip any step.**

---

### Step 1: Find harness.yaml

Check for the harness file in this order:
1. A path provided by the user after `/harness-compile` (e.g., `/harness-compile ~/dotfiles/harness.yaml`)
2. `./harness.yaml` in the current directory

If no file is found at either location, tell the user:
> "No `harness.yaml` found. Specify a path: `/harness-compile path/to/harness.yaml`"

Read and parse the file. Extract `metadata.name` (use `default` if absent). Extract `version` to confirm v1 format. Note the `instructions.import-mode` value (default: `merge` if not specified).

If `version` is absent, is the integer `1` (legacy format), or is any value other than the string `"1"`, stop and tell the user: "This harness.yaml uses an unsupported format. Run `/harness-validate` to check the file and see upgrade instructions."

Also check for any flags the user passed:
- `--target <targets>` — comma-separated subset of the 17 target ids above (`cursor` and `windsurf` are accepted as `grok-build` and `devin`), or `all` for every target
- `--dry-run` — preview output without writing any files
- `--clean` — remove orphaned marker blocks in addition to current update
- `--verbose` — show skipped slots and extra detail in the compilation report

---

### Step 2: Platform detection

If `--target` was provided, skip interactive detection and use those targets directly. `all` means compile for all 17 targets listed above.

Otherwise, scan the working directory for platform indicators:

A target is present if any path in its "Detected by" column of the target reference exists. Cline and Goose have no project indicator; include them only when the user names them.

**`AGENTS.md` alone is an ambiguous signal, not a confident one.** It's the shared instruction file for the whole AGENTS.md family (Codex, OpenCode, Devin, Gemini CLI, Junie and the targets after them in the table; Grok Build and Copilot read it too, though they have their own richer conventions) — its presence alone doesn't tell you which of those tools is actually in use. If a project has `AGENTS.md` but none of the tool-specific indicators above, ask which of that family the user actually uses rather than guessing or offering all of them:
> "I found an `AGENTS.md` file but no tool-specific indicator (`.codex/`, `.opencode/`, `.devin/`, `.gemini/`, `.junie/`, `.grok/`, `.kiro/`, `.qwen/`, `.amp/`, ...). Which of these tools are you using?"

**Never assume a platform is present.** Detect each independently. If `.github/` is the only Copilot indicator, ask the user: "I found a `.github/` directory but no other Copilot indicators. Are you using GitHub Copilot in this project?"

Present the detected platforms as a multi-select and ask the user to confirm or adjust:

> "I detected these targets in your project:
>   [x] Claude Code (found: CLAUDE.md, .claude/)
>   [x] Grok Build (found: .cursor/)
>   [ ] Copilot (not detected)
>   [x] Devin (found: .devin/, AGENTS.md)
>
> Which targets should I compile for? (Confirm, add, or remove any.)"

Wait for confirmation before proceeding. If no platforms are detected, ask:
> "No AI tool config directories found. Which targets should I compile for? (claude-code, grok-build, copilot, codex, opencode, devin, gemini, junie, grok-cli, antigravity, zed, cline, goose, kilo, kiro, qwen, amp)"

---

### Step 3: Compile instructions

For each confirmed target, write the instruction slots using this mapping:

| Harness slot | Claude Code | Grok Build | Copilot | AGENTS.md family (every other target) |
|---|---|---|---|---|
| `instructions.operational` | `CLAUDE.md` | `.cursor/rules/harness.mdc` | `.github/copilot-instructions.md` | `AGENTS.md` |
| `instructions.behavioral` | `AGENT.md` | `.cursor/rules/behavioral.mdc` | `.github/instructions/behavioral.instructions.md` | (omit — not supported) |
| `instructions.identity` | `SOUL.md` | (omit — not supported) | (omit — not supported) | (omit — not supported) |

**The shared `AGENTS.md` file — write it once, not per-target.** Every target in the AGENTS.md family maps the `operational` slot to the exact same path, `AGENTS.md`. When two or more of them are confirmed targets, generate the operational content **once** and write **one** `AGENTS.md` — do not write it multiple times or produce per-target variants; the content is identical for all of them, so a second write would just be a redundant no-op diff. Only `operational` is supported for this family — `behavioral` and `identity` have no equivalent file for any of these tools and must be omitted, exactly as for Grok Build's and Copilot's unsupported slots.

**Section markers (exact format — do not deviate):**

Every generated block must be wrapped in markers. The `{name}` value is `metadata.name` from harness.yaml, or `default` if absent. The `{slot}` value is `operational`, `behavioral`, or `identity`.

```
<!-- BEGIN harness:{name}:{slot} -->
...generated content...
<!-- END harness:{name}:{slot} -->
```

Example with `metadata.name: data-engineer` and slot `operational`:
```
<!-- BEGIN harness:data-engineer:operational -->
## Commands
- Build: `dbt run`
<!-- END harness:data-engineer:operational -->
```

**Import-mode behavior:**

- **`merge`** (default): If the target file already exists and contains matching markers, update only the content between those markers. If no markers exist yet, append the marker block at the end of the file (creating the file if it does not exist).
- **`replace`**: Warn the user that existing content will be overwritten and require explicit confirmation before proceeding:
  > "Warning: import-mode 'replace' will overwrite `CLAUDE.md`.
  > Existing content (42 lines) will be replaced with generated content.
  > Your manual customizations outside the markers will be lost.
  >
  > Proceed? [y/N]"
  After confirmation, write the generated content wrapped in markers as the entire file. Skip the confirmation prompt on re-compilation if the file already contains only harness marker blocks.
- **`skip`**: Do not write or modify this slot's file at all. Leave it untouched.

**Grok Build `.mdc` frontmatter (mandatory):**

Grok Build rules files (`.cursor/rules/*.mdc`) require YAML frontmatter. Always prepend this block before the instruction content for `.cursor/rules/harness.mdc` (operational slot):

```
---
description: Harness operational instructions
globs: **/*
alwaysApply: true
---
```

For `.cursor/rules/behavioral.mdc` (behavioral slot):

```
---
description: Harness behavioral preferences
globs: **/*
alwaysApply: true
---
```

The frontmatter goes before the `<!-- BEGIN ... -->` marker block.

**Copilot `.instructions.md` frontmatter:**

Copilot instructions files require YAML frontmatter. Always prepend this block:

```
---
applyTo: "**"
---
```

The frontmatter goes before the `<!-- BEGIN ... -->` marker block.

**`AGENTS.md` gets no frontmatter.** Unlike Grok Build's `.mdc` and Copilot's `.instructions.md` files, `AGENTS.md` is plain markdown with no YAML header of any kind — the marker block goes straight into the file with nothing prepended.

**Directory creation:** Create parent directories before writing if they don't exist (`.cursor/rules/`, `.github/instructions/`). `AGENTS.md` lives at the project root, so no directory creation is needed for it.

---

### Step 4: Compile MCP servers

If the harness has a `mcp-servers:` section, write each confirmed target's MCP config to its "Project MCP file" from the target reference. Claude Code and Copilot share `.mcp.json`, so write it once. Never write `.vscode/mcp.json`: VS Code has deprecated it. If it defines one of the same servers, tell the user to remove that entry so the server does not load twice.

The files Claude Code, Grok Build, Copilot, Devin, Gemini CLI, Junie, Antigravity, Kiro and Qwen Code read use the `mcpServers` JSON structure below. The others keep servers under their own key: OpenCode uses `mcp.servers` (a `command` array, `environment` and `{env:NAME}`), Grok Build CLI uses TOML `[mcp_servers.<name>]`, Zed uses `context_servers`, Kilo uses `mcp`, and Amp uses `amp.mcpServers`. Prefer `harness compile` from the harness CLI for those: it writes each file in its own format and keeps comments and fields you added by hand. For the `mcpServers` files, translate from harness YAML:
- YAML key `transport` → JSON key `type`
- Omit any harness-specific YAML keys that have no MCP JSON equivalent

```json
{
  "mcpServers": {
    "postgres": {
      "type": "stdio",
      "command": "uvx",
      "args": ["mcp-server-postgres", "--connection-string", "${DB_CONNECTION_STRING}"]
    }
  }
}
```

**Note the casing:** `mcpServers` (camelCase) — not `mcp-servers`, not `mcp_servers`.

**Codex, Cline and Goose do not get a project-level MCP file written.** Codex keeps project MCP servers in a trust-gated `.codex/config.toml` that this compiler leaves alone; Cline and Goose have user-scope MCP config only. Skip the write and print a warning instead of guessing at a file to create:
```
Warning: OpenAI Codex: MCP config is global-only, skipping project-level write
```
Do not invent a project-level MCP file for these tools. Devin does have one now: `.devin/mcp_config.json`.

**Merging:** If the target MCP file already exists, merge: add new servers defined in the harness, but do not overwrite existing server configurations. Servers already present in the file take precedence.

If a server name in harness.yaml already exists in the target config file, **do not overwrite** but print a warning (substitute the actual target file path and server name):
```
Warning: <target-config-file> already defines server '<server-name>'. Existing config kept.
  To update it, edit <target-config-file> directly or remove the entry and re-run.
```
For example: `Warning: .cursor/mcp.json already defines server 'postgres'. Existing config kept.` (that is Grok Build's file)

Create parent directories if they don't exist.

---

### Step 5: Compile skills

This step only runs if both conditions are true:
1. The harness has a `plugins:` section
2. At least one plugin has a SKILL.md discoverable via the source lookup below

For each plugin in `plugins:`, locate its SKILL.md by checking these locations in order:
1. `~/.claude/skills/<name>/SKILL.md` — Claude Code global install
2. `.cursor/skills/<name>/SKILL.md` — project-local Grok Build
3. `.agents/skills/<name>/SKILL.md` — agentskills.io shared location

Use the first SKILL.md found. If no SKILL.md is found in any of these locations, skip that plugin and note it in the compilation report as: `<name>: skipped (no SKILL.md found in ~/.claude/skills/, .cursor/skills/, or .agents/skills/)`.

For each plugin that has a SKILL.md, copy it to `<skills directory>/<name>/SKILL.md` for each confirmed target, using the "Skills directory" column of the target reference. Claude Code is skipped: it uses the plugin install system, not a file copy. Grok Build and Copilot can also use `.agents/skills/`. Several targets share `.agents/skills/`; write a shared directory once, not once per target.

Ask the user which location to write to if multiple are applicable, or write to the platform-specific location by default.

**Frontmatter adaptation when copying to any non-Claude-Code target:**
- If the source SKILL.md frontmatter has a `dependencies` field, rename it to `compatibility`
- Enforce that the `name` field matches the folder name: lowercase letters and hyphens only, max 64 characters. Truncate and slugify if needed.
- If `description` exceeds 1024 characters, truncate at the last word boundary before 1024 characters and append `…`.

Create parent directories before writing.

---

### Step 6: Compile permissions

**Claude Code:**

If the harness has a `permissions:` section, write or update `.claude/settings.json` with the permissions data:

```json
{
  "permissions": {
    "allow": ["Read", "Glob", "Grep", "Write", "Edit"],
    "deny": ["mcp__postgres__drop_*"],
    "additionalDirectories": ["sql/", "migrations/"]
  }
}
```

The keys map as follows:
- `permissions.tools.allow` → `permissions.allow`
- `permissions.tools.deny` → `permissions.deny`
- `permissions.paths` → `permissions.additionalDirectories`

If `.claude/settings.json` already exists, merge: update or add the `permissions` key without touching other keys in the file.

**OpenCode:** write `permissions.tools` as OpenCode 2 `permissions` rules in the OpenCode config file, one `{ "action": "shell", "resource": "<pattern>", "effect": "allow" | "ask" | "deny" }` per entry, appended after the rules already there (the last matching rule wins). A file that still holds OpenCode 1 servers (names directly under `mcp`) keeps the 1.x `permission.bash` map instead.

**Every other target:**

None of these tools get machine-enforceable permissions from this compiler. Instead, append a human-readable permission description inside markers to the operational instructions file for that target (`.cursor/rules/harness.mdc`, `.github/copilot-instructions.md`, or the shared `AGENTS.md` for the AGENTS.md family — written once there, same as the operational content itself):

```markdown
## Tool Permissions

This harness specifies the following tool permissions:
- **Allowed**: Read, Glob, Grep, Write, Edit, Bash
- **Denied**: Any tool matching `mcp__*__drop_*` or `mcp__*__delete_*`

Please configure your tool's permission settings to match these constraints.
```

Print a warning for each non-Claude-Code target that has a `deny` list:
```
Warning: permissions.tools.deny is not machine-enforceable for target 'grok-build'.
  Denied tools: mcp__*__drop_*
  Instructions have been updated to describe the intended permissions,
  but manual tool configuration is required.
```

---

### Step 7: Handle flags

**`--dry-run`:**

Do not write any files. Instead, for each file that would be written, print its path and full content:

```
[DRY RUN] Would write: CLAUDE.md
----------------------------------------
<!-- BEGIN harness:data-engineer:operational -->
## Commands
- Build: `dbt run`
<!-- END harness:data-engineer:operational -->
----------------------------------------

[DRY RUN] Would write: .mcp.json
----------------------------------------
{
  "mcpServers": {
    "postgres": { ... }
  }
}
----------------------------------------
```

End with:
> "Dry run complete. No files were written. Remove --dry-run to apply."

**`--clean`:**

In addition to normal compilation, scan all target files for orphaned marker blocks — markers whose `{name}` no longer matches `metadata.name` in the current harness.yaml.

Example: if a file contains `<!-- BEGIN harness:old-harness:operational -->` but the current harness name is `data-engineer`, that block is orphaned.

Before deleting any orphaned blocks, the agent **must**:
1. List every orphaned block found: profile name, slot, file, and line numbers
2. Show the user exactly what will be deleted
3. Ask for confirmation: "Remove these N orphaned blocks? [y/N]"
4. Only proceed with deletion if the user confirms

This confirmation is required every time. `--clean` is a destructive operation with no recovery path — never skip this step.

---

### Step 8: Print compilation report

After all files are written (or previewed in dry-run mode), print a compilation report:

```
Compiled harness: data-engineer (v1.2.0)
Targets: claude-code, grok-build, devin, gemini

  CLAUDE.md                        operational   merge    48 lines added
  AGENT.md                         behavioral    merge    12 lines added
  .mcp.json                        mcp-servers   ——       2 servers
  .claude/settings.json            permissions   ——       4 allowed, 1 denied
  .cursor/rules/harness.mdc        operational   merge    48 lines added
  .cursor/rules/behavioral.mdc     behavioral    merge    12 lines added
  .cursor/mcp.json                 mcp-servers   ——       2 servers
  AGENTS.md                        operational   merge    48 lines added   (shared: devin, gemini)
  .devin/mcp_config.json           mcp-servers   ——       2 servers
  .gemini/settings.json            mcp-servers   ——       2 servers

  Warnings:
    permissions.tools.deny is not machine-enforceable for target 'grok-build'.
    permissions.tools.deny is not machine-enforceable for target 'devin'.
    permissions.tools.deny is not machine-enforceable for target 'gemini'.
```

Format rules:
- Group by target: claude-code entries first, then grok-build, then copilot, then the AGENTS.md family
- For a file shared across multiple targets (`AGENTS.md`), list it once and note which targets share it in parentheses — never repeat the same file path multiple times in the report
- Within each target group, list files in slot order: operational, behavioral, identity, mcp-servers, permissions, skills
- Skipped slots are omitted unless `--verbose` is passed
- Show line counts for instruction files where calculable
- Show server counts for MCP files
- Show allowed/denied counts for permissions

---

## Common Mistakes

| Mistake | Fix |
|---------|-----|
| Using wrong marker format | Markers must be exact: `<!-- BEGIN harness:{name}:{slot} -->` — any deviation breaks re-compilation merge logic |
| Using `mcp_servers` or `mcp-servers` in JSON | JSON key must be `mcpServers` (camelCase) |
| Omitting Grok Build `.mdc` frontmatter | Always add frontmatter to `.mdc` files — it is mandatory for Grok Build to recognize the file |
| Omitting Copilot `.instructions.md` frontmatter | Always add `applyTo: "**"` frontmatter to Copilot instructions files |
| Adding frontmatter to `AGENTS.md` | `AGENTS.md` is plain markdown — never prepend YAML frontmatter to it |
| Writing `AGENTS.md` once per target in that family | It's one shared file — write it once even when 2+ AGENTS.md-family targets are confirmed |
| Writing a project-level MCP file for Codex, Cline or Goose | None has a project MCP file this compiler writes — skip the write and warn instead of inventing a file |
| Writing Devin's MCP servers to `.windsurf/` | Devin's project MCP file is `.devin/mcp_config.json` |
| Writing new output under the `cursor` or `windsurf` ids | Those ids are accepted for old configs; report and write `grok-build` and `devin` |
| Overwriting existing MCP server configs on merge | Merge means add new servers only; existing server definitions win |
| Silently skipping MCP server key collisions | Always warn when a server name already exists in the target file — never skip silently |
| Expecting `import-mode` to be per-slot | `import-mode` is a single scalar under `instructions:` that applies to all slots. Per-slot override is not supported in v1 |
| Writing SOUL.md or a behavioral file for the AGENTS.md family | `identity` is Claude Code-only; `behavioral` is Claude Code/Grok Build/Copilot-only. Neither has an equivalent file for the AGENTS.md family — omit both |
| Assuming platforms are present | Always detect independently; never assume a platform exists |
| Treating a bare `AGENTS.md` as a confident match | It's ambiguous across the whole AGENTS.md family — ask which tool before assuming |
| Applying `--clean` without the flag | Only remove orphaned markers when `--clean` is explicitly passed |
| Skipping `replace` confirmation | Always confirm with the user before overwriting existing file content |
| Skipping parent directory creation | Always create parent dirs (`.cursor/rules/`, `.github/instructions/`, `.vscode/`) before writing |
| Using `{name}` as literal string in markers | `{name}` must be replaced with the actual `metadata.name` value, or `default` if absent |
