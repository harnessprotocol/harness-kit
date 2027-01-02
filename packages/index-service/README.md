# @harness-kit/index-service

Crawled, scanned and signed index of installable items (plugins, skills, workflows, MCP servers). Four processes share one Postgres database, each under its own database role (`index_crawler`, `index_scanner`, `index_signer`, `index_reader`, created by `migrations/`), plus an operator CLI that has no dedicated role.

## The API is not an install gate

Consumers (website, desktop app, CLI) must verify the signed record against the pinned key AND check the signed `/api/v1/blocklist` (including `expiresAt`) before installing. `blocked` in API responses is a convenience for display.

## Processes

| Bin | Role | Does |
|---|---|---|
| `crawl` | `index_crawler` | Finds items on GitHub and the MCP Registry, stores items, versions, archives and events. |
| `scan` | `index_scanner` | Claims queued versions, runs the security scanner, stores scan records. |
| `sign` | `index_signer` | Signs version records and the blocklist with a KMS key. The only process that signs. |
| `server` | `index_reader` | Read-only HTTP API. No write path, no signing. |
| `admin` | operator credentials (no dedicated role) | Delist, block, unblock, pause, status. Never signs; the signer re-signs the blocklist on its next run. |
| `migrate` | owner | Applies `migrations/`. |

Run with `pnpm --filter @harness-kit/index-service <crawl|scan|sign|serve|migrate>` (tsx), or build with `pnpm build` and run `dist/<bin>.js`. The admin CLI is `tsx src/bin/admin.ts <command>`.

## Environment per bin

- `migrate`: `DATABASE_URL`.
- `crawl`: `DATABASE_URL`, `GITHUB_TOKEN`, `ARCHIVE_BUCKET`; optional `GITHUB_CALL_BUDGET`, `CRAWL_DEADLINE_MS`, and the five `IMAGE_*` under "Listing pictures".
  The sweep has the first `SEARCH_SHARE_MS` (8 minutes, at most half the run) and the batched repo check at most `REFRESH_SHARE_MS` (10 minutes), which leaves the repo walk at least 9 minutes of the default 40. Repos that hold something skipped for its size, and were not read since the limits changed, are walked in turn with the others. The repo walk always has more to do, so it ends `MCP_SHARE_MS` (10 minutes, at most a quarter of the run) before the time kept for npm packages, and the MCP Registry step has that time to itself. The last `MCP_PACKAGES_SHARE_MS` (3 minutes, at most a tenth of the run) before `CRAWL_DEADLINE_MS` go to the npm packages of MCP servers, because a full registry walk uses all the time it gets. Until 2026-12-15 the walk used the whole run and the registry step never started once the wide crawl was on; the MCP count sat at 50,511. Each run reads registry entries changed since the last run (`updated_since`), then continues a full walk that starts once a week and resumes from its cursor across runs; the crawl report's `mcp` field says how many entries were read and whether the full walk finished. Before 2026-12-15 a walk stopped at 500 pages (50,000 entries) and restarted from the top each run, so about half the registry was never read. An entry the registry marks deleted is unlisted. An entry whose npm or PyPI package, at the version it names, OSV lists as malware (`MAL-` advisory) is unlisted for good and blocked; the API then gives it no install command (`upstream:blocked` in the report; migration 019 lets the crawler add blocklist entries, never change or remove them).
  With what is left of that time the crawl stores the npm packages of listed MCP servers for the scan job, most stars first, at most `MCP_PACKAGES_PER_RUN` a run (`src/crawl/mcp-packages.ts`; `mcpPackages` in the report). Only a package at a fixed version is read, from registry.npmjs.org, and only if it matches the sha512 npm publishes. Nothing is installed or run, and remote endpoints are never contacted. When an entry names another version, the old scan is hidden (`lastSkip` `pkg:changed`) until the new one is stored; a failed download (`pkg:error`) is tried again after a day. PyPI packages are not read yet.
  Before the walk, a batched check asks GitHub which known repos changed. Its turns alternate between listed repos (walked and not watched since), repos never checked, and the rest, so listed repos get half the time (`REFRESH_ORDER`). Until 2026-12-28 never-checked repos always went first; the sweep found more of them than a run could check, and listed skills and plugins stopped updating from 2026-12-19 while every run succeeded. The report's `listed` field counts those repos, including the few that hold no items, and how many were not checked for 48 hours; any of those also logs a `WARNING`. `wideGateClosed` means repos found by search wait until an operator runs `admin resume-wide`.
