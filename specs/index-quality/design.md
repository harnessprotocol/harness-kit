# Index quality: design

Spec: `spec.md`.

## The bar

`packages/index-service/src/crawl/bar.ts` holds the numbers (3 stars, 60 days, 180 days) and the rules. Postgres takes the numbers as query parameters, so changing them in that file changes both stores (IQ-14).

- `meetsBar`: 3 stars, or first seen and pushed within 60 days. Archived never meets it.
- `verdict`: whether a repo is walked (null) or watched, and why. A listed repo stays listed below the bar until it has had 180 days with no push.
- `judgeReason`: the one-time judgement applies the bar itself, with no grace for items listed under the old rules.

## State

Migration 018 adds to `candidates`: `pushed_at`, `archived`, `topical` and `watch` (below-bar, quiet, archived; null when walked). It also moves each repo's `discovered_at` back to its items' earliest `first_seen`, since migration 016 stamped every known repo with the day it ran. It lists and unlists nothing.

A repo only an MCP registry entry names is a candidate with source `mcp`: checked, never walked. Any other source replaces it.

## Each run

1. The batched check also reads `pushedAt`, `isArchived` and the first 20 topics.
2. `judgeCandidates` re-judges every checked repo and stores `watch`. A repo that meets the bar again is walked in the same run (IQ-4). A listed repo that went quiet or was archived has its items unlisted and its etag cleared, so the walk reads it in full when it recovers (IQ-8, IQ-10, IQ-11).
3. `pendingCandidates` leaves watched and `mcp` repos out (IQ-3).
4. A repo the check has not seen is judged by the walk from its metadata, before its archive is fetched.
5. `findItemsInRepo` returns app skills and test-folder skills as `excluded` (IQ-6, IQ-7), counted as `skip:app-skill` and `skip:test-folder`. One listed before keeps its location, so it is not marked missing.
6. The MCP registry: an entry with no repo is listed; a repo follows its candidate's `watch`; a repo not yet checked waits unlisted, and its `new-item` event comes when it is first listed (IQ-9).
7. `report.quality` gives repos listed, watched and promoted, and items unlisted by reason (IQ-13).

Unlisting is a delisting with a reason and a `delisted` event. Bar reasons, `app-skill`, `test-folder` revive when the item is found listable again (as does `no-repo`, no longer given); opt-out revives only when the marker is gone, as before; operator reasons and `repo-replaced` stand.

## The one-time judgement

`admin judge-index` is a dry run: it prints counts by reason and kind and changes nothing. `admin judge-index --apply` unlists, watches the repos below the bar, clears their etags and sets `crawl_state` `quality:judged`.

Until `quality:judged` is set, the crawl unlists nothing already listed: no quiet, archived, app-skill or MCP delistings. It still keeps new repos and new items below the bar out. Deploying the change therefore cannot unlist tens of thousands of items before the dry run has been read.

The judgement reads what the check stored; for a repo it has not seen, the stars and last push the last walk stored on its items. A collection is judged from its listed items (a root or marketplace-listed plugin, a root `SKILL.md` or `skills/`) and the stored topics; the walk sees the whole tree and decides again on the next push. MCP entries whose repo has not been checked are kept and counted, so run the judgement after one crawl has checked them.

## Rollout

1. Merge. The deploy swaps job images only; an operator runs `index-migrate` for migration 018 before the next crawl, which would otherwise fail on the new columns. Nothing is unlisted.
2. After a crawl or two (MCP repos checked): `admin judge-index`, and John reads the counts.
3. With John's approval: `admin judge-index --apply`. The next crawl's `markCopies` shows copies of unlisted items.

## Curation (decided 2026-12-15)

Person-chosen rules sit on top of the bar, in `src/crawl/curation.ts` and `curation-lists.ts`:

- `OFFICIAL_REPOS` (6) are listed whatever their stars or pushes, unless archived.
- `HIDDEN_REPOS` (86, each with the rule that hid it) are watched as `curated`, also before the one-time judgement. Taking a repo off the list lets the bar judge it again.
- MCP entries: nothing to install, hidden (`no-install`); a test or demo name, hidden (`test-name`); a free-host or aggregator namespace with no repo, hidden (`free-host`); a known vendor's own namespace, listed whatever its repo's bar says.
- Added 2026-12-15, MCP entries also hidden: a publisher with 200 or more entries (`bulk-publisher`, a named list); only tunnel or bare-IP remotes and no package (`temporary-url`); a scaffold-default or "work in progress" description (`placeholder`); a repo GitHub answers NOT_FOUND for (`repo-gone`). A listed vendor's own namespace is exempt from all of these.
- MCP servers with no package and the same single fixed remote URL are listed once, as copies are; the publisher whose domain serves the URL is preferred. None is unlisted.

The lists came from a review of the 107 repos with the most items (24,380 items: 21 shown, 86 hidden) and of the MCP Registry by publisher. Still open: publishers with 20 or more entries (judge one by one), the other 1,485 repos (a rule once the big repos settle), and the vendor, third-party-host and not-from-the-brand labels.
