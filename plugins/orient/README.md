# orient

Pick up a topic where you left off. `/orient` searches your knowledge graph, notes, journal and research index for one subject and returns a short briefing, so you do not load everything at the start of a session.

## Install

```
/plugin install orient --marketplace harnessprotocol/harness-kit
```

## Usage

```
/orient data engineering
/orient recent evidence
/orient the streaming migration project
```

## What it reads, runs and changes

- Read only. The briefing goes to the conversation.
- Looks in `knowledge/` and `research/` in your project, and skips any that do not exist.
- Searches the MCP Memory Server if you have connected one. It makes no other requests.

## Requirements

None. The MCP Memory Server is optional.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/research-knowledge/orient)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/orient)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
