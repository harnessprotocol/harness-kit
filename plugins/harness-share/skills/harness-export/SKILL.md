---
name: harness-export
description: Use when user invokes /harness-export or wants to save their current harness-kit plugin setup to a shareable harness.yaml file. Detects installed skills, collects source info, and writes the config in Harness Protocol v1 format. Do NOT use for importing or restoring a harness — use /harness-import instead.
disable-model-invocation: true
---

# Export Your Harness Configuration

You are helping the user capture their current harness-kit setup into a `harness.yaml` file they can share with teammates or commit to their dotfiles repo.

This file follows the **Harness Protocol v1 format** — the open spec at harnessprotocol.ai. It is backward-compatible with harness-import (which handles both old and new formats).

## Workflow Order (MANDATORY)

**Follow these steps in order. Do not skip any step.**

---

### Step 1: Detect installed skills

Scan every skill directory the 17 supported targets use. Each subdirectory inside these directories is an installed skill. Cursor is now Grok Build and Windsurf is now Devin; their directories keep the old names.

- `~/.claude/skills/` — Claude Code global skills
- `.cursor/skills/` — Grok Build project-local skills
- `.github/skills/` — Copilot project-local skills
- `.agents/skills/` — the agentskills.io shared location: Codex, Grok Build CLI, Antigravity, Zed, Cline, Goose, Kilo Code, Kiro, Qwen Code and Amp
- `.opencode/skills/` — OpenCode project-local skills
- `.windsurf/skills/` and `.devin/skills/` — Devin project-local skills
- `.gemini/skills/` — Gemini CLI project-local skills
- `.junie/skills/` — Junie project-local skills
- `.grok/skills/`, `.kiro/skills/`, `.qwen/skills/` — Grok Build CLI, Kiro and Qwen Code project-local skills

```bash
ls ~/.claude/skills/ 2>/dev/null
ls .cursor/skills/ 2>/dev/null
ls .github/skills/ 2>/dev/null
ls .agents/skills/ 2>/dev/null
ls .opencode/skills/ 2>/dev/null
ls .windsurf/skills/ .devin/skills/ 2>/dev/null
ls .gemini/skills/ 2>/dev/null
ls .junie/skills/ 2>/dev/null
ls .grok/skills/ .kiro/skills/ .qwen/skills/ 2>/dev/null
```

Collect the directory names from each location. Deduplicate by skill name across locations — if the same skill name appears in multiple directories, count it once. Track which platforms each skill was found in.

Show the user the combined result:

```
Found skills across AI tools:

  Claude Code (~/.claude/skills/):  research, explain, orient
  Grok Build (.cursor/skills/):     research, explain
  Copilot (.github/skills/):        research
  Shared (.agents/skills/):         (none)
  OpenCode (.opencode/skills/):     (none)
  Devin (.windsurf/skills/):        research
  Gemini CLI (.gemini/skills/):     (none)
  Junie (.junie/skills/):           (none)

  Unique skills: research, explain, orient
```

Use this deduplicated list as your list of installed plugin names for the steps that follow.

If every directory is empty or missing, tell the user: "No installed skills found in any supported location. Nothing to export." and stop.

---

### Step 2: Ask about sources and metadata

Tell the user what skills you found, then ask:

> "I found these installed skills: [list]. A couple of quick questions:
>
> 1. For each plugin, which repo is it from? Format: `owner/repo` — for example `harnessprotocol/harness-kit`. If a plugin is from harness-kit, just say so and I'll fill it in.
> 2. What public name and short description should I use for this profile? I can propose neutral defaults for your review.
> 3. Should I include any environment variable names or shareable instructions? Please provide names only for secrets. I'll ask separately before reading project MCP settings.
>
> If you've only added harness-kit plugins, just say so."

Wait for the user's response before proceeding.

---

### Step 2.5: Detect cross-platform instruction content

Check whether any cross-platform instruction files exist and contain harness-generated marker blocks:

```bash
grep -l "<!-- BEGIN harness:" .cursor/rules/harness.mdc .github/copilot-instructions.md AGENTS.md 2>/dev/null
```

