# Index security signal: design

Requirements-first. Builds on `specs/index-security-review` (engine runs, review queue, labels, blocks, OSV) and `specs/index-quality` (the listing bar). It adds how an item's security is summarised, ranked and shown. It does not change what that spec decided: nothing is hidden on a score, offensive-security skills are labelled, engine output never says "safe".

Status: draft. Decisions 1 to 8 taken with John on 2026-12-18.

## Problem

The index lists about 68,300 entries. Security data exists in pieces: a first-pass scan (`critical`, `warnings`, `passed`, `not_scanned`), permissions from that scan, OSV malware blocks, a planned engine review and queue. A reader sees none of it as one answer. A scan severity cannot tell an attack playbook from a tool doing normal work, and 65% of MCP entries are remote-only and cannot be scanned.

## Decisions

1. **The reader is the installer.** The signal answers "what can this touch, has anything raised a flag, and who made it?". Reviewer and publisher views come from the same data.
2. **Three badges, no single number.** A number implies precision the checks do not have. Each badge has a few plain tiers.
   - **Exposure**: what the item can reach. Derived from declared and scanned permissions only.
   - **Evidence**: what checks found and whether a person looked.
   - **Source**: who made it and how it was built.
3. **Rules only.** Badge tiers come from deterministic rules over stored data. The engine model pass (review spec, decision 7) fills the review queue through an API key in Secret Manager and never sets a tier. No model call uses a person's Claude login.
4. **Ranking is unchanged by default.** Default order stays the quality bar and stars. Security adds a filter and a sort. Nothing sinks on a score.
5. **Inputs.** Scan permissions and findings; remote URL versus local package; repo health and publisher (archived, last push, stars, official or vendor namespace, bulk publisher); provenance (npm and PyPI attestations, pinned versus floating refs); OSV advisories on the package and its dependencies, not only `MAL-`.
6. **Appeals.** A publisher contests through a public GitHub issue on the index repo or a security email, their choice. A reviewer records the outcome as a decision (`ok`, `label`, `block`) with the issue or message as the reason.
7. **Cadence.** Full rules run on a new digest or engine version. A weekly cheap refresh re-reads repo health, OSV advisories and provenance without reading archives.
8. **Surface.** API fields on every item; a detail-page panel with the three badges, what was checked and the sentence "Automated checks find known patterns. They do not certify an item."; a card chip only for flagged, labelled or blocked items, so no chip never reads as "safe"; browse filter and sort.

Derived: tiers must always carry reasons, and "Not scanned" is a tier with a cause (remote server, unsupported package, no package, over a cap), never a blank.

## Badge tiers

| Badge | Tiers (draft) | Set by |
|---|---|---|
| Exposure | None found, Reads environment, Writes files, Network access, Runs commands, Remote server | Highest of the scanned or declared capabilities. Remote-only MCP is "Remote server" and unscanned. |
| Evidence | Not scanned, No findings from these checks, Flagged by automated checks, Reviewed (ok), Labelled, Blocked | First-pass status, engine recommendation, latest decision on this digest. |
| Source | Official, Known publisher, Unverified, Archived or quiet repo, Advisory open | Curation lists, repo health, OSV, provenance. |

[NEEDS CLARIFICATION: exact tier names and whether Source folds provenance and advisories into one tier or shows them as separate lines.]

Evidence never reaches a top tier from engines alone. `Reviewed` needs a person.

## Data

- A `security_signals` row per (item, digest): the three tiers, reason codes, input versions, computed date. Recomputed on a new digest or the weekly refresh. Derived, so safe to rebuild.
- Latest `review_decisions` row joined in for Evidence. Labels and decisions stay unsigned operator metadata, as in the review spec.
- The signed version record is unchanged.

## Ranking

- `sort=security` orders by Evidence then Exposure then Source, with the quality bar as the final tiebreak.
- Filters: exposure tier, evidence tier, "has remote server", "reviewed only".
- Search relevance and the default listing do not read these tiers.

## Not changed

- The listing bar and curation rules.
- Blocks stay human decisions or upstream malware advisories (OSV, registry deletion rules already shipped).
- The scanner and its stored report.

## Acceptance criteria

