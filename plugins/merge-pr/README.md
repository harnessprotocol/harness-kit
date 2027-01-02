# merge-pr

Land a pull request without surprises. `/merge-pr` checks that CI passes and no review is blocking, confirms that your checkout matches the pull request, then squash merges the exact commit you reviewed.

## Install

```
/plugin install merge-pr --marketplace harnessprotocol/harness-kit
```

## Usage

```
/merge-pr
```

## What it reads, runs and changes

- Asks before it rebases, pushes or merges. Deleting the branch afterwards is optional.
- Runs a bundled Python script, `guard.py`, that checks the repository, branch and commit before each step. If you approve a sync, the script also rebases the branch and force-pushes it with a lease.
- Uses your signed-in `gh` command to talk to GitHub. A merge can start your repository's deployment workflows.

## Requirements

Git 2.38 or later, Python 3 and a signed-in `gh` CLI.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/devops/merge-pr)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/merge-pr)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
