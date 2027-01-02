# harness-share

Keep one AI coding setup and use it everywhere. Describe your plugins, MCP servers, instructions and permissions in a `harness.yaml` file, then turn it into native configuration for 17 tools, including Claude Code, GitHub Copilot, Codex, Gemini CLI and Grok Build.

## Install

```
/plugin install harness-share --marketplace harnessprotocol/harness-kit
```

## Usage

```
/harness-setup        # guided first run
/harness-export       # write harness.yaml from what you have installed
/harness-import       # choose plugins from a shared harness.yaml
/harness-compile      # write each tool's native files
/harness-sync         # find and fix differences between tools
/harness-validate     # check a harness.yaml against the schema
```

## What it reads, runs and changes

- Writes configuration files in your project, such as `CLAUDE.md`, `AGENTS.md` and `.mcp.json`. `/harness-compile --dry-run` shows the output without writing it.
- Can change tool permissions in `.claude/settings.json` and OpenCode's configuration.
- Reads installed skills in your project and home folder, such as `~/.claude/skills`, and copies skills into other tools' folders.
- `/harness-export` reads MCP server names only. Its helper script discards the configuration values.
- `/harness-sync` reads full MCP server settings. It can show them in the conversation and copy them into `harness.yaml`, so move any credentials written there into environment variables first.
- `/harness-import` prints the install commands for you to run. It can also write MCP configuration, instructions and skills for your other tools.
- `/harness-validate` installs `jsonschema` and `pyyaml` from PyPI in a temporary folder and downloads the schema from GitHub.
- `/harness-setup` asks before it installs the `@harnessprotocol/cli` package from npm.

## Requirements

Python 3 for export and validation. Node 24 or later for `/harness-setup`.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/productivity/harness-share)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/harness-share)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