Signal
- SEC-1: WHEN an item has a stored scan, decisions and source data THE SYSTEM SHALL compute its Exposure, Evidence and Source tiers with deterministic rules and store a reason code for each.
- SEC-2: THE SYSTEM SHALL never compute a tier from a model call, and SHALL never describe an item as safe, verified or secure on the basis of engine output.
- SEC-3: WHEN an item cannot be scanned THE SYSTEM SHALL set Evidence to Not scanned with a cause (remote server, unsupported package, no package, over a cap).
- SEC-4: WHEN a person has not reviewed an item THE SYSTEM SHALL not set Evidence to Reviewed.
- SEC-5: WHEN an advisory lists a vulnerability in an item's package or its dependencies THE SYSTEM SHALL set Source to Advisory open and show the advisory id.

Ranking
- SEC-6: THE SYSTEM SHALL leave default ordering and search relevance independent of every security tier.
- SEC-7: WHEN a reader sorts by security THE SYSTEM SHALL order by Evidence, then Exposure, then Source, then the quality bar, and SHALL leave every listed item in the results.
- SEC-8: WHEN a reader filters by a tier THE SYSTEM SHALL return only matching listed items and SHALL show the filter as applied.

Refresh
- SEC-9: WHEN an item gets a new digest or an engine version changes THE SYSTEM SHALL recompute its tiers and requeue review under SR-14.
- SEC-10: WHEN a week has passed THE SYSTEM SHALL refresh repo health, advisories and provenance for every listed item without reading its archive, and SHALL report how many tiers changed.

Decisions and appeals
- SEC-11: WHEN a reviewer records `ok`, `label` or `block` THE SYSTEM SHALL store who, when, the digest and a reason, and the next signal read SHALL reflect it.
- SEC-12: WHEN a publisher contests a label, flag or block through the issue tracker or the security contact THE SYSTEM SHALL let a reviewer reopen it, and the outcome SHALL be a decision whose reason names the issue or message.

Display
- SEC-13: THE SYSTEM SHALL return the three tiers, their reasons and the check dates in the item's API record.
- SEC-14: THE SYSTEM SHALL show the three badges, the checks run with versions and dates, and the "do not certify" sentence on the item's detail page.
- SEC-15: WHEN an item is flagged, labelled or blocked THE SYSTEM SHALL show a card chip, and WHEN it is none of those THE SYSTEM SHALL show no security chip.
- SEC-16: THE SYSTEM SHALL use no em dashes in any security copy.

## Boundaries

- Always: store a reason with every tier; record failures as Not scanned, never as no findings; run tests and typecheck before committing.
- Ask first: any `terraform apply`, IAM change or secret write; turning on the model pass; changing a badge's tier names or public wording; any backfill run against production.
- Never: hide or rank down an item on a score; use a person's Claude login for any call; show "safe", "verified" or "secure" from engine output; execute scanned content; commit secrets or whole token-shaped fixtures; name competitors in code, commits or PRs.

## Rollout

1. Compute and store signals for every listed item, behind no public surface. Report tier counts and read them with John before showing anything.
2. API fields, then the detail panel, then the card chip. Each is its own PR.
3. Browse filter and sort.
4. Weekly refresh job.

Public wording and the benchmark gate (SR-2) apply: no engine-derived tier appears until the benchmark has run for that engine version.

## Open items

- [NEEDS CLARIFICATION: Exposure tiers for MCP servers with a local package. Does the scanner see enough of an npm or PyPI archive to say "Runs commands", or is every local MCP "Network access" until SR-23 ships?]
- [NEEDS CLARIFICATION: Source tier for provenance. What counts when attestations are missing for most packages today? Measure coverage first.]
- [NEEDS CLARIFICATION: Which reviewer decides appeals, and is there a response time to publish? None given here.]
- [NEEDS CLARIFICATION: Security contact address. It must be a business address, not a personal one.]
- [NEEDS CLARIFICATION: Do the weekly lookups (OSV, provenance, repo health) fit the registry and GitHub rate limits for 68,000 items? Measure a sample.]
- [NEEDS CLARIFICATION: Does Remote server need its own Evidence cause text, since 65% of MCP entries are remote and cannot be scanned? Wording is a public-copy decision for John.]
- Unresolved from the review spec: no labelled set of malicious MCP packages exists, and tool lists from remote servers are not read (SR-27).
