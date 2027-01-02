# stats

See how you use Claude Code. The skill builds an interactive dashboard of tokens, sessions, models, projects and active hours from the data already on your computer, and opens it in your browser.

## Install

```
/plugin install stats --marketplace harnessprotocol/harness-kit
```

## Usage

```
/stats:stats                   # last 14 days
/stats:stats last month
/stats:stats Mar 1 to Mar 10
```

## What it reads, runs and changes

- Type the full name. `/stats` on its own opens Claude Code's built-in command.
- Runs a bundled Python script that reads usage data, command history and session transcripts in `~/.claude`.
- Writes one private HTML file with project names, model names, dates and counts. It leaves out message text, full paths and session IDs.
- Makes no network requests. The chart library is included. Delete the file when you no longer need it.

## Requirements

Python 3.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/productivity/stats)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/stats)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
