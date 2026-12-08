# @harness-kit/index-service

Crawled, scanned and signed index of installable items (plugins, skills, workflows, MCP servers). Four processes share one Postgres database, each under its own database role, plus an operator CLI.

## The API is not an install gate

Consumers (website, desktop app, CLI) must verify the signed record against the pinned key AND check the signed `/api/v1/blocklist` (including `expiresAt`) before installing. `blocked` in API responses is a convenience for display.

## Processes

| Bin | Role | Does |
|---|---|---|
| `crawl` | crawler | Finds items on GitHub and the MCP Registry, stores items, versions, archives and events. |
| `scan` | scanner | Claims queued versions, runs the security scanner, stores scan records. |
| `sign` | signer | Signs version records and the blocklist with a KMS key. The only process that signs. |
| `server` | reader | Read-only HTTP API. No write path, no signing. |
| `admin` | operator | Delist, block, unblock, pause, status. Never signs; the signer re-signs the blocklist on its next run. |
| `migrate` | owner | Applies `migrations/`. |

Run with `pnpm --filter @harness-kit/index-service <crawl|scan|sign|serve|migrate>` (tsx), or build with `pnpm build` and run `dist/<bin>.js`. The admin CLI is `tsx src/bin/admin.ts <command>`.

## Environment per bin

- `migrate`: `DATABASE_URL`.
- `crawl`: `DATABASE_URL`, `GITHUB_TOKEN`, `ARCHIVE_BUCKET`; optional `GITHUB_CALL_BUDGET`, `CRAWL_DEADLINE_MS`.
- `scan`: `DATABASE_URL`, `ARCHIVE_BUCKET`; optional `MAX_JOBS`.
- `sign`: `DATABASE_URL`, `KMS_KEY_VERSION` (full `cryptoKeyVersions` resource name).
- `server`: `DATABASE_URL` (reader role), `SIGNING_KEY_ID` (no default); optional `PORT` (default 8080).
- `admin`: `DATABASE_URL` with an operator's credentials, not a service account.

Nothing here logs a secret, a connection string or a query string.

## Admin commands

```
admin delist <itemId> --reason <text>
admin block <itemId> [--digest <digest>] --reason <text>
admin unblock <itemId> [--digest <digest>] --reason <text>
admin pause crawl|first-party-only on|off
admin status
```

Reasons are 1 to 500 characters; control and format characters are rejected and whitespace is collapsed. Delist hides the item from search and keeps its versions. Events are at-least-once: after a crash, re-running a command completes it and may leave one extra event.

## Tests

Memory only (default, Postgres tests skip):

```
pnpm --filter @harness-kit/index-service test
```

With Postgres:

```
docker run --rm -d --name idx-pg-test -e POSTGRES_PASSWORD=<password> -p 5433:5432 postgres:16
INDEX_TEST_DATABASE_URL=postgres://postgres:<password>@localhost:5433/postgres npx vitest run --no-file-parallelism
docker stop idx-pg-test
```

## API contract

All responses are JSON, `GET`/`HEAD` only, CORS open. Errors are `{ "error": "<code>" }` with `Cache-Control: no-store`.

- `GET /health`
- `GET /api/v1/items?q=&kind=&limit=&offset=` and `GET /api/v1/plugins`: active items with a scan label. `limit` max 100, default 24.
- `GET /api/v1/items/:id`: `{ item, current, blocked, signed, latest, scan }`. `latest` holds the signed record, signature and key id. `blocked` is true when the blocklist has an entry for the item with no digest or with the current digest.
- `GET /api/v1/items/:id/versions`: versions newest first, each with `current` and `blocked`.
- `GET /api/v1/events?since=&limit=`: event log (`new-item`, `new-version`, `delisted`, `blocked`, `unblocked`, `missing`) with `next` cursor.
- `GET /api/v1/blocklist`: the signed blocklist envelope; 503 until one is signed.
- `GET /api/v1/verify?item=&digest=`: `{ match, blocked }` for a listed item and an indexed digest.

When the `firstPartyOnly` flag is on, items and verify are limited to the first-party repo and the ids below it; events and the blocklist are not limited.