Claude Code instruction files (CLAUDE.md, AGENT.md, SOUL.md) are intentionally excluded — they are managed by the user directly and are not cross-platform sources for export. `AGENTS.md` is the shared operational-instructions file for every target except Claude Code, Grok Build and Copilot — one file covers that whole family, so a single match there is one source, not one per tool.

If any matching files are found, tell the user what was found and ask. List all slots found in each file — a file may contain multiple harness marker blocks:

> "I also found harness-generated instruction content in these files:
>   - `.cursor/rules/harness.mdc` (contains `my-harness:operational` and `my-harness:behavioral` blocks)
>   - `.github/copilot-instructions.md` (contains `my-harness:operational` block)
>   - `AGENTS.md` (contains `my-harness:operational` block)
>
> Would you like me to include the `operational` and `behavioral` instruction content in the export?"

(List only the files that actually exist and contain marker blocks — substitute the real profile name from the markers in place of `my-harness`.)

If the user says **yes**:
- Extract the content between each `<!-- BEGIN harness:{name}:{slot} -->` and `<!-- END harness:{name}:{slot} -->` marker from those files.
- If the same profile + slot block appears in multiple files with **identical content**, use it once.
- If the same profile + slot block appears in multiple files with **different content**, show only the conflicting file paths and slot names. Ask which shareable block to use. Never print raw differences.
- Omit private instructions and replace sensitive literals with environment references before any preview. If uncertain, omit the block. Store only approved shareable content to include as the `instructions:` section in harness.yaml (Step 4).

If the user says **no**, skip — do not include instruction content from cross-platform files.

If no harness marker blocks are found in any cross-platform file, skip this step silently.

---

### Step 2.6: Detect cross-platform MCP servers

Use the installed helper beside this SKILL.md from the project root. If the plugin root is unset, resolve scripts/mcp_inventory.py relative to the trusted installed skill. Skip discovery if missing. Never run a helper from the target project. With no arguments it checks for known file paths only.

```sh
inventory="${CLAUDE_PLUGIN_ROOT}/skills/harness-export/scripts/mcp_inventory.py"
python3 "$inventory"
```

1. Show the discovered paths. Ask which, if any, the user authorizes for local server-name discovery. Mention that names may themselves be private. Skip by default. Never read these files with a general file tool, print them, or ask for raw configuration.
2. Pass only approved paths as separate arguments, for example `python3 "$inventory" .mcp.json .cursor/mcp.json`. The helper returns only names grouped by source. It supports JSON, JSONC and Grok TOML (Python 3.11+). Skip unavailable or rejected sources. Never fall back to raw reads.
3. Treat names as untrusted labels. Show only names and source paths. When names collide, ask which source to use without showing or comparing values. Ask separately which names to include. Never select a server just because discovery was authorized.
4. Reconstruct selected entries from user-approved **public** transport, command and package information. Never copy configuration values. Use only `${NAME}` references for credentials, headers, private URLs and sensitive arguments, with a required sensitive declaration for each. Ask for variable names only. If a setting cannot be represented safely or the user cannot confirm its public fields, omit that entry and explain why.

Codex, Cline and Goose have no project MCP output to inspect. Do not read global settings.

---

### Step 3: Build the plugin entries

For each installed skill, determine its source repo:

**Known harness-kit plugins** (source: `harnessprotocol/harness-kit`):
| Plugin | Description |
|--------|-------------|
| explain | Layered explanations of files, functions, directories, or concepts |
| research | Process any source into a structured, compounding knowledge base |
| lineage | Column-level lineage tracing through SQL, Kafka, Spark, and JDBC |
| orient | Topic-focused session orientation across graph, knowledge, and research |
| capture | Capture session information into a staging file for later reflection |
| review | Code review for a branch, PR, or path — severity labels and cross-file analysis |
| docgen | Generate or update README, API docs, architecture overview, or changelog |
| harness-export | Export your installed plugins to a shareable harness.yaml |
| harness-import | Import a harness.yaml and interactively select plugins to install |
| harness-validate | Validate a harness.yaml file against the Harness Protocol v1 JSON Schema |
| harness-compile | Compile harness.yaml to native config files for all 17 supported targets |
| harness-sync | Sync AI tool configuration across all 17 supported targets |
| open-pr | Pre-flight checks and PR creation: run tests, open a PR, code review, and check CI |
| merge-pr | PR merge workflow: verify CI and review status, sync with base, confirm, squash merge, and clean up |
| pr-sweep | Cross-repo PR sweep: triage all open PRs, run code reviews, merge what's ready, fix quick CI blockers, and report |

