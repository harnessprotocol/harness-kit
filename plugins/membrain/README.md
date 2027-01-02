# membrain

Search and manage a [membrain](https://github.com/siracusa5/membrain) knowledge graph from Claude Code: look up what your agent knows, trace how ideas connect, and add new observations.

## Install

```
/plugin install membrain --marketplace harnessprotocol/harness-kit
```

## Usage

```
/membrain:memory search authentication
/membrain:memory trace "Claude Code"
/membrain:memory add "auth-service" "now uses PKCE"
/membrain:memory status
```

## What it reads, runs and changes

- Type the full name. `/memory` on its own opens Claude Code's built-in command.
- Claude may also start it when you ask it to search or add to memory.
- Works through the membrain MCP server, which you add to your own settings. The plugin does not start it for you.
- `trace` and `status` call the membrain web server on your own machine, at `localhost:3131`.
- `add` and `episode` write to your local knowledge graph.

## Requirements

The `mem` command, installed with Go 1.25 or later. `trace` and `status` also need `mem serve` running.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/research-knowledge/membrain)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/membrain)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
