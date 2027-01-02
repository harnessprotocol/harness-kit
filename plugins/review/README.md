# review

Get a structured review of a branch, a pull request or a folder. Each finding is marked BLOCKER, WARNING or NIT with a line reference. The review also looks across files for missing tests, changed API contracts and new dependencies, and ends with a clear verdict.

## Install

```
/plugin install review --marketplace harnessprotocol/harness-kit
```

## Usage

```
/review:review                 # this branch against main
/review:review 123             # pull request 123
/review:review src/auth/       # one folder
```

## What it reads, runs and changes

- Type the full name. `/review` on its own runs Claude Code's built-in command.
- Read only. It never edits files or posts comments.
- Reviewing a pull request by number reads it from GitHub through your signed-in `gh` command.

## Requirements

`git`. The `gh` CLI is needed only to review a pull request by number.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/code-quality/review)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/review)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
