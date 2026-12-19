# Index security signal: design

Requirements-first. Builds on `specs/index-security-review` (engine runs, review queue, labels, blocks, OSV) and `specs/index-quality` (the listing bar). It adds how an item's security is summarised, ranked and shown. It does not change what that spec decided: nothing is hidden on a score, offensive-security skills are labelled, engine output never says "safe".

Status: draft, revised after an adversarial review on 2026-12-18. Decisions 1 to 8 taken with John on 2026-12-18; the review fixes are derived from them and from the review spec.

## Problem

The index lists about 68,300 entries. Security data exists in pieces: a first-pass scan (`critical`, `warnings`, `passed`, `not_scanned`), permissions from that scan, OSV malware blocks, a planned engine review and queue. A reader sees none of it as one answer. A scan severity cannot tell an attack playbook from a tool doing normal work, and 65% of MCP entries are remote-only and cannot be scanned.

The site already shows a `verified` trust tier (`packages/marketplace-data/src/trust.ts`: a `passed` scan maps to `verified`), a "Verified" filter and a "Verified first" sort (`website/components/marketplace/MarketplaceBrowser.tsx`). That contradicts "engine output never says safe". This design retires it.

## Decisions

1. **The reader is the installer.** The signal answers "what can this touch, has anything raised a flag, and who made it?". Reviewer and publisher views come from the same data.
2. **Three badges, no single number.** A number implies precision the checks do not have. Each badge has a few plain tiers.
   - **Exposure**: what the item can reach. Derived from declared and scanned permissions only.
   - **Evidence**: what checks found and whether a person looked.
   - **Source**: who made it and how it was built.
3. **Rules only.** Badge tiers come from deterministic rules over stored data. The engine model pass (review spec, decision 7) fills the review queue through an API key in Secret Manager and never sets a tier. No model call uses a person's Claude login.
4. **Ranking is unchanged.** Default order and search relevance stay the quality bar and stars. Security adds filters and no sort. Nothing sinks, by default or by choice, on a scan or a score.
5. **Inputs.** Scan permissions and findings; remote URL versus local package; repo health and publisher (archived, last push, official or vendor namespace, bulk publisher); provenance (npm and PyPI attestations, pinned versus floating refs); OSV advisories on the named package version.
6. **Appeals.** A publisher contests through a public GitHub issue on the index repo or a security email, their choice. A reviewer records the outcome as a new decision that supersedes the old one and carries the issue or message reference.
7. **Cadence.** Full rules run on a new digest or engine version. A weekly cheap refresh re-reads repo health, advisories and provenance without reading archives.
8. **Surface.** API fields on every item; a detail-page panel; a card chip for items that need a warning; browse filters.

Derived from the review:

9. **Unknown is a tier.** A tier built on missing data says Unknown or Not scanned, never "none". Exposure "None found" requires a scan that ran and known permissions (`permissions_known`, true for plugins only today; skills and failed scans are Unknown).
10. **Retire "verified".** The `verified` trust tier, its filter and its sort leave the site when the panel ships. The Evidence badge replaces them.
11. **Source trust comes from lists, not popularity.** Official and Known publisher are set only from curated lists (`OFFICIAL_REPOS`, the vendor namespaces) and verified registry namespaces, never from stars or name matches. A copy (`markCopies`) gets its own Source and does not inherit its original's.
12. **Exposure comes from the package; remote is a flag.** When a registry entry has both a package and a remote URL, Exposure is what the package scan found, and "Remote endpoint" is a separate flag shown beside it. A remote-only entry has Exposure Unknown plus the flag.
13. **Failure keeps the last value.** A failed or rate-limited lookup keeps the previous value, marks the input stale, and is counted. With no previous value the input is Not checked, never "Unverified" or "no advisory".
14. **Labels outlive digests but not the facts.** A label or block persists until an operator changes it. `ok` applies to its digest only (review spec, decision 6). When the current digest is Flagged and the label was set on a different digest, Evidence reads "Labelled (earlier version), Flagged".
15. **Decisions key on the item.** `review_decisions` rows key on the item with a nullable digest, so remote-only entries (no digest) can carry labels, blocks and appeals. An `ok` on a null digest expires when the entry's registry version or remote URL changes.

