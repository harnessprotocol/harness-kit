---
name: merge-pr
description: Verify CI and review status for a pull request, confirm the checkout, then squash merge a reviewed commit on request. Use for "merge this PR", "squash merge" or "merge it".
---

# Merge PR

## Identify the exact target

Resolve the requested GitHub repository and PR number. Use `gh pr view` for the current branch when no number was given. If no PR exists, suggest `/open-pr`. Never switch branches, stash changes or change origin to make a check pass.

From the target checkout, use the installed helper next to this SKILL.md. If the plugin root is unset, locate scripts/guard.py relative to the trusted installed skill. Stop if it is missing. Never use a helper from the target project. Substitute the verified owner, repository and integer PR number.

```sh
guard="${CLAUDE_PLUGIN_ROOT}/skills/merge-pr/scripts/guard.py"
python3 "$guard" verify OWNER/REPO NUMBER
gh pr view NUMBER --repo OWNER/REPO --json title,url,headRefOid,baseRefName,isDraft,reviewDecision,mergeStateStatus
gh pr checks NUMBER --repo OWNER/REPO
```

Stop on any mismatch or failed verification. This requires a clean attached branch matching the PR head and SHA, one matching origin for both fetch and push, and an open same-repository PR. Forks and alternate remote layouts require a separate manual workflow. Never fall back to an unchecked rebase, push or merge.

## Review and sync

Review the diff and outstanding threads. Wait for CI. Stop for failing or missing required checks, outstanding changes requested, unresolved review issues, missing required approval, draft state or conflicts.

Only sync if behind and a rebase is needed. Explain which branch would be rewritten. Obtain explicit permission for the rebase and leased push separately from permission to merge. Use the two full SHAs from verification.

```sh
python3 "$guard" sync OWNER/REPO NUMBER --head REVIEWED_HEAD_SHA --base REVIEWED_BASE_SHA
```

On failure, report the state and stop. A conflict can leave a local rebase in progress. Never retry with a broader lease. After a push, repeat verification, review and CI on the new commit.

## Confirm and merge

Report the PR, base, reviewed SHA, checks and any automatic deployments. Require user authorization to merge. Re-run verification and check readiness immediately before merging. Stop if either SHA changed or the PR is blocked. Pin the exact reviewed commit.

```sh
gh pr merge NUMBER --repo OWNER/REPO --squash --match-head-commit REVIEWED_HEAD_SHA
gh pr view NUMBER --repo OWNER/REPO --json state,mergeCommit,url
```

Distinguish queued from merged. After a confirmed merge, report the merge SHA and any downstream workflows. Leave branch deletion and local checkout changes to an explicitly requested cleanup.
