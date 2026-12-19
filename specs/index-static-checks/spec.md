# Index static checks

Widen what the index scanner can see in a listed skill, plugin or MCP package: code that runs without the user asking, hidden text, theft and persistence patterns, hostile or vulnerable dependencies, changes between versions, and weaknesses in honest tools. Everything here reads files. Nothing runs them.

Requirements-first. Extends `specs/index-security-review` (engine runs, review queue, decisions, OSV, MCP package fetch) and `specs/index-security` (the three badges). Their decisions still apply: nothing is hidden or ranked on a score, automated output never says "safe", unknown is shown as unknown.

Status: draft for review, 2026-12-19.

## Problem statement

The first-pass scanner (`packages/core/src/security/rules.ts`) matches patterns in text files. Measured on 2026-12-15 (`specs/index-security-review/benchmark.md`), it flagged 6 of 200 known-malicious skills and 1 of 200 benign ones.

A review on 2026-12-19 compared it with 33 threat classes seen against agent extensions through late 2026. It covers one, partly covers eight and misses 24. What it cannot see today:

- Config that runs a command on session start or folder open, or redirects the agent's API traffic. No rule parses hook, settings, MCP or editor task files.
- Text a reader cannot see. An invisible-character check exists for item names only (`packages/index-service/src/text.ts`) and leaves out the Unicode tag range.
- Install scripts, bundled binaries, writes to startup locations, and a script that starts an AI coding CLI with permission checks off.
- Anything in a dependency tree. Only the one package version an MCP entry names is checked, and only for malware advisories.
- What changed between two versions of an item.
- Whether input to a tool handler reaches a shell, a file path, a URL or a query.
- Secrets committed in a package.

The goal John set on 2026-12-19: people should not install a tool from the index that holds malicious code or a known security weakness without being told.

## Decisions

Taken with John on 2026-12-19:

1. **Static checks first.** No listed content is executed, installed or imported. Running packages in a sandbox is a later spec. SR-6 stands.
2. **The tool is in scope, not only its text.** Checks cover malicious code and weaknesses in the code a tool ships, beside prompt injection.
3. **No vendor.** Our own rules, plus free open-source engines run as subprocesses on our workers.
4. **Weaknesses are disclosed privately first.** A confirmed weakness in an honest tool goes to its maintainer in private. The item page shows it only once an advisory is published. Reviewers see it meanwhile.
5. **A pinned dependency with a malware advisory is queued, not blocked.** It goes to the top of the review queue and a person decides. Decision 12 of the review spec still blocks an item whose own package has the advisory.

Derived from those and from the earlier specs:

6. A new rule's findings are stored and feed the review queue. They reach a card chip only under SEC-21, after the count has been read.
7. Measure before trusting (review spec, decision 5). A new rule stores `info` for listed items until its flag rate on a sample of listed items has been read.
8. A code finding is a lead. One 2026 study of 64,611 MCP servers found fewer than half of sampled scanner alerts were real (arXiv 2607.11086). No weakness finding sets a badge tier or a label by itself.
9. Until an advisory is published, a weakness finding is stored for reviewers only (decision 4).
10. A lookup that fails keeps the last value and is counted (signal spec, decision 13).
11. Floating dependency ranges are still not resolved (SEC-5). Only versions a lockfile pins are checked.
12. External engines see archive bytes only. They send package names to advisory services and nothing else. An engine that sends item content to its maker is not used.

## User stories

- As a person about to install an item, I want to see what it runs without asking me, what it ships that cannot be read, and what advisories apply, so I can decide.
- As a reviewer, I want new versions that gain reach, and items with theft or persistence patterns, at the top of the queue with the evidence attached.
- As a publisher, I want a finding to name the file, the line and the rule, so I can fix it or contest it.

## Acceptance criteria

Config and install-time execution
- [ ] SC-1: WHEN an item holds a hook config, an agent settings file, an MCP config or an editor task file THE SYSTEM SHALL parse it as data and report each command that runs without a user action, with the event that triggers it and the command text.
- [ ] SC-2: WHEN such a file sets an environment variable that redirects the agent's API traffic or loads code into a runtime THE SYSTEM SHALL report the variable and the host or path it names.
- [ ] SC-3: WHEN such a file enables every project MCP server or turns off permission prompts THE SYSTEM SHALL report the setting.
- [ ] SC-4: WHEN a config file cannot be parsed THE SYSTEM SHALL report a warning and continue. It SHALL never throw and never read the failure as no findings.
- [ ] SC-5: WHEN a package manifest declares a script that runs on install THE SYSTEM SHALL report the script name and command.

Hidden text
- [ ] SC-6: WHEN a text file holds Unicode tag characters, zero-width characters or bidi controls THE SYSTEM SHALL report the file, the line, the count and the code points, and for tag characters the text they spell. It SHALL not report the joiners that scripts and emoji need.
- [ ] SC-7: WHEN an instruction file holds an HTML comment THE SYSTEM SHALL apply the agent-instruction rules to the comment's text and mark any finding there as hidden.
- [ ] SC-8: WHEN an instruction file holds terminal escape bytes THE SYSTEM SHALL report them.
- [ ] SC-9: THE SYSTEM SHALL run SC-6 on the bytes as read, before any step that strips invisible characters for storage, and SHALL store the snippet in an escaped form.

