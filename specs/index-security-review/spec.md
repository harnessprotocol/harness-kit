# Index security review

Check listed skills, plugins and MCP servers with free open-source engines, measure what those engines miss, and let a person decide what gets a label or a block.

Extends `specs/marketplace-aggregator` and `specs/index-quality`. Their threat model ("scans warn only"), signed blocklist, caps and opt-out still apply.

Status: draft for review. Decisions 10 to 14 were taken with John on 2026-12-15 after the first draft.

## Problem statement

On 2026-12-15 the index listed 82,047 items: 27,161 skills, 4,375 plugins and 50,511 MCP servers.

- The first-pass scanner (`packages/core/src/security/rules.ts`) marks 98 items critical. Its most common critical cause is `env_var_exfiltration`, 68 of the 98. Six critical items were read by hand (ClickHouse, Adobe, vexjoy-agent, evolving-agents, data-goblin, awslabs sagemaker). None deserved critical; the sagemaker plugin deserves a warning. The site shows a critical chip on each card.
- About 3,600 more items carry warnings. Every sampled MCP entry is `not-scanned`.
- A trial on 2026-12-15 ran NVIDIA SkillSpector 2.13.9 and Cisco skill-scanner 2.3.3 (both Apache-2.0) on the 97 downloadable critical items. Rules only, SkillSpector rated 88 high or critical and Cisco 64. SkillSpector with a model pass on 40 items rated 22. Of those 22, 10 were ordinary tools, 7 were offensive-security playbooks, 4 were defensive skills quoting attack strings, and 1 needed a look. None looked aimed at the person installing it.
- The trial covered noise only. Every input was already flagged, so it says nothing about what the first-pass scanner or the engines miss.
- Cisco measured its own rules alone at 7.7% recall on malicious skills at the high setting. Rules alone are not a gate.
- Nothing separates an offensive-security playbook from a tool doing normal work. No item has a review state. The signed blocklist works (`admin block`, AC-15) but nothing feeds it.

## Decisions

Taken 2026-12-15:

1. **Build on the free engines, buy nothing.** No vendor partnership for now. Snyk Evo is an enterprise governance product and skills.sh's audits run in vendors' clouds.
2. **No hiding on a score.** Severity and engine verdicts only fill a review queue. An item leaves the listing only when a person blocks it as malicious.
3. **Offensive-security skills are labelled, not hidden.** They stay listed, with their ranking unchanged and a visible label.

Derived from those:

4. Engine output never says "safe". A clean result is "no findings from these checks".
5. Measure before trusting: no engine output reaches a public label until the benchmark (SR-1) has been run for that engine version.
6. A decision applies to a digest. `ok` expires when the item gets a new digest; a label or a block persists until an operator changes it.
7. The model pass runs on flagged files plus the manifest only, with no tools, and only through an API key held in Secret Manager. It never uses a person's CLI login.
8. A malicious decision uses the existing `admin block`. Nothing new is needed to stop installs.
9. Replaced by decision 15.

Taken after the first draft:

10. **Card chip.** Until a person reviews it, a first-pass critical item's card says "Flagged by automated checks", not "Critical findings". The detail page keeps the full report.
11. **Coverage grows in stages.** Now: flagged items plus a weekly sample. Later: nearly every item on a regular cadence. Model spend scales with the number of flagged items, never with the number of items. The cheap levers are: rules engines cost only CPU, results are cached per (digest, engine version), exact copies share a digest and are scanned once, and the model sees flagged files only.
12. **Upstream removals block.** An item that an advisory database lists as malware is blocked without a person's decision, with the source as the reason. `admin unblock` reverses it. An item the MCP registry marks `deleted` is unlisted, not blocked.
    - Changed 2026-12-15: the decision first blocked `deleted` entries too. The registry then held 2,683 deleted entries; 2,513 gave a reason, and nearly all were renames, retirements or packages that no longer exist. Blocking them would have put about 2,700 renamed servers on the public security notice page. Advisory-listed malware still blocks, and a package npm or PyPI removed for malware reaches OSV.
13. **Daily model-spend cap.** Set from the benchmark's measured cost per item, before the model pass is turned on.
14. **Engine choice.** The benchmark picks SkillSpector, Cisco skill-scanner or both. Cisco reads skills only, so plugins need a wrapper.

Taken 2026-12-15, after the listing cleanup:

