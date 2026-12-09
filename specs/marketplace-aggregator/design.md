# Marketplace aggregator

**Workflow:** Requirements-First. **Status:** draft design, 2026-12-07, revised after adversarial review; awaiting John's approval.
**Related:** [HEP-8 Registry layer](https://github.com/harnessprotocol/harness-protocol/blob/main/heps/hep-0008-registry-layer.md), [desktop-plugin-apply](../desktop-plugin-apply/spec.md) (installer bridge), `packages/marketplace-data` (static generator), `website/lib/marketplace/data.ts` (`MarketplaceSource` seam), `augustino-platform` (all GCP Terraform).

## Why

The marketplace lists only our own 17 plugins. Skill and plugin directories now exist across the ecosystem, and we cannot keep a hand-maintained copy of them current. John wants the harness-kit marketplace to be the place people go for skills, plugins, MCP servers and workflows from every source: browse them in one place, install any of them from the Harness Kit app, and see what is new or changed.

What we add beyond listing: a scan of everything indexed, installs that are checked against what we scanned, and one definition per install. An install is a pinned entry in the user's `harness.yaml`, and harness-kit compiles it into Claude Code, Copilot, Codex, Pi and OpenCode. The marketplace becomes a front end for harness-kit's config format rather than a separate install system.

## Goals

- One browse and search surface covering our catalog plus three outside sources.
- Install from the desktop app or the CLI into all five harnesses, by adding one pinned entry to `harness.yaml`.
- Workflows: named bundles of skills, plugins and settings that install in one step.
- A "What's new" view: new items and new versions since a given time.
- Scan results for every item we can scan, worded for what the scan actually checks.
- Index refresh without human upkeep, and a way to pull a bad item fast.

## Non-goals

- Hosting or mirroring item content. We store location, hash, metadata and a short excerpt; clients fetch from the source.
- Accounts, ratings, reviews or a publishing UI in v1.
- Scraping directory sites with no public API (skills.sh, claudemarketplaces.com, claudepluginhub.com). We may link to them.
- Changing the private org registry (`packages/registry-service`).
- Being the normative HEP-8 reference registry (see below).

## Anti-goals (failure even if it works)

- The app installs bytes other than the ones we scanned and showed the user.
- A compromised webview, or a compromised index, can get something installed that the user did not see in the native dialog.
- A scan badge implies safety the scan cannot support.
- One hostile repo can stall or poison the crawl.
- A bad item, once found, stays installable or stays unflagged on machines that have it.
- The index needs manual curation to stay correct.

## Threat model

| Actor | What they can do | What stops them |
|---|---|---|
| Compromised webview (XSS, bad dependency) | Call any Tauri command with any arguments | Third-party installs take only an item id; Rust resolves, verifies and confirms. Raw-argument installs stay pinned to `CATALOG_SOURCE`. |
| Compromised index (API, database or crawler) | Serve any item record | Records are signed with a key the runtime cannot read; the app pins the API host and the public key. The dialog shows the repo and commit Rust actually downloads. |
| Hostile publisher | Publish real, correctly hashed, malicious content | Nothing technical; scans warn only (John's call). Mitigations: honest scan wording, full critical findings in the dialog, a second click on criticals, publisher context (repo age, first seen, owner), and the blocklist for takedown. |
| Lookalike publisher | Copy a popular name | `owner/repo` on every card and dialog, reserved first-party names, near-duplicate name flags. |

## Sources (v1)

| Source | How we read it | Kinds | v1 install |
|---|---|---|---|
| harness-kit catalog | existing `marketplace.json` | plugins, profiles | yes (unchanged path) |
| GitHub plugin marketplaces | repos with `.claude-plugin/marketplace.json`, from seed lists plus incremental search | plugins (and the skills inside) | yes |
| Standalone skill repos | repos with `SKILL.md` folders, same discovery | skills | yes |
| Official MCP Registry | its public read-only REST API, polled about hourly | MCP servers | browse and copy config only; install in a later phase |
| Workflows | `harness.yaml` fragments (`kind: fragment`) in indexed repos, plus bundles we publish | skills, plugins, settings as one unit | yes |

**MCP install is deferred** because an MCP entry runs an npm or Python package at every agent start, the package identity comes from a self-published registry, and we cannot scan it. A later phase adds install as a pinned `mcp-servers` entry in `harness.yaml` (core already verifies MCP `integrity` pins), with the full command and env vars in the dialog and the registry's namespace-verified status.

## Approaches considered

- **A. Static site, nightly rebuild.** Rejected: updates lag a day, the generated JSON and in-browser search do not scale to the MCP Registry's size, and the app has nothing live to query.
- **B. Index service on GCP. Chosen.** Scheduled crawl into Postgres; a small signed read API for the website and the app. The updates feed is a diff between crawls.
- **C. Extend `registry-service`.** Rejected: it models private, authenticated uploads per organization; a public crawled catalog would share its database and auth surface.

## Relationship to HEP-8

The read API follows HEP-8's shapes where they overlap (`/api/v1/plugins`, `/verify`, an append-only event log), but v1 is not the normative reference registry: no `POST /register`, no `owner/repo@ref` ids, no hosting at harnessprotocol.io. Becoming the reference registry is a later step with its own spec. We honor an author opt-out: a repo with `.harness-noindex` at its root, or an author request by issue, gets delisted with a log entry.

## Design

### Components

1. **Crawler** (Cloud Run job, Cloud Scheduler). Discovers candidates, fetches metadata and archives, computes tree hashes, records versions and events. Holds the GitHub token and database write access.
2. **Scanner** (separate Cloud Run job). Receives archives from the crawler through a bucket, runs the scanner, writes results back through a narrow queue table. Holds no GitHub token and no database login beyond that table.
3. **Signer** (separate step with a Cloud KMS asymmetric key). Signs each item version record: item id, item kind, repo, path, commit, tree hash, scan summary, license. The crawler and API service accounts have no KMS sign permission.
4. **Index database** (Cloud SQL Postgres). Items, versions, scans, sources, events, blocklist. Postgres full-text search for v1.
5. **Read API** (Cloud Run service). Read-only, public, edge-cached. Serves signed records, search, the event feed, and the signed blocklist.
6. **Website.** `RemoteSource` reads the API. This is a page rework, not a drop-in: nothing calls `getMarketplace()` today, pages read generated JSON at build time, and item pages are prerendered (`output: 'export'` + `generateStaticParams`). The build also prerenders the top-ranked items and emits a sitemap from the API. Other remote item pages render client-side. If the API is down, the site shows our catalog and the last cached response with a banner. `MarketplaceSource` types widen to cover skills and MCP servers.
7. **Desktop app.** Browse, updates and install, through a new Rust command (below).

### Item identity, versions and dedupe

- **Identity** is `owner/repo` + path to the item's root, after resolving a marketplace's `plugin.source` to the repo it points at. The listing marketplace is recorded as a source.
- **A version** is a commit of that item with its tree hash. Identity never includes the commit.
- **Tree hash:** reuse core's `skillDirectoryDigest` (`packages/core/src/import/read-skills.ts:59`), the digest `harness.yaml` `integrity.sha256` pins already use, so the index hash and the profile pin are the same value. It sorts paths with `localeCompare`, which depends on locale; the builder switches it to a byte-order sort (and migrates any existing pins) before Rust reimplements it against shared test vectors. Symlinks and hardlinks reject the version.
- **Dedupe:** items with identical tree hashes collapse into one card listing every repo, with the oldest as primary. Forks of an indexed repo are not shown as new items unless their tree differs.
- **Update events:** a new version only when the tree hash of installed files changes; README-only changes in plugin roots do not raise an event.

### Discovery and crawl budget

- Code search caps at 1,000 results per query with tight per-minute limits, so it only finds new candidates; it is not the enumeration.
- Enumeration starts from seed lists (repos and marketplaces we add by hand, plus repos listed inside indexed marketplaces) and grows from what each crawl finds.
- Unchanged repos cost one conditional request on the default branch (ETag); only changed repos fetch a tree or archive.
- Hard per-item caps: archive size, file count, per-file size, depth, wall-clock. Over a cap, the version records `skipped: <reason>`.
- Targets to set in the plan, measured in the first crawl: items at launch, crawl duration, API calls per run, monthly GitHub call budget.

### Scanning

- `scanPlugin` today refuses a folder without `.claude-plugin/plugin.json` (`scanner.ts:62`), reads only `hooks/ scripts/ skills/ agents/` plus root, and only `.sh .py .js .ts .md` (`scanner.ts:154`). It changes to:
  - A manifest-less entry point for standalone skills; permissions are reported as unknown when there is no manifest.
  - Scan every file in the item tree. Text files get rules; binaries and unknown types are counted as "not scanned".
  - Skill rules aimed at the actual risk in SKILL.md: instructions to run shell commands, fetch and execute remote content, read credentials, or override the user.
  - A fuzz check that rules do not hang on large inputs.
- **Wording.** The result is "No known patterns found", "N warnings" or "N critical findings", always with "M of N files scanned". Never "passed" or "safe". Items without content show "Not scanned".
- **Scan quality.** Run the scanner over a corpus of known-bad skills and plugins and publish the detection rate on the site, so the badge claims only what it can support.

### Install from the app (decisions: warn only, never block; all five harnesses; whole skill folders)

**Install is a `harness.yaml` entry, not a folder write.** HEP-4 already gives `harness.yaml` a top-level `skills:` list with `source` and `integrity.sha256`; `packages/core/src/compile/skills.ts` already copies each declared skill into every target's folder; `verifyHarnessIntegrity` already refuses bytes that do not match a pin. The marketplace uses that path end to end. The skill is defined once; each harness's folder is generated output.

**One new Rust command, `install_indexed_item(item_id, version, scope)`:**

1. Fetch the signed record from the pinned API host; verify the signature against the public key compiled into the app. Fail closed.
2. Check the signed blocklist. A blocked item does not install.
3. Download the archive for the recorded commit from GitHub directly, check caps, reject symlinks, compute the digest, compare to the signed hash. Mismatch aborts.
4. Show the native confirm dialog: `owner/repo`, path, commit, first seen, repo age, license, the `harness.yaml` entry it will add, which harnesses it reaches, scan summary with "M of N files scanned", and every critical finding in full. Any critical finding needs a second confirmation. Descriptions from the index are shown as quoted, untrusted text.
5. Write the verified folder once into a content-addressed store, `~/.harness/cache/resources/<sha256>/content`.
6. Add the entry to the personal profile `~/.harness/harness.yaml` (or the project's `harness.yaml` for project scope) through the existing guarded write path: `name`, `source: owner/repo/path@commit`, `integrity.sha256`. Then run compile, which resolves the source from the store and verifies the pin before writing any target.

```yaml
skills:
  - name: pdf-forms
    source: someone/skills/pdf-forms@3f9c2e1
    integrity:
      sha256: 9b1d…
```

- **Uninstall** removes the entry and recompiles; compile deletes the generated copies it owns. This replaces the unpack ledger and the `unpack.ts:84` read-back gap.
- **Update** changes the pin to a newer verified version and recompiles.
- **Portability:** the same profile works on another machine and through harness-share; compile re-fetches by pin and verifies.
- **Copies, not symlinks:** not every harness is known to follow a symlinked skill folder. Targets that share `.agents/skills` (Codex, OpenCode, possibly Copilot) get one copy between them.
- `harness.yaml` in the personal profile sets `policy.require-integrity: true` for marketplace installs, so an unpinned edit fails compile.

The existing `run_plugin_installer` keeps its raw-argument shapes pinned to `CATALOG_SOURCE`. Third-party installs never go through it from the webview.

**Per harness:**

| Harness | Skills | Plugins |
|---|---|---|
| Claude Code | compiled into `.claude/skills` (compile gains a Claude Code skills target for top-level `skills:`; today it defers to the plugin system) | `plugins:` entry with `integrity`; compile adds the verified store folder as a **local-path marketplace** and runs `claude plugin install`. No HEAD clone. Updates come through the pin, not plugin auto-update. |
| Copilot | compiled into its skills folder | first task of its phase: confirm how `copilot plugin install` resolves a marketplace and whether it takes a local path. If it does, same as Claude Code. If not, compile only the plugin's skills and say so in the dialog. |
| Codex | compiled into `.agents/skills` | Codex reads marketplaces from `config.toml`; first task of its phase: confirm a local-path marketplace entry works. Same fallback. |
| Pi | compiled into its skills folder (compile gains a Pi skills target) | the plugin's skills only (Pi has no plugin system) |
| OpenCode | compiled into `.opencode/skills` | the plugin's skills only |

**Workflows** install the same way: a fragment is merged into the profile with every member pinned, behind one dialog that lists each member and its scan.

**Name collisions.** Marketplace and skill names are self-declared. First-party names (`harness-kit` and our plugin names) are reserved; an indexed item that declares one, or one that collides with an entry already in the profile, is added under a generated local name. Before install, Rust checks that a marketplace name it registers does not already belong to a different source.

**CLI parity.** `harness-kit add <item>` runs the same flow in Node: verify signature, blocklist, digest, show the same summary, write the same entry, compile. There is no webview to attack in the CLI, so it verifies directly; the signing key and pinned host are the same.

Widening installs is ask-first per CLAUDE.md. John approved install-from-app for every source and all five harnesses on 2026-12-07. The exact Rust command shape gets reviewed in the plan.

### Kill switch and takedown

- **Blocklist:** signed list of item ids (optionally specific commits) with a reason. Rust checks it before every install. The app and CLI check it daily against the pins in the user's profiles and warn on installed blocked items, with one-click uninstall.
- **Delist:** an admin command removes an item from search and appends a delist event with a reason; no crawl needed.
- **Pause:** a flag that stops the crawler and freezes the index; a second flag makes the API serve only first-party items.
- **Recovery:** Cloud SQL point-in-time recovery; a crawler release that poisons records is rolled back by restoring and re-signing.
- **Takedown:** a published address and process on the site; license and author requests handled through delist.

### Ranking

We have no install counts at launch. Rank by GitHub stars, recent activity and first-seen date, with exact name matches first. Later, the app and CLI can send anonymous, opt-in install counts (item id only, no user or machine identifiers), off by default and stated in the dialog.

### Content and licensing

Store and show name, description, license, a short excerpt and a link. Do not store or show README or SKILL.md bodies for repos without a license that allows it; those items are link-only. Item pages state that third-party items are scanned, not reviewed.

### Updates feed

Derived from the event log: new item, new version (installed-file changes only), delisted, blocked. The website shows "What's new". The app matches updates by the `source` and pin in the profile, not by `name@marketplace`. Skills and plugins installed outside harness-kit don't match; the app offers to adopt them into the profile by repo and path.

### Hosting

A new GCP project, `harness-kit-index`, created through `augustino-platform`'s `modules/app-project` in a new `stacks/harness-kit` (state prefix `harness-kit`, `internal` folder). That follows the platform's rules: one project per app, no shared database or VM between apps, all Terraform in `augustino-platform`.

- **Compute:** Cloud Run jobs (crawler, scanner) with Cloud Scheduler, and a Cloud Run service (read API). The crawl is a scheduled job, so the platform's always-on VM pattern does not apply.
- **Data:** Cloud SQL Postgres micro, IAM logins, no authorized networks, point-in-time recovery on.
- **Keys and secrets:** GitHub token in Secret Manager for the crawler only; KMS asymmetric signing key, sign permission for the signer only.
- **CI:** the platform's workload identity provider admits only `siracusa5` repositories on `main`. `harnessprotocol/harness-kit` needs its own provider in `stacks/platform`; the platform docs say add a provider, never loosen the condition. Platform change, ask-first apply.
- **Images:** placeholder image with `ignore_changes`; CI deploys.
- **Ops:** budget alert on the project; alerts on a failed crawl and on no new events for 24 hours.
- The website stays on Cloudflare Pages.

**Projects audited 2026-12-07 and rejected:** `augustino-platform` (platform only, by design), `hometown-athletes` and `contextcake` (other apps; sharing breaks one-project-per-app), `fine-rite-513418-g6` and `superb-metric-512501-q6` ("My First Project" defaults outside Terraform).

## Acceptance criteria

Index and crawl
- AC-1: WHEN a repo exceeds an archive, file-count, file-size, depth or time cap THE SYSTEM SHALL record the version as skipped with the cap named and continue the crawl.
- AC-2: WHEN an item tree contains a symlink or hardlink THE SYSTEM SHALL reject that version.
- AC-3: WHEN a repo's default branch is unchanged since the last crawl THE SYSTEM SHALL spend one conditional request on it and nothing else.
- AC-4: WHEN only non-installed files change THE SYSTEM SHALL NOT raise a new-version event.
- AC-5: WHEN two items have the same tree hash THE SYSTEM SHALL show one card listing every repo.
- AC-6: WHEN a repo contains `.harness-noindex` THE SYSTEM SHALL delist it and append a delist event.

Scanning
- AC-7: WHEN an item has no `.claude-plugin/plugin.json` THE SYSTEM SHALL scan it as a skill folder and report permissions as unknown.
- AC-8: WHEN a scan completes THE SYSTEM SHALL report how many of the item's files it scanned.
- AC-9: WHEN an item has no scannable content THE SYSTEM SHALL show "Not scanned", never a clean result.
- AC-10: THE SYSTEM SHALL NOT use the words "passed" or "safe" for any scan result.

Signing and API
- AC-11: WHEN the app receives a record whose signature does not verify against the compiled-in key THE SYSTEM SHALL refuse to install and say why.
- AC-12: THE SYSTEM SHALL fetch records only from the pinned API host.

Install
- AC-13: WHEN the webview requests a third-party install THE SYSTEM SHALL accept only an item id, version, harness and scope; raw installer arguments for third-party sources SHALL be refused.
- AC-14: WHEN the downloaded tree hash differs from the signed hash THE SYSTEM SHALL abort before writing anything.
- AC-15: WHEN an item is on the blocklist THE SYSTEM SHALL refuse to install it.
- AC-16: WHEN a scan has critical findings THE SYSTEM SHALL show each one in full and require a second confirmation.
- AC-17: WHEN installing a Claude Code plugin THE SYSTEM SHALL install from the verified local folder, never from the repo's current HEAD.
- AC-18: WHEN an indexed marketplace declares a reserved or already-used marketplace name THE SYSTEM SHALL install it under a generated local name.
- AC-19: WHEN the user uninstalls an item THE SYSTEM SHALL remove its `harness.yaml` entry and recompile, and compile SHALL delete the generated copies it owns.
- AC-23: WHEN an install completes THE SYSTEM SHALL have added exactly one pinned entry (`source` at a commit, `integrity.sha256`) to the chosen `harness.yaml` and no other definition of the item.
- AC-24: WHEN compile meets a marketplace-installed entry whose stored bytes do not match its pin THE SYSTEM SHALL refuse to write any target for it.
- AC-25: WHEN the CLI installs an item THE SYSTEM SHALL apply the same signature, blocklist and digest checks as the desktop app.
- AC-26: WHEN a workflow is installed THE SYSTEM SHALL show every member and its scan in one dialog and pin every member.
- AC-20: WHEN an installed item appears on the blocklist THE SYSTEM SHALL warn the user and offer uninstall.

Website
- AC-21: WHEN the API is unreachable THE SYSTEM SHALL show the first-party catalog and the last cached results with a banner.
- AC-22: WHEN an item's repo has no license that allows display THE SYSTEM SHALL show only name, description, license and link.

## Build order

1. **Index:** schema, crawler (GitHub marketplaces, skill repos, MCP Registry for browse), scanner job and scanner changes, signer, read API, blocklist, Terraform in `augustino-platform`. Measure crawl targets.
2. **Website:** `RemoteSource`, browse, item pages, "What's new", sitemap and prerender.
3. **Trust core:** byte-order `skillDirectoryDigest` and its Rust twin; `install_indexed_item` with signature, blocklist, verified download, native dialog, content store, profile write.
4. **Compile targets:** top-level `skills:` reach Claude Code and Pi; compile resolves sources from the store; Claude Code plugins via local marketplace; uninstall through compile.
5. **CLI:** `harness-kit add` on the same flow.
6. **Workflows:** fragments as installable bundles.
7. **Copilot and Codex plugins:** confirm local marketplace support first, then wire, else skills-only fallback.
8. **MCP install:** pinned `mcp-servers` entries, its own later phase.

## Left to the builder

- Table design, migrations, API pagination, edge caching.
- Seed list contents and search queries.
- Exact cap values (set from the first crawl's measurements).
- How the scanner job receives archives (bucket layout, queue).
