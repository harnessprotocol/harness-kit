# open-pr

Go from finished code to a reviewed pull request. `/open-pr` runs your tests, pushes the branch, opens a pull request with a complete description, reviews the change and checks CI. It never merges.

## Install

```
/plugin install open-pr --marketplace harnessprotocol/harness-kit
```

## Usage

```
/open-pr
```

## What it reads, runs and changes

- Runs the project's own test command, and stops if a test fails.
- Pushes the current branch and opens the pull request with your signed-in `gh` command.
- May commit and push small fixes for review findings or failing lint and format checks.

## Requirements

`git` and a signed-in `gh` CLI. The code review step uses the `review` plugin from the same marketplace.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/devops/open-pr)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/open-pr)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