15. **MCP servers are in scope.** How far one can be checked depends on what its registry entry points to:
    - An npm or PyPI package: its published source is scanned like a plugin, without installing it.
    - A remote endpoint only, or another package type: not scanned for now, and the page says why.
    - Every npm or PyPI entry is already checked against OSV malware advisories (SR-20).
    - Measured 2026-12-15 over 94,434 registry entries (all entries, not only listed ones): 29,212 (31%) name an npm or PyPI package, 60,921 (65%) are remote only, 3,717 (4%) have another package type and 584 have neither. So this plan reaches about a third of them. 29,798 of the entries without an npm or PyPI package give a repository URL, but nothing shows that a remote server runs that code.

## Acceptance criteria

Measurement
- [ ] SR-1: THE SYSTEM SHALL provide a benchmark command that runs each engine, and the first-pass scanner, over a labelled set of known-malicious and known-benign skills and plugins, including the 9 items hand-checked on 2026-12-15, and prints recall and false-positive rate per engine and for the combination.
- [ ] SR-2: WHEN an engine version has no benchmark result THE SYSTEM SHALL not show its output on any public surface.
- [ ] SR-3: WHEN a week has passed THE SYSTEM SHALL run the engines on a random sample of items the first-pass scanner rated `passed`, and report how many the engines rate high or critical.

Second opinion
- [ ] SR-4: WHEN a version's first-pass scan is `critical` or `warnings` THE SYSTEM SHALL queue it for one engine run per (digest, engine version).
- [ ] SR-5: WHEN an engine runs THE SYSTEM SHALL read the archive from the blob store, recompute the folder digest as `scan-job` does, and refuse an archive that does not match.
- [ ] SR-6: THE SYSTEM SHALL never execute, import or install any file of a scanned item, and SHALL bound each run by time, memory and file count.
- [ ] SR-7: WHEN a run fails or times out THE SYSTEM SHALL record `not-reviewed` with a reason, and SHALL count it in the run report. A failure is never read as "no findings".
- [ ] SR-8: THE SYSTEM SHALL store per run: engine name and version, its recommendation, counts by severity, the files with high or critical findings, whether the model pass ran and which model, and the run date.

Model pass
- [ ] SR-9: WHEN an engine's rules rate a version high or critical THE SYSTEM SHALL run the model pass on the flagged files and the manifest only, with tools, MCP and local settings off.
- [ ] SR-10: WHEN the day's model spend reaches the cap THE SYSTEM SHALL stop, leave the rest queued, and report how many remain. It SHALL never exceed the cap.

Review and outcomes
- [ ] SR-11: THE SYSTEM SHALL list the review queue by command, ordered by engine recommendation and then stars, and SHALL record each decision (`ok`, `label <name>`, `block`) with who, when, the digest and a reason.
- [ ] SR-12: WHEN a decision is `label offensive-security` THE SYSTEM SHALL show that label on the item's card and detail page and return it in the item's API record, and SHALL leave the item listed with its ranking unchanged.
- [ ] SR-13: WHEN a decision is `block` THE SYSTEM SHALL run `admin block` for the item, and the item SHALL appear on a public security notice page with its name, date and reason. Its stored versions are kept.
- [ ] SR-14: WHEN an item gets a new digest THE SYSTEM SHALL re-queue it if its decision was `ok` or if the new scan is worse than the one decided on.

Display
- [ ] SR-15: THE SYSTEM SHALL show on an item's detail page which checks ran, their versions and date, and the sentence "Automated checks find known patterns. They do not certify an item."
- [ ] SR-16: THE SYSTEM SHALL not describe any item as safe, verified or secure on the basis of engine output.
- [ ] SR-19: WHEN an item's first-pass scan is `critical` AND it has no review decision THE SYSTEM SHALL show the chip "Flagged by automated checks" on its card. A decision of `ok` or a label replaces the chip.

Upstream
- [ ] SR-20: WHEN an advisory database (OSV) lists the item's npm or PyPI package as malware THE SYSTEM SHALL block the item with the advisory id as the reason. WHEN the MCP registry marks a stored entry `deleted` THE SYSTEM SHALL unlist it as missing and SHALL not block it.

Coverage (later stage)
- [ ] SR-21: WHEN the rules tier is widened THE SYSTEM SHALL run a rules engine once per (digest, engine version) over every listed version, scanning identical digests once, and re-run it on a new digest or a new engine version.
- [ ] SR-22: THE SYSTEM SHALL keep model spend independent of coverage: only versions a rules engine rates high or critical reach the model pass, and the daily cap (SR-10) still applies.