## Badge tiers

| Badge | Tiers (draft) | Set by |
|---|---|---|
| Exposure | Unknown, None found, Reads environment, Writes files, Network access, Runs commands | Highest capability the scan or declaration shows. Unknown only rules out None found: detected capabilities still raise the tier, so a skill that runs shell commands is Runs commands even when its other permissions are unknown. None found needs a scan that ran and known permissions. A remote-only entry is Unknown. Remote endpoint is a flag, not a tier. |
| Evidence | Not scanned (with cause), No findings from these checks, Flagged by automated checks, Reviewed, Labelled, Blocked | First-pass status, engine recommendation, then decisions: `ok` for the current digest, and the latest label or block on any digest. |
| Source | Official, Known publisher, Not on a curated list, Archived or quiet repo, Not checked | Curation lists, verified registry namespace, repo health, provenance. Not checked: the lookup has failed and has no earlier value. |

Open advisories are a separate line on the panel, not a Source tier: "OSV advisory on <package>@<version>: <id>". They are a vulnerability fact, not a statement about who made the item.

Flagged by automated checks: the first-pass scan is `critical` or `warnings`, or an engine rated it high or critical (only once the engine's benchmark has passed, SEC-25), and no `ok` decision covers this digest.

Evidence never reaches Reviewed from engines alone. Blocked beats Labelled, which beats Flagged and No findings. A Labelled item whose current digest is Flagged shows both (decision 14).

[NEEDS CLARIFICATION: exact tier names, and whether provenance is a Source tier or a separate panel line.]

## Data

- `security_signals`: one current row per item, with a nullable digest (remote-only MCP entries have none), the three tiers, the Remote endpoint flag, reason codes, an inputs hash, `computed_at`, and per input a `checked_at` and a stale flag. "Current version" is the latest listed version, or the registry's named version for MCP.
- `security_signal_history`: an append-only row each time a tier changes, so a weekly refresh does not erase why a tier moved.
- Decisions come from `review_decisions`, keyed by item with a nullable digest (decision 15). Reopening an appeal is a new decision that supersedes the old one and carries an appeal reference.
- The signed version record is unchanged. Labels and decisions stay unsigned operator metadata.
- Signals are derived and safe to rebuild. Items that are blocked or unlisted keep their last row; see Display.

## Ranking

- Default order and search relevance ignore every security tier.
- No sort uses a security tier. A sort that puts Flagged below clean items and Not scanned last would rank on the scan, and would put labelled offensive-security items first.
- Filters: Exposure tier, Evidence tier, "has remote endpoint", "reviewed only". A filter narrows the list; it never reorders it.

## Not changed

- The listing bar and curation rules.
- Blocks stay human decisions or upstream malware advisories (OSV, registry deletion rules already shipped).
- The scanner and its stored report.

## Acceptance criteria

Signal
- SEC-1: WHEN an item has a stored scan, decisions and source data THE SYSTEM SHALL compute its Exposure, Evidence and Source tiers with deterministic rules and store a reason code for each.
- SEC-2: THE SYSTEM SHALL never compute a tier from a model call, and SHALL never describe an item as safe, verified or secure on the basis of engine output.
- SEC-3: WHEN an item cannot be scanned THE SYSTEM SHALL set Evidence to Not scanned with a cause (remote server, unsupported package, no package, over a cap) and Exposure to Unknown.
- SEC-4: WHEN a person has not reviewed an item's current digest THE SYSTEM SHALL not set Evidence to Reviewed.
- SEC-5: WHEN an advisory lists a vulnerability in an item's named package version THE SYSTEM SHALL show the advisory id on the panel, and SHALL record the date the lookup ran. It SHALL not resolve floating dependency ranges.
- SEC-6: WHEN a scan did not run, or permissions are not known, THE SYSTEM SHALL not set Exposure to None found, and SHALL still raise Exposure to any capability the scan detected.
- SEC-7: THE SYSTEM SHALL set Official and Known publisher only from curated lists and verified registry namespaces, and SHALL give a copy its own Source.
- SEC-8: WHEN a registry entry has a package and a remote URL THE SYSTEM SHALL set Exposure from the package scan and show Remote endpoint as a separate flag, and WHEN it has only a remote URL THE SYSTEM SHALL set Exposure to Unknown with that flag.
- SEC-9: WHEN a decision is a label or block THE SYSTEM SHALL keep it across new digests until an operator changes it, and WHEN a decision is `ok` THE SYSTEM SHALL apply it to its digest only. WHEN the current digest is Flagged and the label was set on another digest THE SYSTEM SHALL show "Labelled (earlier version), Flagged".

Ranking
- SEC-10: THE SYSTEM SHALL leave default ordering and search relevance independent of every security tier.
- SEC-11: THE SYSTEM SHALL offer no sort by any security tier.
- SEC-12: WHEN a reader filters by a tier or flag THE SYSTEM SHALL return only matching listed items in their existing order and SHALL show the filter as applied.

Refresh
- SEC-13: WHEN an item gets a new digest or an engine version changes THE SYSTEM SHALL recompute its tiers and requeue review under SR-14.
- SEC-14: WHEN a week has passed THE SYSTEM SHALL refresh repo health, advisories and provenance for every listed item without reading its archive, and SHALL report how many tiers changed and how many lookups failed.
- SEC-15: WHEN a lookup fails or is rate limited THE SYSTEM SHALL keep the previous value, mark it stale, and SHALL show Source or the advisory line as stale once an input is older than 14 days. WHEN there is no previous value THE SYSTEM SHALL set the input to Not checked.
- SEC-16: WHEN a tier changes THE SYSTEM SHALL append a history row with the old tier, the new tier and the reason code.

Decisions and appeals
- SEC-17: WHEN a reviewer records `ok`, `label` or `block` THE SYSTEM SHALL store who, when, the digest and a reason, and the next signal read SHALL reflect it.
- SEC-18: WHEN a publisher contests a label, flag or block through the issue tracker or the security contact THE SYSTEM SHALL let a reviewer record a new decision that supersedes the old one and carries the issue or message reference.

Display
- SEC-19: THE SYSTEM SHALL return the three tiers, their reasons, the check dates and the stale flags in the item's API record.
- SEC-20: THE SYSTEM SHALL show the three badges, the checks run with versions and dates, and the sentence "Automated checks find known patterns. They do not certify an item." on the item's detail page.
- SEC-21: WHEN an item's first-pass scan is critical, or it is Labelled, Blocked, has an open advisory, or has Exposure of Runs commands THE SYSTEM SHALL show a card chip naming the cause, and WHEN its Evidence is Not scanned THE SYSTEM SHALL show a neutral "Not scanned" chip. Items with only warnings get no chip until the count has been read (open items). No card or panel text SHALL contain a word on the banned list (safe, verified, secure, trusted, certified, clean), checked by a test over those strings.
- SEC-22: THE SYSTEM SHALL show the Blocked tier on the item's detail page and the security notice page only. A blocked or unlisted item keeps its last signal row and is not computed again until relisted.
- SEC-23: WHEN the panel ships THE SYSTEM SHALL remove the `verified` trust tier, the "Verified" filter and the "Verified first" sort from the first-party catalog page (`MarketplaceBrowser`, built from `marketplace-data`) and show that page's Evidence badge and filters in their place, and the new chip SHALL replace the SR-19 chip, not sit beside it. The 68,000-entry index page (`IndexBrowser`) has no such control to remove.
- SEC-25: THE SYSTEM SHALL not use engine output in Evidence until the benchmark has passed for that engine version (SR-2), and for MCP packages until the MCP benchmark has passed (SR-26).
- SEC-24: THE SYSTEM SHALL use no em dashes in site-authored security copy. Reviewer-written reasons and appeal text are out of this check.

## Boundaries

- Always: store a reason with every tier; record failures as Not scanned or stale, never as no findings; run tests and typecheck before committing.
- Ask first: any `terraform apply`, IAM change or secret write; turning on the model pass; changing a badge's tier names or public wording; any backfill run against production.
- Never: hide or rank down an item by default or on a score; use a person's Claude login for any call; show "safe", "verified" or "secure" from engine output; execute scanned content; commit secrets or whole token-shaped fixtures; name competitors in code, commits or PRs.

## Rollout

1. Compute and store Exposure, Source and first-pass Evidence for every listed item, behind no public surface. Report tier counts and the chip count (SEC-21), and read them with John before showing anything.
2. The weekly refresh job (SEC-14, SEC-15), so Source and advisories are not stale on day one. Reuse the crawler's weekly full walk (SR-20) for advisories.
3. API fields, then the detail panel (with the `verified` retirement, SEC-23), then the card chip (replacing SR-19's). Each is its own PR. These use first-pass Evidence only, and the panel says which checks ran.
4. Browse filters.
5. The review engine and its benchmark gate (SR-1, SR-2, SEC-25), independent of steps 3 and 4. Engine-derived Evidence appears only after the benchmark has run for that engine version.

## Step 1 as built

`src/signals.ts` computes the badges and `admin signals [--apply]` counts them (dry run) or stores them. Differences from the text above:

- Exposure reads the scan's stored capability facts (`report.facts.access`). The `files` tier covers reading as well as writing, so its public name must say both.
- Evidence has no Reviewed or Labelled yet: the review store does not exist.
- Exposure also reads the report's declared permissions and findings (`report.permissions`), so a declared capability raises the tier.
- Not scanned causes: remote server, package not scanned, unsupported package type, no package, not read yet, not scanned yet, scan failed.
- The crawler stores how many remotes and packages the registry lists (`mcp_offers`), since install validation drops some. Counts fill in within one weekly full walk after migration 021, so read the tier counts after that.
- A repo GitHub says is gone reads as Archived or quiet, with reason `gone`.
- The inputs hash and per-input `checked_at` arrive with the weekly refresh (step 2).
- The chip count has no advisory cause until step 2.

## Open items

- [NEEDS CLARIFICATION: Exposure tiers for MCP servers with a local package. Does the scanner see enough of an npm or PyPI archive to say "Runs commands", or is every local MCP "Network access" until SR-23 ships?]
- [NEEDS CLARIFICATION: Source tier for provenance. What counts when attestations are missing for most packages today? Measure coverage first.]
- [NEEDS CLARIFICATION: Which reviewer decides appeals, and is there a response time to publish? None given here.]
- [NEEDS CLARIFICATION: Security contact address. It must be a business address, not a personal one.]
- [NEEDS CLARIFICATION: Do the weekly lookups (OSV, provenance, repo health) fit the registry and GitHub rate limits for 68,000 items? Measure a sample.]
- [NEEDS CLARIFICATION: Public wording for the Remote endpoint flag and the Not scanned causes, since 65% of MCP entries are remote and cannot be scanned. A public-copy decision for John.]
- [NEEDS CLARIFICATION: How many items would the chip in SEC-21 mark, including Runs commands for skills? The first-pass scan alone marks about 3,700 (98 critical, about 3,600 with warnings). Read the count at rollout step 1 before choosing whether warnings alone get a chip.]
- Unresolved from the review spec: no labelled set of malicious MCP packages exists, and tool lists from remote servers are not read (SR-27).
