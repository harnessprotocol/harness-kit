# Wider crawl: design

Spec: `spec.md`.

## What the 2026-12-14 run showed

- It ended on its 40-minute deadline after 949 repos and 2,928 GitHub calls, about three per repo.
- Repo re-checks run before code search, so a run that ends on its deadline never searches.
- The repo list is one JSON value in `crawl_state`, capped at 10,000 and 100 per owner.
- Code search has no pacing. One refusal ends the run.
- 43,999 items were skipped by the 500-per-repo cap.
- The 10:00 sign job failed: listing unsigned versions passed the 10-second statement timeout.

## Measured

- 100 repos in one GraphQL query (stars, head commit, identity, license, opt-out file) cost 1 point of 5,000 an hour.
- Code search allows 10 requests a minute and has its own quota, apart from core and GraphQL.
- `marketplace.json` and `plugin.json` sliced by file size add up to GitHub's totals.
- `SKILL.md`: about 9 million files. Some single byte sizes exceed 1,000 results.

## Design

One crawl job, as now, run every two hours. No new service.

### 1. GitHub client: pace and wait

- A pacer per quota: code search 6 a minute, repo search 20 a minute, core and GraphQL one at a time.
- On a refusal, sleep for `retry-after`, else until the reset, else 60 seconds, doubling on repeats. Five in a row, or a wait past the run's deadline, stops that quota and saves position. Other quotas carry on.
- Sleeping uses the injected clock.

### 2. Candidates table

`candidates(repo_key primary key, name, owner, owner_seq, source, stars, pushed_at, head_oid, seen_oid, state, discovered_at, checked_at, fetched_at, note)`

- `state`: new, waiting, fetched, gone, skipped.
- Replaces `repos:discovered` and `crawl:position`. The migration copies the existing list in as `known`.
- No count cap and no per-owner cap. `owner_seq` is the owner's nth repo and gives fairness at selection.
- `repo:<name>` state stays as it is: item locations and identity.

### 3. Run order and time shares

Each phase has its own slice of the run, so none can starve another.

1. **Refresh** (GraphQL, 100 per query): fill stars and head commit for new candidates, then re-check the longest unchecked. A changed head, or new crawl rules, sets `waiting`. A missing repo goes to the existing gone handling.
2. **Discover** (10 minutes): advance the sweep.
3. **Fetch** (the rest): `waiting`, ordered by already-indexed first, then `owner_seq / 20`, then stars. One tarball call per repo; metadata and head come from the refresh.

### 4. Sweep

- A work list in `sweep_slices(query, lo, hi, page, state, total)`.
- Code search: a size range, 0 to 384 KB. Over 1,000 results, split the range. A single size still over 1,000 is read as far as it goes and recorded `truncated`.
- Repo search for topics: the same with created-date ranges.
- Order: mod hooks, `marketplace.json`, `plugin.json`, topics, then `SKILL.md`.
- `SKILL.md` will take far longer than the rest and is not promised complete.
- A finished sweep starts again after 7 days.

### 5. Cost gate

- Count items first indexed from a repo whose `source` is `sweep`.
- At 5,000, set the `wideFetchPaused` flag: those repos are refreshed but not fetched. Known repos carry on.
- `admin resume-wide` clears it, after storage, scan time and database size have been reported.

### 6. Downstream

- Sign: use the long statement timeout, and sign in bounded batches.
- Scan and sign schedules follow the crawl (infrastructure repo).
- The daily report (WC-14) is a query over `candidates` and `sweep_slices`, printed by `admin crawl-status`.
- Items keep a `lastSkip` reason when their repo was fetched and no version was stored (WC-17).

## Risks

| Risk | Handling |
|---|---|
| Database is the smallest tier | The cost gate reports size and slow queries before more is added |
| `markCopies` and search slow as items grow | Measure at the gate |
| Flood of copied or junk repos | Stars order, existing digest dedupe, per-owner interleave |
| Two runs overlap | A lease row with an expiry; a second run exits |
| Code search results vary between calls | Weekly repeat sweep |

## Rollout

Each step is its own PR.

1. Sign job fix.
2. Client pacing and waiting; search before repo re-checks.
3. Candidates table, GraphQL refresh, priority fetch.
4. Sweep and cost gate.
5. Two-hourly schedules in the infrastructure repo, after approval.

## Not changed

- The 500-items-per-repo cap. It is a safety bound, but it means large collections are listed in part.
