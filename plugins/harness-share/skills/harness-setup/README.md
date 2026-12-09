# harness-setup

Walks a coding agent through setting up harness-kit with its CLI: install, detect, import, compile, and drift checks.

## Usage

```
/harness-setup
```

## What it does

1. Installs `@harnessprotocol/cli` if it is missing (Node 24+)
2. Runs `harness-kit detect`
3. Previews `harness-kit import`, then writes `harness.yaml`
4. Previews `harness-kit compile`, then writes each tool's native files
5. Checks drift with `check`, `status`, and `sync`

It asks before anything is installed or written, and filters CLI output that could contain credentials.
