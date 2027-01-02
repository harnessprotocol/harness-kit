---
title: Comparator
---

# Comparator

The Comparator is an unfinished experiment for comparing AI harnesses on the same task.
In this build it cannot run a harness, and its judge scores are simulated.

> Comparator lives behind **Settings › Labs** and is off by default. Enable it
> there to add it to the sidebar and the `Cmd+K` command palette.

## Phases

### 1. Setup

Configure which harnesses to compare and define the evaluation task. Available harnesses
are auto-detected on your system. Harnesses marked **ACP** are ACP-compatible agents.
Once full ACP transport is enabled, they exchange structured JSON-RPC events during
execution rather than raw terminal output.

### 2. Execution

Live in-app execution is not available in this build, so the Comparator cannot start
runs. Comparisons saved by an older version can still be opened.

### 3. Results

Shows the file changes of a saved comparison side by side. Panel headers show duration,
exit code and protocol mode.

### 4. Judge

Pick dimensions such as correctness or readability, or add your own. **The scores are
simulated.** No model reads the submissions, and nothing is saved, so do not use them to
choose a harness.

## ACP Compatibility

Harnesses marked **ACP** implement the [Agent Client Protocol](/docs/concepts/agent-client-protocol),
which standardizes the editor↔agent communication layer. ACP-compatible harnesses:

- Are discoverable through the [ACP registry](https://agentclientprotocol.com/overview/agents)
- Support capability negotiation at session start
- Will emit structured session events (plans, tool calls, message chunks, stop reasons) once full ACP transport is enabled

Claude Code is ACP-compatible.
