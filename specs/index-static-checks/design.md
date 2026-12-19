# Index static checks: design

## What is built

| Criteria | Where |
|---|---|
| SC-1 to SC-5 | `packages/core/src/security/config-rules.ts` |
| SC-6 to SC-9 | `packages/core/src/security/hidden-text.ts` |
| SC-10 to SC-14 | `packages/core/src/security/abuse-rules.ts`, `commands.ts` |
| SC-15 | `packages/core/src/security/binaries.ts`, `abuse-rules.ts` |
| SC-16, SC-18 | `packages/index-service/src/drift.ts`, run by `scan-job.ts` |
| SC-19 | `packages/index-service/src/install.ts` (`unpinned`) |
| SC-22, SC-24, SC-25 | `packages/index-service/src/deps.ts`, `sources/osv.ts` |
| SC-31, SC-33, SC-34 | rule tests, `scanDirectory({ measuredRules })`, `standards.ts` |

Drift, inventory and dependency results are stored inside the scan report. The read API maps
report fields one by one, so none of them is public.

## What waits, and on what

| Criteria | Needs |
|---|---|
| SC-17, SC-20, SC-23 (queue for review) | The review queue, SR-4 to SR-18 of `index-security-review` |
| SC-21 (publisher signals) | The Source badge in `index-security` |
| SC-26 (package engine) | MCP package fetch (SR-23), the benchmark gate, a labelled MCP set |
| SC-27 to SC-30, SC-37 (secrets and weaknesses) | Private storage for reviewers. The scan report is public, so these must not be written there |
| SC-35 (coverage page) | Public wording approval |

SC-32 is in part: the evasion cases are rule tests. Recall per threat class needs a labelled set
that carries a class per case.

## Rollout

1. Merging deploys the image (`.github/workflows/index-service.yml`). Then run the `index-migrate`
   job by hand for migration 022; until then drift is skipped. New checks store `info` (SC-33).
   Nothing on a card changes.
2. Confirm the scan job can reach `api.osv.dev`. If not, dependencies read `not-checked`.
3. Read flag rates per rule on a sample, then add rule ids to `MEASURED_RULES` one at a time.
4. A backfill rescan is a separate, ask-first step.

Known limits: a failed advisory lookup is retried only when the version is rescanned, so the
weekly refresh in `index-security` still has to re-ask. Drift compares with the last stored scan.
