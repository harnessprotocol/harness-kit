# pr-sweep

Clear your pull request backlog in one pass. `/pr-sweep` finds every open pull request you wrote, in all repositories, sorts them by what each one needs, and acts on the list after you confirm it.

## Install

```
/plugin install pr-sweep --marketplace harnessprotocol/harness-kit
```

## Usage

```
/pr-sweep
```

## What it reads, runs and changes

- Shows the full list and waits for your confirmation before it changes anything.
- After you confirm, it can merge ready pull requests, delete their branches, rebase branches that are behind, and push fixes for lint or format failures.
- Leaves drafts alone, and reports requested changes instead of resolving them.
- Uses your signed-in `gh` command, with access to every repository that account can reach.

## Requirements

`git` and a signed-in `gh` CLI. Code reviews use the `review` plugin from the same marketplace.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/devops/pr-sweep)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/pr-sweep)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
