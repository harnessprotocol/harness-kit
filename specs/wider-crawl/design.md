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
- Everything that forces a re-read today (`releaseCopies`, `addReferrer`, `admin rescan`, a `CRAWL_RULES` change) sets `waiting` and clears `seen_oid`.
- Replaces `repos:discovered` and `crawl:position`. The migration copies the existing list in with `source` `known` and `seen_oid` from each repo's last version commit, so it is not all fetched again.
- No count cap and no per-owner cap. `owner_seq` is the owner's nth repo and gives fairness at selection.
- `repo:<name>` state stays as it is: item locations and identity.
- The migration grants the new tables to `index_crawler`, and indexes `state`, `checked_at` and `discovered_at`.

### 3. Run order and time shares

Each phase has its own slice of the run, so none can starve another.

1. **Refresh** (GraphQL, 100 per query): half the slice fills stars and head commit for new candidates, half re-checks the longest unchecked. A changed head sets `waiting`. Gone, replaced and `.harness-noindex` are applied here, without waiting for a fetch.
2. **Discover** (10 minutes): advance the sweep.
3. **Fetch** (the rest): `waiting`, most stars first. One owner gets at most 20 repos a run. Re-fetches of indexed repos take at most half while new repos wait. One tarball call per repo; metadata and head come from the refresh.

### 4. Sweep

- A work list in `sweep_slices(query, lo, hi, page, state, total)`.
- Code search: a size range, 0 to 384 KB. Over 1,000 results, split the range. A single size still over 1,000 is read as far as it goes and recorded `truncated`.
- Repo search for topics: the same with created-date ranges.
- Each query has its own cycle and restarts 7 days after it finishes, so a long one cannot hold back the others.
- Within a run: mod hooks, `marketplace.json`, `plugin.json` and topics first; `SKILL.md` gets what is left.
- `SKILL.md` will take months and is not promised complete.

Built as: the sweep runs first in each run, in its share (15 minutes, at most half the run), and only stores what it finds; the batched check and the walk follow, so finds are walked most stars first in the same run. A range over 1,000 is split into up to 16 equal parts aiming at 800 results each. Topics: `claude-code-plugin`, `claude-code-plugins`, `claude-plugin`, `claude-code-marketplace`, `claude-code-hooks`, then `claude-code-skills`, `claude-skills`, `agent-skills`, before `SKILL.md`. A search refusal ends the sweep for that run; the walk goes on.

Code search does not see everything: it reads default branches and small files, skips most forks and may skip inactive repos. Topic search and marketplace references cover part of the gap.

### 5. Cost gate

- Count items first indexed from a repo whose `source` is `sweep`.
- At 5,000, stop fetching `sweep` repos that have no items yet. Indexed repos carry on, including opt-outs.
- The gate lives in `crawl_state`; the crawler role can only read `flags`.
- `admin resume-wide` clears it, after storage, database size, scan lag and `markCopies` time have been reported.

Built as: "no items yet" is read as never walked to the end (`done` unset). `admin wide` prints the gate, database size, stored versions, scan backlog and the last `markCopies` time; archive storage is measured with `gcloud storage du`. `admin resume-wide` prints the same and lifts the gate for good.

### 6. Downstream

- Sign: use the long statement timeout, and page through unsigned versions by `n` instead of asking for a growing batch.
  Each page reads the next 200 versions past the cursor by primary key, then filters them, so it costs the same anywhere in the table. Measured on local Postgres 16 with 200,000 versions, 50,000 unsigned: a full pass took 2.5 s (1,000 pages, slowest 58 ms). The old query took 1.3 to 1.6 s for each batch on the same data.
- Scan takes up to 10,000 jobs a run in production; the daily report shows the queue's age.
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
2. Client pacing and waiting; each run keeps its last 15 minutes for search, so re-checks cannot crowd it out. Waits end by the phase's end and within half a repo's time limit.
3. Candidates table, GraphQL refresh, priority fetch. Built as: walk a repo when its checked head differs from the commit last processed, its crawl rules are old, or its etag was cleared (so every existing forced re-read still works); a repo unchanged since the check costs no request. Fetch still uses the existing per-repo path (head, metadata, archive); using the check's metadata to skip those calls is left for later. A repo whose walk settles nothing (gone, empty, timed out) waits 6 hours longer after each such walk, so it cannot hold the front of the queue. The check covers about 100 repos a call within a 10-minute share; past roughly 50k repos a push may be seen only every few runs.
4. Sweep and cost gate.
5. Two-hourly schedules in the infrastructure repo, after approval.

## Not changed

- The 500-items-per-repo cap. It skipped 43,999 items on 2026-12-14, the largest single gap, some of them probably copies. Whether to raise it is open.
