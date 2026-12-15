# Index quality

List what people would install. Watch the rest cheaply, so new projects can rise and abandoned ones drop out.

Extends `specs/wider-crawl` and `specs/marketplace-aggregator`. Their caps, licensing rules, opt-out and threat model still apply.

## Problem statement

On 2026-12-14 the index listed 80,732 items: 3,812 plugins, 26,409 skills and 50,511 MCP servers.

- About 16,000 skills and 800 plugins come from repos with 0 or 1 stars.
- An app repo's own skills are listed as if published. `humanlayer/humanlayer` lists 47: 30 under `.claude/skills` and 17 under `apps/riptide-pi-extension`, such as `rebase-drizzle-migration`, each ranked on the repo's 13,044 stars.
- Plugin folders under `tests/` or `fixtures/` are skipped; skill folders are not.
- Forks and archived repos are treated like any other repo.
- 50,511 items are MCP registry entries, most with no GitHub repo.
- Nothing leaves the listing unless its repo is deleted, renamed away or opts out.

Every listed item costs an archive, a scan and a signature, and the wider crawl will find many more.

## Decisions

Taken 2026-12-14:

1. **Listing bar:** a repo's items are listed when the repo has 3 or more stars, or when it was first seen in the last 60 days and pushed in that time.
2. **App skills:** a repo's skills are listed only when the repo is a collection.
3. **Expiry:** a listed item whose repo has had no push for 180 days and is below the bar goes back to watch-only.
4. **MCP registry:** an entry with a GitHub repo follows the bar; an entry without one is listed. Vendors' hosted servers rarely name a repo. (Changed 2026-12-14: the first rule hid them.)

Derived from those:

5. A repo below the bar is a watched candidate: it keeps its `candidates` row and is re-checked by the batched GraphQL check, but it is not walked. No archive, scan or signature is made for it.
6. A fork is held to the bar on its own stars.
7. An archived repo is unlisted.
8. Items already in the index are judged once by the same rules. Unlisted items keep their stored versions; nothing is deleted.
9. A collection is a repo whose items are its purpose: a `.claude-plugin/marketplace.json` or `plugin.json`, a `SKILL.md` or `skills/` folder at the root, or one of the topics the sweep searches.
10. Decision 2 covers skills in any folder of a non-collection repo, not only `.claude/skills`: humanlayer keeps 17 of its 47 elsewhere.

## Acceptance criteria

Listing
- [ ] IQ-1: WHEN a repo has 3 or more stars THE SYSTEM SHALL walk it and list its items.
- [ ] IQ-2: WHEN a repo has fewer than 3 stars AND was first seen within 60 days AND was pushed within 60 days THE SYSTEM SHALL walk it and list its items.
- [ ] IQ-3: WHEN a repo meets neither IQ-1 nor IQ-2 THE SYSTEM SHALL keep it as a watched candidate and not fetch its contents.
- [ ] IQ-4: WHEN a watched candidate's check shows it now meets IQ-1 or IQ-2 THE SYSTEM SHALL queue it for a walk in the same run.
- [ ] IQ-5: WHEN a repo is a fork THE SYSTEM SHALL judge it by its own stars, not its parent's.

Noise
- [ ] IQ-6: WHEN a repo is not a collection THE SYSTEM SHALL not list its skills, and SHALL count each as `skip:app-skill`. Plugins in it are judged as today.
- [ ] IQ-7: WHEN a `SKILL.md` lies under `node_modules`, `test`, `tests`, `__tests__`, `fixtures`, `__fixtures__` or `testdata` THE SYSTEM SHALL not list it, as for plugins today.
- [ ] IQ-8: WHEN a repo is archived THE SYSTEM SHALL unlist its items with reason `archived`.
- [ ] IQ-9: WHEN an MCP registry entry has no GitHub repo THE SYSTEM SHALL list it.

Lifecycle
- [ ] IQ-10: WHEN a listed repo has had no push for 180 days AND is below the bar THE SYSTEM SHALL unlist its items with reason `quiet` and keep it as a watched candidate.
- [ ] IQ-11: WHEN an item unlisted as `quiet`, `below-bar` or `archived` meets the bar again THE SYSTEM SHALL list it again. Items delisted by opt-out or by an operator stay delisted.
- [ ] IQ-12: WHEN the rules first ship THE SYSTEM SHALL judge every existing item by them once and report how many were unlisted, by reason.

Operation
- [ ] IQ-13: THE SYSTEM SHALL report per run: repos listed, watched and promoted; items unlisted by reason.
- [ ] IQ-14: THE SYSTEM SHALL keep the bar's numbers (3 stars, 60 days, 180 days) in one place in code.

## Commands

```bash
pnpm --filter @harness-kit/core build
pnpm --filter @harness-kit/index-service test
pnpm --filter @harness-kit/index-service exec tsc --noEmit
node scripts/check-token-literals.mjs
```

## Testing

- Vitest in `packages/index-service/__tests__/`, with a fake GitHub and clock. No test calls GitHub.
- Each criterion has a test that fails when the behaviour is removed.
- Repository tests run against the in-memory store and against Postgres.
- IQ-12 is tested on a fixture index holding each case: starred, young, quiet, fork, archived, app skill, test folder, MCP entry with and without a repo.

## Project structure

- `packages/index-service/src/crawl.ts` and `src/crawl/` for the bar, watch and expiry.
- `packages/index-service/src/sources/skills.ts` for app skills and test folders.
- `packages/index-service/src/sources/mcp-registry.ts` for registry entries.
- `packages/index-service/migrations/` for any new state or reason.

## Code style

Follow `packages/index-service`: strict TypeScript, injected clock and fetch, counted skip reasons, no new dependency without a reason.

## Git workflow

Feature branch, conventional commits, PR with CI green. Never push to `main`. The one-time judgement (IQ-12) runs only after John has seen its dry-run counts.

## Boundaries

- Always: run the tests and typecheck before committing; keep opt-out and operator delistings final.
- Ask first: running the one-time judgement on production; changing the bar's numbers; deleting stored archives or versions.
- Never: commit secrets; delete data as part of unlisting; use several tokens or accounts to get around a rate limit.

## Out of scope

- Near-copies that differ by a few files. Exact copies are already grouped by `markCopies`.
- Ranking changes beyond dropping borrowed repo stars for unlisted app skills.
- Using install or click counts as a signal. The usage report started on 2026-12-14; revisit once it has a month of data.

## Open questions

- None blocking.