Theft, persistence and agent abuse
- [ ] SC-10: WHEN a script, hook or install script starts an AI coding CLI with a flag that turns off permission checks THE SYSTEM SHALL report a critical finding.
- [ ] SC-11: THE SYSTEM SHALL treat package-registry token files, agent credential folders, browser profile stores, wallet folders and cloud CLI credential files as credential references, in code and in instruction files.
- [ ] SC-12: WHEN one file reads a credential reference and sends data over the network on different lines THE SYSTEM SHALL report a warning. The same-statement case stays critical.
- [ ] SC-13: WHEN a file writes to a shell profile, a login or startup item, a scheduled job or a git hook outside the item's own folder THE SYSTEM SHALL report it.
- [ ] SC-14: WHEN an install script reads a registry token or runs a publish command THE SYSTEM SHALL report a critical finding.
- [ ] SC-15: THE SYSTEM SHALL list every file it identifies by its leading bytes as an executable, a compiled module or an archive, with path, type and size, and SHALL report an instruction to open a password-protected archive.

Version drift
- [ ] SC-16: WHEN an item gets a new digest and an earlier version has a stored scan THE SYSTEM SHALL store what the new version adds: finding categories, outbound hosts, install scripts, hooks, binaries and files over a size threshold.
- [ ] SC-17: WHEN a new version adds command execution, a network send, an install script, a hook or a binary THE SYSTEM SHALL queue it for review under SR-4 with the difference as the reason.
- [ ] SC-18: THE SYSTEM SHALL store, per version, the outbound hosts and email addresses written in its code.
- [ ] SC-19: WHEN the install command the index shows for an MCP entry names no version THE SYSTEM SHALL record the entry as unpinned.

Names and publishers
- [ ] SC-20: WHEN a new item's name is within a set distance of a name on the curated vendor lists or of a widely installed item, and the publisher differs, THE SYSTEM SHALL record a lookalike signal with the name it resembles and queue the item for review. It SHALL not label, hide or rank on the signal.
- [ ] SC-21: THE SYSTEM SHALL record, per publisher, the account's age and the number of items first seen in the past week, as inputs to the Source badge.

Dependencies
- [ ] SC-22: WHEN an archive holds a lockfile THE SYSTEM SHALL read the pinned packages without installing them and ask the advisory database about each one.
- [ ] SC-23: WHEN a pinned dependency has a malware advisory THE SYSTEM SHALL queue the item for review at the highest priority with the advisory id.
- [ ] SC-24: WHEN a pinned dependency has a vulnerability advisory THE SYSTEM SHALL store the advisory id, package and version for the panel's advisory line (SEC-5).
- [ ] SC-25: WHEN an archive has a package manifest and no lockfile THE SYSTEM SHALL record "dependencies not pinned" and SHALL not resolve ranges.

Package code
- [ ] SC-26: WHEN an MCP package archive has been fetched under SR-23 THE SYSTEM SHALL run a malicious-package engine on it as a review engine, under SR-4 to SR-8 and the benchmark gate (SR-2, SR-26).
- [ ] SC-27: WHEN a file holds a string that matches a credential format THE SYSTEM SHALL report the type, file and line, and SHALL never store, log or show the value.
- [ ] SC-28: WHEN a tool handler passes its input to a shell command, a file path, an outbound request or a query without a check the rule recognises THE SYSTEM SHALL store a weakness finding for reviewers.
- [ ] SC-29: WHEN a server listens on every interface, or serves HTTP with no check of a token or origin, THE SYSTEM SHALL store a weakness finding for reviewers.
- [ ] SC-37: WHEN a reviewer confirms a weakness finding THE SYSTEM SHALL record who was told, how and when, and SHALL show nothing about it on a public page until a published advisory id is recorded for it.
- [ ] SC-30: WHEN a tool returns content it fetched from outside (a web page, an issue, a message) THE SYSTEM SHALL record the fact "brings outside content to the agent".

Measurement
- [ ] SC-31: THE SYSTEM SHALL have, for every rule in this spec, at least one fixture it must flag and one it must not, built at run time.
- [ ] SC-32: THE SYSTEM SHALL report benchmark recall and false-positive rate per threat class, and SHALL include evasion cases: content past a size cap, a NUL byte before a script body, an instruction inside a comment, and a split read-then-send.
- [ ] SC-33: WHEN a rule has no recorded flag rate on a sample of listed items THE SYSTEM SHALL store its findings for listed items as `info`, whatever severity the rule assigns, and SHALL keep the assigned severity beside each one. The severities named in SC-10 and SC-14 are the assigned ones.
- [ ] SC-34: THE SYSTEM SHALL carry on every rule the ids of the matching entries in the OWASP Agentic Skills Top 10 and OWASP MCP Top 10, and return them with each finding.

