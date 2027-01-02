# dependabot-sweep

Clear a repository's open Dependabot security alerts in one run. `/dependabot-sweep` reads the alerts, applies the smallest fix for each package ecosystem, checks the result, then opens a pull request and merges it once checks pass.

## Install

```
/plugin install dependabot-sweep --marketplace harnessprotocol/harness-kit
```

## Usage

```
/dependabot-sweep
```

## What it reads, runs and changes

- **It pushes, opens a pull request and merges without asking again.** Running the command is your consent, so it only starts when you type it.
- It stops and asks for a major version bump of a direct dependency, an alert with no patch, or checks that still fail after one fix.
- Changes dependency manifests and lockfiles on a `fix/dependabot-security-alerts` branch.
- Uses your signed-in `gh` command for GitHub, and your package manager contacts its own registry.

## Requirements

`git`, a signed-in `gh` CLI, and the package managers the repository uses.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/devops/dependabot-sweep)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/dependabot-sweep)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
