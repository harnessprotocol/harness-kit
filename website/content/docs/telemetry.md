---
title: Telemetry
description: What harness-kit sends, when, and how to turn it off.
---

# Telemetry

harness-kit sends one anonymous event per day. It tells the maintainers how many installs are active and which versions, operating systems and architectures are in use, so support and releases can follow real usage. Nothing else is sent.

## What is sent

One JSON event with six fields.

| Field | Meaning | Allowed values |
|---|---|---|
| `v` | Event format version | `1` |
| `id` | Random install ID, generated on your machine | A UUID v4 |
| `app` | Which app sent it | `cli` or `desktop` |
| `version` | App version | A semantic version, at most 40 characters |
| `os` | Operating system | `darwin`, `linux`, `win32` or `other` |
| `arch` | CPU architecture | `x64`, `arm64` or `other` |

The server rejects any event with an extra field, a missing field or a value outside this table.

The server stores one row per install, app and UTC day: the day, `id`, `app`, `version`, `os` and `arch`. Your IP address is read in memory only to rate limit requests. harness-kit's code does not store or log it.

## What is never collected

- File paths
- Usernames
- Hostnames
- Harness or config contents
- MCP server names
- Environment variable values
- Command arguments
- Plugin names
- Repo names
- Error text
- IP addresses (not stored)

## When it is sent

- At most once per UTC day, per install.
- Only after the first-run notice has been shown. The CLI prints the notice to stderr. The desktop app shows a banner.
- The CLI never sends in CI or test runs, and neither app sends in dev builds. The desktop app cannot read environment variables, so it has no CI check.
- The `harness-kit telemetry` commands do not send anything.
- The first event is sent on the next run or launch after the notice, not on the one that shows it.
- A failed send is dropped. It does not block the command for more than a moment, and it is not retried until the next UTC day.

The CLI notice reads:

```text
harness-kit sends one anonymous event per day: v, id, app, version, os, arch. Turn it off with DO_NOT_TRACK=1 or `harness-kit telemetry off`. Details: https://harnesskit.ai/docs/telemetry
```

## Turn it off

CLI, any one of these:

- Set `DO_NOT_TRACK=1` or `DO_NOT_TRACK=true`.
- Set `HARNESS_TELEMETRY=0`, `HARNESS_TELEMETRY=false` or `HARNESS_TELEMETRY=off`.
- Run `harness-kit telemetry off`.

Desktop app, either one:

- Choose Turn off on the first-launch banner.
- Switch off Anonymous usage data in Settings.

The desktop app cannot read environment variables, so `DO_NOT_TRACK` and `HARNESS_TELEMETRY` apply to the CLI only. The CLI and the desktop app keep separate choices. Turning one off does not turn the other off.

An environment opt-out stops the CLI before it reads or writes any state, so no install ID is created.

## CLI commands

```bash
harness-kit telemetry status   # on or off, why, install ID, fields sent
harness-kit telemetry on       # turn on
harness-kit telemetry off      # turn off
harness-kit telemetry reset    # new install ID, keep the on or off choice
```

## Install IDs

The CLI and the desktop app each generate their own ID, so they count as separate installs. The CLI keeps its state in `~/.harness/telemetry.json`. The desktop app keeps its state in the app's local storage. The ID is not linked to you, your account or any other install.

## Retention

Rows older than 400 days are deleted. Pages Functions cannot run a scheduled job; a separate Worker could. For now deletion is a script the maintainer runs by hand, about once a month: `scripts/telemetry-prune.mjs`. Between runs, rows can stay somewhat longer than 400 days.

## The website and the marketplace index

This is separate from the daily event above, and the opt-outs above do not change it.

- **harnesskit.ai** uses Cloudflare Web Analytics, which sets no cookies and does not track you across sites. It counts page views, referrers and countries.
- **The marketplace index** (the API behind harnesskit.ai/marketplace and `harness-kit add`) keeps its request logs: the time, URL (including search text), user agent, referrer, status and your IP address. They are kept for 60 days. Each day they are rolled up into counts per day, action, item and search text, with no IP addresses, and the counts are kept.
- `harness-kit add` tells the index it is the CLI by sending the user agent `harness-kit-cli`, so the report can count version requests. These requests happen before confirmation. A visitor may cancel, a verification may fail, or one command may request several items. The report cannot confirm a completed installation.
- From the next desktop release, **Check for updates** on the Machine page asks the index about each skill with a source on record, so those sources, including the names of any private repositories, appear in the same logs. The app asks only after you select it. **Show changes** also downloads files from GitHub.
- From the next desktop release, **Add** and **Check for new skills** on the Skill sources page download the repositories you listed from their own hosts. Nothing about them is sent to us.

## Where the code lives

- `packages/core/src/telemetry/` builds and validates the event and decides whether telemetry may send.
- `apps/cli/src/commands/telemetry.ts` sends from the CLI and implements the `telemetry` command.
- `apps/desktop/src/lib/telemetry.ts` sends from the desktop app. The banner is `apps/desktop/src/components/TelemetryBanner.tsx`.
- `functions/t.ts` receives events and stores them.
- `scripts/telemetry-report.mjs` and `scripts/telemetry-prune.mjs` read and prune the stored rows.
- `scripts/marketplace-report.mjs` reads the marketplace index usage counts.
