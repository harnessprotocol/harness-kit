<div align="center">

<img src="website/app/icon.svg" alt="harness-kit" width="88" height="88">

# harness-kit

**One setup for every AI coding tool.**

See the MCP servers, skills and instructions each tool on your machine has, copy what one is missing, and keep them all in step from one `harness.yaml`.

[![Release](https://img.shields.io/github/v/release/harnessprotocol/harness-kit?style=flat-square)](https://github.com/harnessprotocol/harness-kit/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/harnessprotocol/harness-kit/total?style=flat-square)](https://github.com/harnessprotocol/harness-kit/releases)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue?style=flat-square)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Node%2024%2B-lightgrey?style=flat-square)](#-getting-started)

[Why](#why) · [Features](#features) · [Install](#-getting-started) · [Roadmap](#roadmap)

[![The desktop app with sample data: the Machine grid, copying an MCP server from Claude Code to Grok Build, fixing drift against harness.yaml, then the profile editor and plugin marketplace](docs/media/demo.gif)](docs/media/demo.mp4)

<sub>Sample data on a demo machine. Click for the MP4.</sub>

</div>

## Why

Every AI coding tool keeps its MCP servers, skills, instructions and permissions in its own files and format. Set one up and the next tool starts from nothing, and the copies drift apart.

**harness-kit reads them all, shows what differs, and writes one setup back to each tool in its own format.**

<p align="center">
  <img src="docs/media/readme/machine.png" alt="The Machine grid: one row per MCP server, skill and instruction file, one column per tool, with gaps and differences marked (sample data)" width="100%">
</p>

## Supported tools

<div align="center">

| Tool | Instructions | Skills | MCP servers | Permissions | Plugins |
|:-----|:------------:|:------:|:-----------:|:-----------:|:-------:|
| Claude Code | ✓ | ✓ | ✓ | ✓ | ✓ |
| Grok Build <sub>(formerly Cursor)</sub> | ✓ | ✓ | ✓ | — | — |
| GitHub Copilot <sub>(VS Code)</sub> | ✓ | ✓ | ✓ | — | — |
| OpenAI Codex | ✓ | ✓ | — | — | — |
| OpenCode | ✓ | ✓ | ✓ | ✓ | — |
| Devin <sub>(formerly Windsurf)</sub> | ✓ | ✓ | ✓ | — | — |
| Gemini CLI | ✓ | ✓ | ✓ | — | — |
| Junie | ✓ | ✓ | ✓ | — | — |
| Grok Build CLI | ✓ | ✓ | ✓ | — | — |
| Antigravity | ✓ | ✓ | ✓ | — | — |
| Zed | ✓ | ✓ | ✓ | — | — |
| Cline | ✓ | ✓ | — | — | — |
| Goose | ✓ | ✓ | — | — | — |
| Kilo Code | ✓ | ✓ | ✓ | — | — |
| Kiro | ✓ | ✓ | ✓ | — | — |
| Qwen Code | ✓ | ✓ | ✓ | — | — |
| Amp | ✓ | ✓ | ✓ | — | — |

</div>

<sub>Each cell is what `harness compile` writes into a project. A **—** means:<br>
**MCP servers:** the tool reads MCP servers only from its global config, so a project compile skips them.<br>
**Permissions:** the allow and deny rules go into the tool's instruction file as text, which the tool does not enforce.<br>
**Plugins:** the plugin's skills are written as skill files instead (see Skills).<br>
Qwen Code reads `QWEN.md` by default; set `context.fileName` to include `AGENTS.md`. Hooks and subagents are not compiled for any tool yet.</sub>

## Features

### 🔍 See it all

**Every server, skill, plugin and instruction file on your machine, in one grid.**

- One column per tool, one row per resource, grouped by kind.
- Gaps and differences are marked in each cell and counted at the top.
- Click a cell to see where each copy lives and how the copies differ, field by field.
- Tools you don't have stay hidden until you choose **Show all**.

<p align="center"><img src="docs/media/readme/differs.png" alt="A drawer listing where the github MCP server lives in four tools and the argument that differs between them (sample data)" width="100%"></p>

### ➕ Copy what's missing

**Fill a gap from a tool that already has it.**

- Pick the source and target tool in the drawer.
- See the exact `harness-kit sync` command before anything is written.
- Apply it from the app, or copy the command or a prompt to run it yourself.
- Files in your home folder are backed up to `~/.harness/backups/` first.

<p align="center"><img src="docs/media/readme/copy.png" alt="Copying the postgres MCP server from Claude Code to Grok Build, with the sync command shown before applying (sample data)" width="100%"></p>

### 📄 One file to 17 tools

**Write your setup once in `harness.yaml` and compile it into each tool's native files.**

- Instructions, skills, MCP servers and permissions, mapped per tool as in the table above.
- Edit the YAML or the form beside it. The editor shows whether the file is valid.
- With no project open, the app uses your personal `~/.harness/harness.yaml`. Open a project to use its committed `harness.yaml` as the team baseline. CLI commands read `harness.yaml` in the current folder.
- Tools that share a file, such as `AGENTS.md` or `.mcp.json`, get one merged write.

<p align="center"><img src="docs/media/readme/profile.png" alt="The Profile editor: harness.yaml on the left and a validated form on the right (sample data)" width="100%"></p>

### 🩺 Drift and CI

**Check managed instructions, skill files, project MCP servers and supported native permission settings for drift.**

- The Drift view shows a diff and a fix for each file.
- **Fix all** previews every change before it writes.
- `harness check` exits 1 on drift. The GitHub Action lists checked, skipped and unsupported entries separately. A clean check only covers the entries checked.

<p align="center"><img src="docs/media/readme/drift.png" alt="The Drift view: AGENTS.md and CLAUDE.md each with a diff against harness.yaml and a Fix button (sample data)" width="100%"></p>

### 🚚 Port a setup

**Capture the config you already have and apply it to another tool or machine.**

- `capture` reads your current native config into `harness.yaml`.
- `apply` previews by default. Resolve conflicting edits before writing. Review warnings for settings that need manual setup.
- `rollback` restores the state before the last apply.

<!-- TODO(media): add a short terminal clip of capture, apply and rollback. Not recorded yet. -->

```bash
harness-kit capture --scope project
harness-kit capture --scope project --yes
harness-kit apply harness.yaml --target codex
harness-kit apply harness.yaml --target codex --yes
harness-kit check harness.yaml --target codex
harness-kit rollback --yes
```

### 🔌 Plugins

**17 plugins for Claude Code, browsed and installed from the app or the CLI.**

- Each plugin shows its security scan, version, license and related plugins.
- Install to Claude Code from the app, or copy the `/plugin install` command.
- Plugins are markdown and JSON. Nothing runs on install.

<p align="center"><img src="docs/media/readme/marketplace.png" alt="The plugin marketplace with the explain plugin open, showing its security scan and install options (sample data)" width="100%"></p>

## 📦 Getting Started

<div align="center">

[![Download latest release](https://img.shields.io/github/v/release/harnessprotocol/harness-kit?style=for-the-badge&label=Download%20latest%20release&color=0f7a45)](https://github.com/harnessprotocol/harness-kit/releases/latest)

</div>

| Platform | Desktop app | CLI |
|:---------|:------------|:----|
| macOS, Apple silicon | `HarnessKit-v<version>-darwin-arm64.dmg` | `harness-kit-v<version>-darwin-arm64.tar.gz` |
| macOS, Intel | not available | `harness-kit-v<version>-darwin-x64.tar.gz` |
| Linux, x64 | `HarnessKit-v<version>-linux-x64.AppImage`<br>`HarnessKit-v<version>-linux-x64.deb` | `harness-kit-v<version>-linux-x64.tar.gz` |
| Linux, arm64 | `HarnessKit-v<version>-linux-arm64.AppImage`<br>`HarnessKit-v<version>-linux-arm64.deb` | `harness-kit-v<version>-linux-arm64.tar.gz` |
| Any OS with Node.js 24+ | not available | `npm install -g @harnessprotocol/cli` |

Each release also has a `SHA256SUMS` file.

**Try it first** (Node.js 24+). It scans your tools and shows what each holds, and writes nothing until you say yes:

```bash
npx @harnessprotocol/cli
```

**macOS**:

```bash
brew tap harnessprotocol/tap
brew install --cask harness-kit   # desktop app, Apple silicon
brew install harness-kit          # CLI
```

**Linux**: download the `.AppImage` or `.deb` for your CPU from the [latest release](https://github.com/harnessprotocol/harness-kit/releases/latest), then install the CLI:

```bash
curl -fsSL https://raw.githubusercontent.com/harnessprotocol/harness-kit/main/install-cli.sh | sh
```

The script works on macOS too. It picks the build for your OS and CPU, checks it against `SHA256SUMS`, and installs to `~/.local/bin` (set `HARNESS_KIT_INSTALL_DIR` to change it). Homebrew on Linux also works: `brew install harnessprotocol/tap/harness-kit`.

**Any OS** (npm, needs Node.js 24+):

```bash
npm install -g @harnessprotocol/cli
```

The CLI installs as both `harness-kit` and `harness`.

<details>
<summary>Manual install</summary>

Download from the [latest release](https://github.com/harnessprotocol/harness-kit/releases/latest):

- **macOS app:** open the `.dmg` and drag **Harness Kit.app** to `/Applications`.
- **Linux app:** run `sudo apt install ./HarnessKit-v<version>-linux-<cpu>.deb`, or make the `.AppImage` executable (`chmod +x`) and run it.
- **CLI:** unpack the `.tar.gz` and put the `harness-kit` binary on your `PATH`. It bundles its own Node.js.
</details>

<details>
<summary>Nightly builds</summary>

Built from the tip of `main` every day at midnight UTC. They may be unstable.

```bash
brew tap harnessprotocol/tap
brew install harnessprotocol/tap/harness-kit-nightly          # CLI, installs as harness-kit-nightly
brew install --cask harnessprotocol/tap/'harness-kit@nightly' # desktop app, Apple silicon
```

Or install the nightly CLI with the script on macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/harnessprotocol/harness-kit/main/install-cli.sh | HARNESS_KIT_VERSION=nightly sh
```
</details>

## Plugins

Add the marketplace in Claude Code, then install a plugin:

```
/plugin marketplace add harnessprotocol/harness-kit
/plugin install explain@harness-kit
```

`explain` has no dependencies and works in any codebase:

```
/explain src/auth/middleware.ts       # a file
/explain the payment processing flow  # a concept
/explain src/services/                # a directory
```

It returns a summary, the key parts, how they connect, gotchas, and where to start a change.

| Plugin | What it does | Try it |
|--------|-------------|--------|
| [`explain`](plugins/explain/skills/explain/README.md) | Layered explanations of files, functions, directories or concepts | `/explain src/auth/` |
| [`research`](plugins/research/skills/research/README.md) | Turn any source into a structured knowledge base that grows | `/research https://...` |
| [`review`](plugins/review/skills/review/README.md) | Code review with severity labels and cross-file analysis | `/review:review` |
| [`lineage`](plugins/lineage/skills/lineage/README.md) | Column-level data lineage through SQL, Kafka, Spark and JDBC | `/lineage orders.amount` |
| [`rubber-ducky`](plugins/rubber-ducky/skills/rubber-ducky/README.md) | A second opinion from another model on your plans and code | `/rubber-ducky` |

[Browse all 17 plugins](.claude-plugin/marketplace.json) or run `/plugin` in Claude Code and open the Discover tab.

| Command | What it does |
|---------|-------------|
| `/harness-export` | Write `harness.yaml` from your current setup |
| `/harness-import harness.yaml` | Pick what to install from a `harness.yaml` |
| `/harness-setup` | Set up harness-kit with the CLI, with a preview before each write |
| `/harness-compile` | Compile to native config for all 17 tools |
| `/harness-sync` | Keep tool configs aligned |
| `/harness-validate` | Validate a Harness Protocol profile |

<details>
<summary>Community plugin</summary>

| Plugin | Author | What it does |
|--------|--------|-------------|
| [`superpowers`](https://github.com/obra/superpowers) | [Jesse Vincent](https://github.com/obra) | TDD, systematic debugging, brainstorming before coding, subagent delegation, git worktree isolation |

```
/plugin marketplace add obra/superpowers-marketplace
/plugin install superpowers@superpowers-marketplace
```
</details>

<details>
<summary>Install skills without the marketplace</summary>

If your Claude Code build has no plugin marketplace, this script downloads the skill files to `~/.claude/skills/` over HTTPS. Scripts, hooks and agents need the marketplace install.

```bash
curl -fsSL https://raw.githubusercontent.com/harnessprotocol/harness-kit/main/install.sh | bash
```
</details>

## CLI

```bash
harness-kit capture --scope project --yes           # write the Kit profile after preview
harness-kit capture --portable                      # preview a v1 export and omitted vendor blocks
harness-kit capture --portable --yes                # write harness.portable.yaml
harness-kit reconcile harness.yaml --target all --json
harness-kit apply harness.yaml --target codex --yes
harness-kit rollback --yes

harness-kit skills discover                         # find repository-local skills
harness-kit skills promote ./skills/review --mode reference --yes
harness-kit skills promote ./skills/review --mode capsule --scope personal --yes
```

`promote` either pins a skill's existing `owner/repo/path` source or packs its files into a content-addressed capsule.

Organization rollout (`harness-kit auth login`, `harness-kit org rollout-sync`) is a release preview. Enrolled devices get staged updates: optional ones stay in preview, while a policy-mandated one applies, checks the result, and restores the prior state on failure.

<details>
<summary>Shell fallback (no Claude Code or Node.js)</summary>

```bash
curl -fsSL https://raw.githubusercontent.com/harnessprotocol/harness-kit/main/harness-restore.sh | bash -s -- harness.yaml
```

See [`harness.yaml.example`](harness.yaml.example) for the format. New captures use the extended Harness Kit 2.1 format. For other Protocol implementations, use `capture --portable`. It exports the existing project `harness.yaml` or captures native files when there is no profile. Review the omitted vendor blocks before writing. Both formats work in Kit.
</details>

## Use in CI

Fail a pull request when compiled config files no longer match `harness.yaml`:

```yaml
name: Harness
on: [pull_request]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: harnessprotocol/harness-kit@v0.21.1
        with:
          target: claude-code,grok-build,agents-md
          cli-version: "0.21.1"
```

The step exits 1 on drift and writes a table of the drifted files to the job summary. Run `harness compile` locally and commit the result to fix it.

| Input | Default | Meaning |
|-------|---------|---------|
| `command` | `check` | `check` compares compiled files with `harness.yaml`. `status` reports drift across detected tools. |
| `harness-file` | `harness.yaml` | Path to the profile (`check`). |
| `target` | all | Comma-separated targets (`check`). |
| `baseline` | none | Team baseline `harness.yaml` in the checkout (`status`). |
| `cli-version` | the release version (`0.13.1` in v0.21.1 and earlier) | npm version or dist-tag of the `@harnessprotocol/cli` npm package, for example `latest`. |

## 🔒 Security and privacy

- **Local by default.** harness-kit does not upload your files. An enrolled organization may receive a redacted inventory of assignments, digests, target state and drift. Raw files, prompts, skill bodies, secret values and environment contents stay on the device.
- **Local state stays local.** Reconciliation bases, ownership fingerprints, backups and rollback manifests live in a self-ignoring `.harness/` directory.
- **Secrets stay out of config.** Plugins declare the environment variables they need (`requires.env` in `plugin.json`). Values live in your shell profile, direnv or a secrets manager. harness-kit does not store, send or log secret values.
- **Plain text.** Plugins are markdown and JSON, with no binaries, background processes or network calls on install. Scripts run when you invoke a skill. Two plugins, `capture` and `iterm-notify`, also add hooks that run on their own; their READMEs say what they do.
- **Previews before writes.** Copies, compiles and drift fixes show what will change first. The desktop app has no shell access.
- **Permissions you control.** Tool-level allow, deny and ask, path-level write limits and network host allowlists, per project. Security presets list any deny rule they would remove.
- **Audit log.** Permission changes, secret access and preset applications are logged with timestamps.

See the [secrets management guide](website/content/docs/guides/secrets-management.md) for 1Password, direnv, Google Secret Manager and CI.

## Docs

- [FAQ](https://harnesskit.ai/docs/faq)
- [Plugins vs. skills](docs/plugins-vs-skills.md): why everything ships as a plugin
- [Claude conventions](docs/claude-md-conventions.md): organizing `CLAUDE.md`, `AGENT.md` and `SOUL.md`
- [Understanding agents](https://harnessprotocol.ai/docs/concepts/agents)
- [Harness Protocol spec](https://harnessprotocol.ai): the full per-tool mapping

## Roadmap

- Extend the [marketplace](https://harnesskit.ai/marketplace) command to install plugins alongside signed skills.
- More tools, plus hooks and subagents in the compiler.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for plugin guidelines, skill conventions and the PR process. To run the desktop app locally, use `pnpm dev:desktop`. Its design rules are in [`apps/desktop/DESIGN.md`](apps/desktop/DESIGN.md).

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

Questions: [contact@harnesskit.ai](mailto:contact@harnesskit.ai). Security reports: [security@harnesskit.ai](mailto:security@harnesskit.ai) (see [SECURITY.md](SECURITY.md)).

## License

[Apache 2.0](LICENSE)
