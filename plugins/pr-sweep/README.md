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
- After that one confirmation it can merge pull requests, including ones that only Claude has reviewed and ones it has just rebased or fixed, and delete their branches.
- It rebases branches that are behind and force-pushes them with a lease. It also pushes fixes for lint, format, import or typo failures.
- Leaves drafts alone, and reports requested changes instead of resolving them.
- Uses your signed-in `gh` command, with access to every repository that account can reach.

## Requirements

`git` and a signed-in `gh` CLI. Code reviews use the `review` plugin from the same marketplace.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/devops/pr-sweep)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/pr-sweep)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
