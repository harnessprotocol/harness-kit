# capture

Save the facts worth keeping from a conversation. `/capture` writes 3 to 8 short bullets (decisions, technical details, status changes) to a staging file that you or a later process can review.

## Install

```
/plugin install capture --marketplace harnessprotocol/harness-kit
```

## Usage

```
/capture                       # pick out the most important facts
/capture decisions             # decisions only
/capture technical             # technical facts only
/capture SQLite chosen over Postgres for local-first storage
```

## What it reads, runs and changes

- Appends to `scripts/session-staging.md` in the project, or to `~/.claude/session-staging.md` if that file does not exist. It never changes earlier entries.
- Includes an optional script, `scripts/session-end.sh`, that is off until you add it to your own Claude Code settings as a hook. When on, it reads the session transcript, sends up to 30,000 characters of it to Claude through your own `claude` command, and saves the summary and a log under `~/.claude/capture`. It runs at most 3 times an hour and 10 times a day by default, and each run counts towards your Claude usage.
- The skill itself makes no network requests.

## Requirements

None for the skill. The optional script needs `jq` and the `claude` command.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/research-knowledge/capture)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/capture)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
