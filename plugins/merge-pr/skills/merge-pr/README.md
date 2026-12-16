# merge-pr

Merge a ready PR — verify CI, sync with base, confirm, squash merge, and clean up.

## Usage

```
/plugin install merge-pr@harness-kit
```

Then, when a PR is ready to land:

```
/merge-pr
```

Or tell Claude:

> "Merge this PR."
> "Squash merge and clean up."

## What It Does

1. Identifies the open PR on the current branch (or accepts a PR number)
2. Verifies CI is passing and no CHANGES_REQUESTED reviews are outstanding
3. Checks the clean checkout, both origin URLs and the PR branch and commit before any sync
4. Asks separately for permission to rebase and push with an explicit lease if needed
5. Verifies the reviewed commit again and squash merges on approval. Cleanup is opt-in.

## Requirements

Use Git 2.38+, Python 3 and an authenticated GitHub CLI. The helper supports same-repository PRs on github.com with a matching origin. A merge can trigger the repository's deployment workflows.