- `scan`: `DATABASE_URL`, `ARCHIVE_BUCKET`; optional `MAX_JOBS`.
- `sign`: `DATABASE_URL`, `KMS_KEY_VERSION` (full `cryptoKeyVersions` resource name).
- `server`: `DATABASE_URL` (reader role), `SIGNING_KEY_ID` (no default); optional `PORT` (default 8080).
- `admin`: `DATABASE_URL` with an operator's credentials, not a service account.

Nothing here logs a secret, a connection string or a query string.

## Operations

One container image (`packages/index-service/Dockerfile`, built from the repository root) runs every bin. The command picks the entry; the default is the read API. The image runs as the non-root `node` user with `NODE_ENV=production`; its code is owned by root, so the process cannot change it. It holds no secrets: all config comes from env at run time.

| Command | Runs as | Cloud Run resource |
|---|---|---|
| `node dist/server.js` (default) | read API on `PORT` (default 8080) | service `index-api` |
| `node dist/crawl.js` | crawler | job `index-crawl` |
| `node dist/scan.js` | scanner | job `index-scan` |
| `node dist/sign.js` | signer | job `index-sign` |
| `node dist/migrate.js` | schema owner | job `index-migrate` |
| `node dist/admin.js <command>` | operator | run by an operator, not deployed |

Size `index-crawl` at 2 GiB of memory or more. A repo is held in memory while it is processed: up to 112 MiB of kept file bytes (`INDEX_REPO_BOUNDS.keepTotalBytes`). A repo over that is unpacked again, holding only the manifests and then the files of the items within their caps; an item that still does not fit is skipped as `cap:repoKeptBytes` and kept. Add the compressed archive (up to 256 MiB, briefly twice that as it downloads), the decompressed tar stream and the packed archives. Cloud Run's 512 MiB default is too small.

A plugin may hold 10,000 files, 25 MiB a file and 100 MiB in total (`INDEX_CAPS` in `src/archive.ts`); a skill or workflow 1,000 files, 1 MiB and 10 MiB, as the CLI accepts no more. Neither may hold links. One over a limit, or holding a link, is listed without a version, scan or signature, and its page says why. When the limits change, the next crawl clears the etags of repos with a plugin skipped for size, so they are read again in star order. Only files up to 1 MiB are read as text (`MAX_TEXT_BYTES`). A larger one is hashed and archived but counts as not scanned, and a script or Markdown file that large gets a warning that says so.

Size `index-scan` at 1 GiB of memory or more: an archive is unpacked and scanned in memory, and a 66 MiB plugin with 5,283 files took 470 MiB and 4 seconds (measured 2027-01-02).

Required env per bin is listed under "Environment per bin".

Migrations are run manually via the `index-migrate` job. A deploy only swaps images on the service and the four jobs; it never executes a job. After a release that adds a migration, an operator runs `index-migrate` before the new code needs the schema.

`blocked` and `verify` responses are cached for up to 300 seconds (`Cache-Control: public, max-age=300`), as are search results and item pages. Consumers that must act on a block sooner read the signed blocklist.

### Listing pictures

The crawler can keep a small copy of one picture per item (`src/covers.ts`, `src/crawl/cover.ts`). This is republishing someone's work, so the rules are narrow:

- Only for a repo whose license is on the list in `src/licenses.ts` and that has a license file at its root.
- Only a PNG, JPEG or WebP that is a file in that repo (8 KiB to 1 MiB) and is shown in the item's README. GitHub attachments and other hosts are never copied.
- Nothing from a folder with its own license file, and nothing from a repo that licenses parts separately (REUSE, or a root file such as `LICENSE-ASSETS`).
- The copy is resized to WebP with metadata removed, stored beside the license and NOTICE text, and credited on the item page.
- A copy is deleted by the next crawl once its item is delisted, goes missing, opts out, changes license, is blocked or is hidden. A file is kept for at least an hour after it is written.

`admin hide-cover <itemId>` removes one picture and keeps it off. `admin recrawl` makes the next crawls read every repo again, to fill in pictures after the store is first set up.

