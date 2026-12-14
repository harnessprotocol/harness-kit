# Marketplace kit and compare

Pick several marketplace items, compare what they cost and what they can touch, then set them all up with one command that writes pinned `harness.yaml` entries and compiles them for the tools you use.

**Workflow:** Requirements-First. **Status:** draft, 2026-12-13, awaiting John's approval.
**Builds on:** [marketplace aggregator](../marketplace-aggregator/design.md). That design defines an install as a pinned `harness.yaml` entry, signature and blocklist checks, and `harness-kit add`. This spec adds selection, comparison and the multi-item form of that command, and does not restate its rules.

## Problem Statement

The marketplace lists about 78k items. A visitor who searches "code review" gets more than a thousand, and nothing on the page helps choose between them:

- Stars belong to the repo, not the item. In a sample of 2026-12-13, the top 50 code-review skills came from 8 repos.
- Scan results rarely differ. 47 of those 50 had no findings.
- Each item page hands out its own install command. Nothing assembles a setup, and nothing covers tools other than the one the command targets.

A directory stops at the list. harness-kit can turn a choice into a working setup across tools.

## User Stories

- As a developer choosing between similar items, I want them side by side so I can see which costs less context and reaches less of my machine.
- As a developer setting up a project, I want one command for everything I picked, pinned to the versions I looked at.
- As someone who uses more than one tool, I want to know before installing which items reach each of them.
- As a teammate, I want to send a link that opens the same selection.

## Acceptance Criteria

### Phase 1: select and compare (website)

Selection

- [ ] C-1: WHEN a visitor adds an item from a card or an item page THE SYSTEM SHALL put it in a tray that stays visible across marketplace pages and filter changes.
- [ ] C-2: WHEN the visitor reloads or returns THE SYSTEM SHALL restore the tray from the browser, with no account and nothing stored on a server.
- [ ] C-3: THE SYSTEM SHALL hold at most 20 items and say so when the visitor tries to add more.
- [ ] C-4: WHEN a visitor opens a shared selection link THE SYSTEM SHALL show those items without replacing the visitor's own tray unless they choose to.
- [ ] C-5: WHEN a selected item is delisted or no longer in the index THE SYSTEM SHALL say so and keep the rest.
- [ ] C-6: WHEN a selected item is on the blocklist THE SYSTEM SHALL mark it and leave it out of any command.

Comparison

