# Wider crawl

Find and index every public repo that holds a plugin or skill, most-starred first, at a steady pace that GitHub does not block.

Extends `specs/marketplace-aggregator`. Its caps, licensing rules (AC-22), opt-out (AC-6) and threat model still apply.

## Problem statement

The index lists a small part of what is public. A code search on 2026-12-14 reported about 71,600 `marketplace.json` files and 44,000 `plugin.json` files under `.claude-plugin`, including copies and test files. The index listed 2,366 plugins.

The causes:

- A GitHub search returns at most 1,000 results, and the crawler runs a few broad searches.
- A rate-limit refusal ends the whole run.
- The list of discovered repos is capped at 10,000, and 100 per owner.
- The crawler runs once a day, and discovery and fetching share one time budget.

## User stories

- A visitor finds a plugin or skill that is public on GitHub, not only the ones a few searches surface.
- A visitor sees popular items first, before the long tail is indexed.
- The operator sees how far the crawl has got, what it costs and why it skipped things.

## Acceptance criteria

Pacing
- [ ] WC-1: WHEN GitHub refuses a request for rate limiting THE SYSTEM SHALL wait as long as GitHub says (one minute or more when it does not say) and continue while the run has time left.
- [ ] WC-2: WHEN refusals repeat THE SYSTEM SHALL wait longer each time, and after a fixed number of them end the run with its position saved.
- [ ] WC-3: THE SYSTEM SHALL send GitHub requests one at a time, under one token, below each published limit.
- [ ] WC-4: WHEN a run reaches its time budget THE SYSTEM SHALL save its position and exit successfully before the job timeout.

Discovery
- [ ] WC-5: WHEN a search reports more results than it can return THE SYSTEM SHALL split it into narrower searches until each can be read in full, and record any slice it cannot split.
- [ ] WC-6: THE SYSTEM SHALL cover plugin marketplaces, plugin manifests, skills, mod hooks and the related GitHub topics.
- [ ] WC-7: WHEN discovery stops partway THE SYSTEM SHALL resume from the same slice on its next run.
- [ ] WC-8: THE SYSTEM SHALL keep every discovered repo until it is fetched or found gone, with no cap that silently drops one.
- [ ] WC-9: WHEN one owner has many repos THE SYSTEM SHALL fetch other owners' repos in between, so no account can fill the queue.

Fetching
- [ ] WC-10: WHEN choosing what to fetch THE SYSTEM SHALL take unfetched repos with the most stars first.
- [ ] WC-11: WHILE unfetched repos remain THE SYSTEM SHALL also re-check indexed repos, so a popular listing does not go stale.
- [ ] WC-12: WHEN a repo is unchanged THE SYSTEM SHALL spend no rate limit beyond one conditional request (AC-3).
- [ ] WC-13: WHEN a repo is copied from another and adds nothing THE SYSTEM SHALL list it once.

Operation
- [ ] WC-14: THE SYSTEM SHALL report, per day: repos discovered, waiting and fetched; items added; refusals; and skips by reason.
- [ ] WC-15: WHEN 5,000 items have been added by the wider crawl THE SYSTEM SHALL stop adding new repos until the operator has seen the measured storage, scan and database cost and resumed it. Re-checks continue.
- [ ] WC-16: WHEN the operator pauses the crawler THE SYSTEM SHALL stop discovery and fetching.
- [ ] WC-17: WHEN a listed plugin has no stored files THE SYSTEM SHALL record why.

## Commands

```bash
pnpm --filter @harness-kit/core build
pnpm --filter @harness-kit/index-service test
pnpm --filter @harness-kit/index-service exec tsc --noEmit
node scripts/check-token-literals.mjs
```

## Testing

- Vitest in `packages/index-service/__tests__/`, with a fake GitHub and clock. No test calls GitHub.
- Each pacing and resume criterion has a test that fails when the behaviour is removed.
- Repository tests run against the in-memory store and against Postgres.

## Project structure

- `packages/index-service/src/` crawler, sources, repository, jobs
- `packages/index-service/migrations/` schema changes
- Job schedules and timeouts live in the infrastructure repo, not here.

## Code style

Follow `packages/index-service`: strict TypeScript, injected clock and fetch, counted skip reasons (`cap:name`), no new dependency without a reason.

## Git workflow

Feature branch, conventional commits, PR with CI green. Never push to `main`.

## Boundaries

- Always: run the tests and typecheck before committing; keep the existing caps and opt-out.
- Ask first: cloud infrastructure changes (schedules, timeouts, sizes); a new data source; anything that raises a monthly bill.
- Never: commit secrets; use several tokens or accounts to get around a rate limit; run untrusted repo content.

## Out of scope

- Loose commands, agents and hooks outside plugins (needs a protocol change).
- Harness listings and the works-with filter.
- Ranking or search changes on the website.

## Open questions

- None blocking. A third-party public code index could seed popular repos early; it needs its terms checked and is not part of this spec.

## Dependencies

- A schedule and timeout change in the infrastructure repo.
