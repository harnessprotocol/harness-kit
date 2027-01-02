# research

Turn links, papers, repositories, videos and local files into a research library that grows. `/research` saves the original source, then writes or updates one summary per topic, so that new material adds to what you have. `/refresh-research` checks old sources for changes.

## Install

```
/plugin install research --marketplace harnessprotocol/harness-kit
```

## Usage

```
/research https://example.com/article
/research github.com/owner/repo
/refresh-research --audit        # list stale sources, change nothing
```

## What it reads, runs and changes

- Fetches the addresses you give it. GitHub repositories are read through your signed-in `gh` command.
- Writes to `resources/` and `research/` in the current folder.
- Runs a bundled Python script that rebuilds `research/INDEX.md`.

## Requirements

Python 3.10 or later with `pyyaml`. The `gh` CLI is needed only for GitHub sources.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/research-knowledge/research)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/research)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