- [ ] C-7: WHEN two to four tray items are compared THE SYSTEM SHALL show them side by side, all visible at once, with no truncation or collapsed rows on a desktop viewport.
- [ ] C-8: THE SYSTEM SHALL list context cost and access before all other rows.
- [ ] C-9: THE SYSTEM SHALL show context cost as two estimates, tokens loaded at session start and tokens loaded on use, each labelled an estimate.
- [ ] C-10: THE SYSTEM SHALL show access as shell commands, network calls, file access and environment variables read, each as "found" or "none found", never "no" or "safe".
- [ ] C-11: WHEN a value cannot be worked out (an MCP server's tools, an unscanned item, an unreadable file) THE SYSTEM SHALL show "unknown", never zero or "none found".
- [ ] C-12: THE SYSTEM SHALL also show kind, license, last update, file count, scan findings and the marketplaces that list each item.
- [ ] C-13: THE SYSTEM SHALL offer a control that hides rows whose values are the same for every compared item.
- [ ] C-14: WHEN two compared items have identical installed files THE SYSTEM SHALL say they are copies.
- [ ] C-15: THE SYSTEM SHALL NOT rank, score or name a winner.

### Phase 2: kit (one command)

On the website

- [ ] K-1: WHEN the tray holds at least one installable item THE SYSTEM SHALL offer one command and the matching `harness.yaml` entries to copy.
- [ ] K-2: THE SYSTEM SHALL identify every item in the command by id and version, so the command installs what the page showed.
- [ ] K-3: BEFORE the visitor copies the command THE SYSTEM SHALL list, per tool, what each item delivers and what it leaves behind.
- [ ] K-4: THE SYSTEM SHALL show the combined access and combined context cost of the kit, with unknown values counted and named.
- [ ] K-5: WHEN an item cannot be installed (no signed version, no readable install facts, blocked) THE SYSTEM SHALL name it and the reason, and build the command from the rest.
- [ ] K-6: WHEN an id or version fails strict validation THE SYSTEM SHALL NOT place it in a command.

Running the command

- [ ] K-7: WHEN the command runs THE SYSTEM SHALL show every item, its version, access, scan summary and critical findings, then ask before writing anything.
- [ ] K-8: WHEN the command runs THE SYSTEM SHALL ask whether to add the items to the current project or the personal profile.
- [ ] K-9: WHEN the command runs without a terminal and no scope flag THE SYSTEM SHALL exit with an error and write nothing.
- [ ] K-10: WHEN a skill or plugin's signature, blocklist status or digest check fails THE SYSTEM SHALL skip that item, say why, and continue with the others only if the user confirms.
- [ ] K-11: WHEN the user confirms THE SYSTEM SHALL add one pinned entry per item and compile for the tools the user chooses.
- [ ] K-12: WHEN an entry of the same name already exists THE SYSTEM SHALL ask before replacing it.
- [ ] K-13: WHEN any write or compile step fails THE SYSTEM SHALL leave `harness.yaml` and tool folders as they were.

Plugins

- [ ] K-14: WHEN a plugin is installed for Claude Code THE SYSTEM SHALL install the whole plugin from the verified copy.
- [ ] K-15: WHEN a plugin is installed for another tool THE SYSTEM SHALL carry over its skills and list the hooks, agents, commands and servers left behind.

MCP servers

- [ ] K-16: THE SYSTEM SHALL mark every MCP server "not scanned" on the website and in the command's summary.
- [ ] K-17: WHEN an MCP server is added THE SYSTEM SHALL show the exact command or URL and the environment variable names it needs.
- [ ] K-18: THE SYSTEM SHALL pin a package-based server to an exact version, and say that a remote server cannot be pinned.
- [ ] K-19: THE SYSTEM SHALL write environment variable references, never values.

## Out of Scope

- Telling a user what an update changed in what they installed.
- Checking an existing setup against the index.
- Desktop app selection, comparison or kit opening.
- Accounts, saved kits on a server, ratings, published or curated kits.
- Generated or written summaries of how items differ.
- Scanning MCP servers.
- Card and detail-page visual design, handled separately.

## Gaps this work has to close

| Gap | Phase | Today |
|---|---|---|
| Context cost | 1 | Not computed. The index stores each version's archive. |
| Stored permissions | 1 | The scan report holds them; the read API returns findings only. |
| Fetch and pin | 2 | Compile reads a pinned folder from the content store. Nothing fetches an index item into it. |
| `add` command | 2 | Not built. |
| Signature verification in the CLI | 2 | Not built. |
| All of a plugin's skills | 2 | Compile carries one `SKILL.md` per plugin to other tools. |
| MCP versions | 2 | MCP items have no version or signed record. This pulls the aggregator's later MCP install phase into Phase 2, with registry facts read at add time. |

## Open Questions

None blocking. Left to design:

- How context cost is estimated and how large the error is.
- How a command of 20 items stays short enough to paste.
- Where the compare view lives (page or overlay).

## Dependencies

- Marketplace aggregator: index service, read API, signing and blocklist (built); install trust core and compile targets (not built, Phase 2 needs them).
- Harness Protocol `harness.yaml` schema (`skills`, `plugins`, `mcp-servers`). If a pin cannot be expressed in it, that needs a HEP first.
- Listing-copy columns from #519, for C-14.

## Commands

```bash
pnpm --filter harness-kit-docs dev          # website
pnpm --filter harness-kit-docs build
pnpm --filter harness-kit-docs test
pnpm --filter @harness-kit/index-service test
pnpm --filter @harness-kit/core test
pnpm --filter @harness-kit/cli test
node scripts/check-token-literals.mjs
```

## Testing

- Vitest for `packages/core`, `packages/index-service` and `apps/cli`, in each package's `__tests__/`. `node --test` for the website's index client (`website/scripts/index-api.test.mjs`).
- Every criterion above gets a test named for its id, or a note saying why it is checked by hand.
- Command building and id validation are tested with hostile input.
- Website changes are checked in a browser at desktop and mobile widths before review.

## Project Structure

| Path | Holds |
|---|---|
| `website/components/marketplace/` | Tray, compare view, kit panel |
| `website/lib/index-api/` | API client, validation, command building |
| `packages/index-service/` | Context cost, permissions and comparison facts in the read API; new numbered migrations |
| `packages/core/` | Fetch, verify, pin, compile |
| `apps/cli/` | The `add` command |

## Code Style

Follow the neighbouring file. Third-party values are validated before they reach a command or a path, as `website/lib/index-api/install.ts` does:

```ts
export function pluginInstall(pluginName: string, marketplaceRepo: string, marketplaceName: string): InstallPlan | null {
  if (!isName(pluginName) || !isRepo(marketplaceRepo) || !isName(marketplaceName)) return null;
  // ...
}
```

Third-party text renders as text, links go only to GitHub and the index API, and the design uses tonal surfaces, not borders.

## Git Workflow

One branch and PR per phase at least, conventional commits, never commit to `main`. CI must pass.

## Boundaries

- ✅ Always: validate third-party values before building a command or path; say "unknown" when a value is unknown; run the tests above before a PR.
- ⚠️ Ask first: changing the `harness.yaml` schema; widening the desktop installer allowlist; applying a database migration or any GCP change; publishing a CLI release.
- 🚫 Never: commit secrets; write an environment variable's value into a file; call an item safe or passed; install bytes that differ from the signed digest; store a visitor's selection on a server.