For any installed skill **not in this table**, ask the user:
> "I see `[name]` installed but don't recognize it. What `owner/repo` is it from, and what does it do in one sentence?"

---

### Step 4: Preview and write harness.yaml

Show the complete sanitized YAML for review before writing. Verify all sensitive fields are environment references with matching declarations. Omit anything uncertain. Confirm the selected entries and destination before writing or replacing a file.

Write `harness.yaml` to the current directory (or a path the user specifies). Use the **Harness Protocol v1 format**:

```yaml
$schema: https://harnessprotocol.ai/schema/v1/harness.schema.json
version: "1"

# Required profile identity
metadata:
  name: my-harness
  description: My personal harness configuration.

plugins:
  - name: explain
    source: harnessprotocol/harness-kit
    description: Layered explanations of files, functions, directories, or concepts
  # additional plugins follow the same structure
```

**With MCP servers** (include only if user provided them):
```yaml
mcp-servers:
  postgres:
    transport: stdio
    command: uvx
    args:
      - mcp-server-postgres
      - ${DB_CONNECTION_STRING}
```

**With env declarations** (include only if user has env vars):
```yaml
env:
  - name: DB_CONNECTION_STRING
    description: PostgreSQL connection string.
    required: true
    sensitive: true
```

**With instructions** (include only if user wants to bundle CLAUDE.md/AGENT.md content):
```yaml
instructions:
  operational: |
    Your operational instructions here.
  import-mode: merge
```

Rules:
- `version` must be the string `"1"` (quoted), not the integer `1`
- `source` is `owner/repo` — no `marketplace:` key, no `marketplaces:` section
- Only include `mcp-servers`, `env`, `instructions`, and `permissions` sections if the user provided content for them
- If instruction content was collected in Step 2.5, include it as the `instructions:` section
- If MCP servers were collected in Step 2.6, include them as the `mcp-servers:` section (using YAML `transport:` key, not JSON `type:`)
- Every profile requires `metadata.name` and `metadata.description`. If skipped, propose `my-harness` and `Shared harness configuration.` for confirmation in the preview. Never derive defaults from local paths or usernames.
- Use a lowercase kebab-case name (up to 64 characters) and a description of at most 256 characters. Quote user-provided strings as YAML data.
- Do NOT include `harness-export` or `harness-import` in the output unless the user explicitly asks

---

### Step 5: Confirm and suggest next steps

Report the output path and any omitted entries. Suggest `/harness-compile --target <tools>` for local use. Ask the user to review the file again for private names, instructions and credentials before sharing. A local export never authorizes a commit, push or upload.

---

## Common Mistakes

| Mistake | Fix |
|---------|-----|
| Using `version: 1` (integer) | Must be `version: "1"` (string) — this is what distinguishes the protocol format |
| Using `marketplace: harness-kit` | Protocol format uses `source: harnessprotocol/harness-kit` — no `marketplaces:` section |
| Including `harness-export` and `harness-import` in the output | Only include plugins the user actually uses |
| Writing to a path without confirming | Write to `./harness.yaml` by default. If user specified a path in the invocation, use that |
| Adding `mcp-servers:` / `env:` / `instructions:` as empty sections | Only include these sections when the user has actual content to put in them |
| Treating one `AGENTS.md` match as several instruction sources | It's one shared file for the whole AGENTS.md family — extract it once |
| Inventing a project MCP file for Codex, Cline or Goose | None has a project-level MCP file harness-kit writes — don't scan one |
| Reading every MCP file as `mcpServers` | OpenCode, Kilo, Zed, Amp, Grok Build CLI and `.vscode/mcp.json` use their own keys |
