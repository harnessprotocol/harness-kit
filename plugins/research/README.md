# research

Turn links, papers, repositories, videos and local files into a research library that grows. `/research` saves a copy of what it fetched, then writes or updates one summary per topic, so that new material adds to what you have. `/refresh-research` checks old sources for changes and, after you confirm, updates the summaries.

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

- Fetches the addresses you give it. `/refresh-research` fetches the addresses saved in your research files again, and for documentation it may ask the Context7 service first if you have connected it.
- For a web page, the saved copy is an extract made by Claude's fetch tool, not the exact page. For a video, it is the description and any transcript. GitHub repositories are read through your signed-in `gh` command.
- Writes to `resources/` and `research/` in the current folder.
- Runs a bundled Python script that rebuilds `research/INDEX.md`.

## Requirements

Python 3.10 or later with `pyyaml`. The `gh` CLI is needed only for GitHub sources.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/research-knowledge/research)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/research)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