Copying is off until the crawl job has all of `IMAGE_ENDPOINT` (the R2 S3 API address), `IMAGE_BUCKET`, `IMAGE_ACCESS_KEY_ID`, `IMAGE_SECRET_ACCESS_KEY` and `IMAGE_PUBLIC_URL` (where the bucket is served, matching the website's `NEXT_PUBLIC_IMAGE_URL`, default `https://images.harnesskit.ai`). The two keys are secrets.

### Database connections

Every bin opens its pool from a plain `DATABASE_URL` (`src/db.ts`: 10 s connect timeout, statement timeout 10 s, or 5 min for crawl and migrate). Cloud SQL IAM database login does not work with a plain connection string: it needs either password users whose URLs come from Secret Manager, or the Cloud SQL Node connector with IAM auth. The infrastructure step decides which; until then the bins expect a password-bearing `DATABASE_URL`.

### Deploy workflow

`.github/workflows/index-service.yml` runs tests on pull requests and on pushes to `main`. The `deploy` job runs only on `main` (push or manual dispatch) and only when the repository variable `GCP_PROJECT` is set, so the workflow stays green before the infrastructure exists. It authenticates with workload identity federation (no keys, no secrets), pushes an image tagged with the commit SHA to Artifact Registry, and updates the service and jobs to that image by its `sha256` digest. Its checkout keeps no git credentials, and the image never contains the `gha-creds-*.json` file the auth step writes.

Repository variables it expects (names only):

- `GCP_PROJECT`
- `GCP_REGION`
- `GCP_WIF_PROVIDER`
- `GCP_DEPLOYER_SA`
- `ARTIFACT_REPO`

## Admin commands

```
admin delist <itemId> --reason <text>
admin block <itemId> [--digest <digest>] --reason <text>
admin unblock <itemId> [--digest <digest>] --reason <text>
admin pause crawl|first-party-only on|off
admin status
admin hide-cover <itemId>
admin recrawl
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

Listings, `tags`, `contents` and `stats` read most of the table, so each API instance shares one answer per query and runs few of them at once (`src/http/shared-reads.ts`): an answer is fresh for a minute, and up to 5 minutes old it is still given while a new one is read. Listings, searches (`q`) and pages from offset 1,000 wait in separate lines. A read that cannot start within 8 seconds answers `503` `busy` with `Retry-After`. Only which items a page holds is shared: scan labels, `kit` records, the first-party flag, item pages, `verify` and the blocklist are read every time. A delisted item can stay in listings for up to 5 minutes.

- `GET /health`
- `GET /api/v1/items?q=&kind=&tag=&sort=&limit=&offset=` and `GET /api/v1/plugins`: active items with a scan label and topic `tags`. `tag` is one topic from `src/topics.ts`; `sort` is `popular` (default: see below), `new` (first seen) or `recent` (last activity). `limit` max 100, default 24. An item lists at most 100 `sources`; `sourcesTotal` gives the full count when there are more.
  - `popular` puts an item whose name is the query first, however the name joins its words (`code review` finds `code-review`), then names holding the query as a phrase, items of a repo with that name, names holding every word, and the rest. Within each: stars (half weight when the item only shares its repo's), a push in the last 90 days, and for a listed vendor's own MCP server a fixed weight (`VENDOR_WEIGHT`). An MCP server's stars are those of the GitHub repo its registry name proves.
- `GET /api/v1/tags?kind=`: active items per topic tag, most first.
- `GET /api/v1/stats`: active items per kind, their total, and `updatedAt` (when the newest event was written, the index's last change).
- `GET /api/v1/items/:id`: `{ item, current, blocked, install, signed, latest, scan, skipped }`. `skipped` says why an item has no version: `too-large`, `link`, `no-package` (npm lacks the version an MCP entry names, or its archive does not match npm's hash), or null. `install` holds validated install facts or null: a plugin's own marketplace (`marketplaceRepo`, `marketplaceName`, `plugin`), or an MCP server's https remotes and npm/PyPI stdio packages. It is third-party data: validate it again before building a command. `latest` holds the signed record, signature and key id. `blocked` is true when the blocklist has an entry for the item with no digest or with the current digest.
- `GET /api/v1/items/:id/versions`: versions newest first, each with `current` and `blocked`.
- `GET /api/v1/items/:id/versions/:digest`: one version's signed envelope, current or earlier. `:digest` is the folder digest or its first 12 characters or more.
- `GET /api/v1/events?since=&limit=`: event log (`new-item`, `new-version`, `delisted`, `blocked`, `unblocked`, `missing`) with `next` cursor.
- `GET /api/v1/blocklist`: the signed blocklist envelope; 503 until one is signed.
- `GET /api/v1/verify?item=&digest=`: `{ match, blocked }` for a listed item and an indexed digest.

When the `firstPartyOnly` flag is on, items and verify are limited to the first-party repo and the ids below it; events and the blocklist are not limited.