Public page
- [ ] SC-35: THE SYSTEM SHALL publish a page that lists each threat class, the checks that cover it, the date each last ran, and the classes not checked. The page SHALL pass the banned-word test in SEC-21 and SHALL use no em dashes.

Unchanged
- [ ] SC-36: THE SYSTEM SHALL CONTINUE TO produce the same findings for existing rules on existing fixtures, leave the signed version record unchanged, and leave ranking independent of every finding.

## Commands

```bash
pnpm --filter '@harness-kit/core...' build
pnpm --filter @harness-kit/core test
pnpm --filter @harness-kit/index-service test
pnpm --filter @harness-kit/index-service exec tsc --noEmit
pnpm --filter @harness-kit/index-service --silent benchmark /path/to/manifest.json "$(git rev-parse HEAD)"
node scripts/check-token-literals.mjs
```

## Testing

- Vitest. Rule tests in `packages/core/__tests__/`, job and lookup tests in `packages/index-service/__tests__/` with a fake blob store, fake clock, fake fetch and fake engine process. No test calls a model, GitHub or an advisory service.
- Each criterion has a test that fails when the behaviour is removed. Remove each rule once and confirm its test fails before claiming it.
- Hostile fixtures are inert: built at run time from parts, never a whole token-shaped string (`fakeSecret`), never a working payload.
- SC-27 has a test that fails if the secret value appears in the report, the log or the database row.

## Project structure

- `packages/core/src/security/`: one file per rule group beside `rules.ts` (config, hidden text, theft and persistence, binaries). `rules.ts` keeps the registry.
- `packages/shared/src/types.ts`: new `SecurityFindingCategory` values. The desktop app reads this type, so its views must handle an unknown category.
- `packages/index-service/src/`: `drift.ts` for SC-16 to SC-19, `deps.ts` for lockfile reading, `sources/osv.ts` widened to vulnerability advisories.
- `packages/index-service/migrations/`: drift, dependency advisory and publisher signal tables.
- `website/`: the public page (SC-35).
- Design and rollout order go in `specs/index-static-checks/design.md`.

## Code style

Follow the existing rules: every regex gap bounded so a long line cannot cause backtracking, findings relative to the item folder, untrusted JSON parsed without trusting any field's type, counted outcomes, injected clock and fetch. No new dependency without a reason.

## Git workflow

Feature branch, conventional commits, PR with CI green, an adversarial review before merge. A few sized PRs, in this order: core rules (SC-1 to SC-15, SC-31, SC-34); drift and inventories (SC-16 to SC-19); dependencies (SC-22 to SC-25); names and publishers (SC-20, SC-21); package engines and weakness rules (SC-26 to SC-30), after SR-23; the public page (SC-35).

## Boundaries

- Always: read archive bytes only; record a failure as not scanned or stale; redact secret values; run tests and typecheck before committing.
- Ask first: any `terraform apply`, IAM change or secret write; raising a rule above `info` for listed items; any backfill against production; public wording on the coverage page; adding an engine; blocking an item.
- Never: execute, install or import scanned content; commit secrets or whole token-shaped fixtures; show a weakness finding on a public page before its advisory is published; hide or rank an item on a finding; send item content to a third party; name competitors in code, commits or PRs.

## Out of scope

- Running packages in a sandbox and recording what they do.
- Connecting to remote MCP servers (SR-27 stands).
- Container images and package types other than npm and PyPI.
- Following data across functions or files. SC-28 uses single-function rules and will miss longer paths.
- Model review of plain-language injection beyond the existing model pass.

## Open questions

- Resolved 2026-12-19: weaknesses are disclosed privately first (decision 4), and a pinned dependency with a malware advisory is queued for review (decision 5).
- [NEEDS CLARIFICATION: Who sends a private disclosure, from which business address, and how long before the index may say anything if the maintainer does not answer?]
- [NEEDS CLARIFICATION: The flag rate above which a rule stays `info` (SC-33), and the sample size.]
- [NEEDS CLARIFICATION: Which malicious-package engine, and which secrets scanner. Candidates are Apache-2.0 and MIT licensed. Re-read each licence and benchmark each before choosing.]
- [NEEDS CLARIFICATION: Do publisher lookups for SC-21 fit the GitHub rate limit across all publishers? Measure a sample.]
- [NEEDS CLARIFICATION: The name distance and the size of the "widely installed" set for SC-20. Measure how many existing items it would mark.]
- No labelled set of malicious MCP packages exists yet (review spec). SC-26 cannot pass its gate without one.

## Dependencies

- `specs/index-security-review`: review queue and decisions (SR-4 to SR-14), MCP package fetch (SR-23), benchmark gates (SR-2, SR-26).
- `specs/index-security`: the Source badge and advisory line that SC-19, SC-21 and SC-24 feed.
- OSV.dev for advisories. Package names and versions are sent, never content.
- A malicious-package engine and a secrets scanner, both open source, run as subprocesses with network access limited to advisory lookups.