MCP servers
- [ ] SR-23: WHEN a listed MCP entry names an npm or PyPI package at a version THE SYSTEM SHALL download that version's published archive, check it against the package registry's published hash, unpack it under the archive caps and run the first-pass scanner on it. It SHALL never install the package or run any of its scripts.
- [ ] SR-24: WHEN an MCP package's first-pass scan is `critical` or `warnings` THE SYSTEM SHALL queue it for review under SR-4 to SR-14, with the archive hash as its digest.
- [ ] SR-25: WHEN an MCP server has not been scanned THE SYSTEM SHALL show "Not scanned" and the reason: remote server, unsupported package type, no package, or over a cap.
- [ ] SR-26: THE SYSTEM SHALL not show engine output for MCP packages until the benchmark has been run on a labelled set of MCP packages. Results on skill text do not count.
- [ ] SR-27: THE SYSTEM SHALL not connect to a server's remote endpoint.

Operation
- [ ] SR-17: THE SYSTEM SHALL report per run: versions queued, run, failed and skipped, counts by engine recommendation, model calls and model spend.
- [ ] SR-18: THE SYSTEM SHALL keep the caps (model spend per day, files per run, run time) in one place in code.

## Commands

```bash
pnpm --filter @harness-kit/core build
pnpm --filter @harness-kit/index-service test
pnpm --filter @harness-kit/index-service exec tsc --noEmit
node scripts/check-token-literals.mjs
```

## Testing

- Vitest in `packages/index-service/__tests__/`, with a fake blob store, fake clock and a fake engine process. No test calls a model or GitHub.
- Each criterion has a test that fails when the behaviour is removed.
- SR-6 is tested with a fixture archive holding a script that would write a marker file if run; the test fails if the marker exists.
- The benchmark has a fixture set small enough to run in CI. The real set runs by hand.

## Project structure

- `packages/index-service/src/review-job.ts` for the queue, the engine run and the model pass, beside `scan-job.ts`.
- `packages/index-service/src/bin/review.ts` for the job entry point; `admin review` commands in `src/bin/admin.ts`.
- `packages/index-service/migrations/` for the run and decision tables.
- `website/` for the label, the notice page and the detail-page wording.
- Design and rollout order in `specs/index-security-review/design.md`.

## Code style

Follow `packages/index-service`: strict TypeScript, injected clock and process runner, counted outcomes, no new dependency without a reason. No whole token-shaped strings in fixtures; use `fakeSecret`.

## Git workflow

Feature branch, conventional commits, PR with CI green. Never push to `main`.

## Boundaries

- Always: run the tests and typecheck before committing; run engines on the archive's bytes only; record failures.
- Ask first: any `terraform apply` for the review job or its secret; turning on the model pass in production; raising a spend cap; blocking an item; changing a public label's wording.
- Never: commit secrets; execute scanned content; hide or rank down an item on a score; use a person's Claude login or plan in production; show "safe" or "verified" from engine output.

## Out of scope

- Buying or partnering with a scanner vendor.
- Connecting to remote MCP servers to read their tool lists, and scanning container images, MCPB bundles and other package types.
- Labels other than `offensive-security`. More are added by a later spec once reviewers have seen what the queue holds.
- Runtime guardrails or install-time scanning on a user's machine.

## Open questions

- Resolved 2026-12-15: `MaliciousSkillBench` is public (Hugging Face `ProtectSkills/MaliciousSkillBench`, CC BY 4.0). It holds skill text only, so it cannot measure bundled scripts, plugins or MCP packages.
- No labelled set of malicious MCP packages has been picked. OSV `MAL-` packages are a candidate, but the registries remove most of them.
- Whether to read tool lists from remote servers is undecided. It means connecting to third-party servers, and most of the tool-description checks in MCP scanners need that list.
- Resolved 2026-12-15: the registry gives an optional `statusMessage`, and most `deleted` entries are renames (see decision 12). The crawler reads `status` and unlists deleted entries.
- Resolved 2026-12-15: SR-20 checks OSV `MAL-` advisories for npm and PyPI packages, at the version the registry entry names. An entry is checked when the crawl reads it: changed entries each run, every entry on the weekly full walk.

## Dependencies

- NVIDIA SkillSpector (Apache-2.0), run as a subprocess in the review job image. Its live OSV.dev lookups send package names, not content.
- An Anthropic API key in Secret Manager for the model pass, written by John.
- Existing: blob store, signed blocklist, `scan-job`, `admin block`.
