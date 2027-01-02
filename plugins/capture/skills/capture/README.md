# Capture Plugin

A Claude Code plugin for capturing session information into a staging file mid-conversation. Pairs with the automated `session-end.sh` hook for hands-off capture at session end.

## What It Does

When you invoke `/capture`, the skill:

1. Parses your argument to determine what to capture
2. Resolves the staging file (`scripts/session-staging.md` → `~/.claude/session-staging.md`)
3. Appends a timestamped entry with a `<!-- source: manual -->` marker
4. Confirms exactly what was staged

## Usage

### Auto-extract (no argument)

```
/capture
```

Scans the conversation and extracts 3-8 most important facts — decisions, technical details, status changes, new entities.

### Stage specific facts

```
/capture SQLite chosen over Postgres for local-first storage
/capture harness-kit domain purchased at harnesskit.ai, 3-year registration
```

Stages the facts you provide, formatted as clean bullets.

### Filter to decisions only

```
/capture decisions
```

Extracts only explicit decisions made this session — architectural choices, plans confirmed, approaches selected.

### Filter to technical facts only

```
/capture technical
```

Extracts only technical facts — implementation details, file paths, APIs, schemas, commands.

## Components

| Component | Purpose |
|-----------|---------|
| `/capture` skill | Manual, on-demand staging from within a conversation |
| `session-end.sh` | Optional hook that runs a reflection prompt when a session ends |

## Setup

### Turn on automatic capture

Automatic capture is off by default, because it sends part of each conversation to Claude and counts towards your usage. To turn it on, add this to `~/.claude/settings.json`:

```json
{
  "env": { "HARNESS_CAPTURE_AUTO": "1" }
}
```

If you wired `session-end.sh` by hand for an earlier version, remove that hook first, or sessions are captured twice.

The hook reads the session transcript, runs a reflection prompt via `claude -p`, and writes a staging file to `~/.claude/capture/staging/<session-id>.md`. See `scripts/session-reflection-prompt.md` for the prompt — replace it with your own to customize what gets extracted.

See `scripts/session-end.sh` for configurable environment variables (`HARNESS_CAPTURE_DIR`, `HARNESS_CAPTURE_CWD_FILTER`, etc.).

## Staging File Format

`/capture` appends to `session-staging.md` in this format. Automatic capture writes one file per session, in the format its reflection prompt sets.

```markdown
# Session Staging

Facts staged here are consumed by the daily reflection and written to the knowledge graph.

## 2026-03-08 14:32
<!-- source: manual -->
- SQLite chosen over Postgres for local-first storage
- harness-kit domain purchased at harnesskit.ai
```

## Pipeline

```
Manual /capture    ──▶  session-staging.md  ──┐
                                              ├──▶  your review or reflection  ──▶  knowledge graph
Automatic capture  ──▶  capture/staging/    ──┘
```

The two go to separate files, so a fact can appear in both.

## Design Notes

### Why manual staging?

Automatic capture summarizes at session end — useful, but it misses nuance. You might know mid-session that a particular decision is worth capturing precisely. `/capture decisions` or `/capture specific text` lets you control what gets remembered while the context is fresh.

### Why two sources?

Automatic capture catches what you forget to save. Manual capture records the important things in your own words.

### Why append-only?

The staging file is a write-ahead log — entries accumulate until the reflection runs. Modifying existing entries would corrupt the audit trail.
