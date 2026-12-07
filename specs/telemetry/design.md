# Telemetry design

**Spec:** [spec.md](spec.md). **Status:** Approved 2026-12-07.

## Approaches considered

| | A. Own Cloudflare endpoint | B. PostHog | C. Weekly version ping |
|---|---|---|---|
| Data ownership | Full | Vendor | Full |
| Dashboards | Our report script | Built in | Our report script |
| Privacy surface | Smallest we can make it | Vendor SDK, shipped key | Smallest |
| Fit | Repo already deploys `functions/` to Cloudflare Pages | New vendor | Cannot show daily CLI vs desktop activity |

**Chosen: A (John).** The event is a flat record, so exporting to PostHog later is a mapping, not a rewrite.

## Event

```json
{ "v": 1, "id": "<uuid v4>", "app": "cli", "version": "0.2.0", "os": "darwin", "arch": "arm64" }
```

Sent as `POST /t`, at most once per UTC day per install. The server adds the UTC day. Nothing else is stored.

## Client (shared in `packages/core/src/telemetry/`)

- `resolveTelemetry(env, state)` returns `{ enabled, reason }` in this precedence: `DO_NOT_TRACK`, `HARNESS_TELEMETRY`, CI or test or non-release build, stored choice, default on. An opt-out never creates state (AC-8, AC-9).
- State file `~/.harness/telemetry.json`: `{ id, noticeShownAt, enabled?, lastSentDay }`. Written atomically; an unreadable file is treated as absent.
- `buildEvent(app, version)` returns the exact AC-1 object. `os` and `arch` come from `process.platform` and `process.arch`, mapped to the allowed sets.
- `maybeSend()`: resolve, show the notice if due (AC-5), check `lastSentDay`, `fetch` with `AbortSignal.timeout(1500)`, write `lastSentDay` only on a 2xx.
- CLI: a Commander `preAction` hook in `apps/cli/src/index.ts` calls `maybeSend()` unless the command is `telemetry`, help or version; awaited at exit with the 1.5 s cap.
- Desktop: no Rust. The webview keeps its own ID and flags in `localStorage` (the `~/.harness` fs scope does not cover it), sends after first paint, and shows a banner plus a Settings toggle. `import.meta.env.DEV` counts as a non-release build.
- The CLI and the desktop count as two installs on one machine. That is intended; `app` is a dimension.

## Server (`functions/t.ts`)

- Strict parse: exact key set, UUID v4 regex, `^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$` for version (length cap 40), enums for `app`, `os`, `arch`. Body cap 512 bytes.
- `INSERT OR IGNORE INTO active(day, id, app, version, os, arch)` with primary key `(day, id, app)`; respond 204.
- Rate limit per IP in memory, same approach as `feedback.ts`. The IP is never written or logged.
- Retention: rows older than 400 days are deleted. Pages Functions export request handlers only; Cloudflare documents `scheduled()` handlers and Cron Triggers for Workers (https://developers.cloudflare.com/workers/configuration/cron-triggers/), and its own Pages examples run scheduled jobs in a separate Worker (https://developers.cloudflare.com/pages/configuration/api/). So no cron here. `scripts/telemetry-prune.mjs` runs the delete through `wrangler d1 execute --remote`; John runs it monthly, or wires a separate Worker cron later.
- `functions/migrations/0001_active.sql` creates the table. John creates the D1 database and the `TELEMETRY_DB` binding.

## Report

`scripts/telemetry-report.mjs` runs `wrangler d1 execute --remote` with fixed read-only SQL and prints DAU, WAU, MAU, version share and the app split. It uses John's own wrangler login; the repo reads and stores no token.

## Docs and contract

- A website page "Telemetry" lists the fields, opt-outs, retention and what is never collected.
- A contract test imports the builder and the server validator, checks they agree on fields and enums, and checks each published field name appears in the docs page.

## Risks

- Trust: opt-out collection in an open-source tool draws scrutiny. Mitigation: one event, published, no IP, easy off, off in CI.
- Desktop and CLI cannot be linked to one person. Accepted.
- Pages Functions may lack cron. Handled in the plan's first task.

## Out of scope for v1

Command, surface or feature usage; crash reports; country or region; a deletion endpoint; any dashboard UI beyond the report script.
