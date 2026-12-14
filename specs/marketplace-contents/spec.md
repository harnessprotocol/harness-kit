# Plugin content filters

Show what each marketplace plugin contains (mods, commands, agents, hooks, skills, MCP servers) and let visitors filter plugins by it.

**Workflow:** Requirements-First. **Status:** approved by John, 2026-12-13. Design: [design.md](design.md).
**Builds on:** [marketplace kit and compare](../marketplace-kit/spec.md), which records facts about each version when it is scanned.

## Problem Statement

A visitor looking for a mod, a command, an agent or a hook cannot find one. These ship inside plugins, and neither the list nor the item page says what a plugin holds.

In a sample of 100 plugins on 2026-12-13 (four pages of the newest-first list, not a random sample): 83 had skills, 29 hooks, 21 commands, 20 MCP servers, 14 agents and 6 were mods.

## User Stories

- As a Claude Code user, I want to browse plugins that are mods, so I can change how Claude Code looks and behaves.
- As a developer looking for an agent or a command, I want only plugins that have one.
- As a careful installer, I want to know a plugin adds hooks before I install it, because hooks run on their own.

## Terms

| Term | Meaning |
|---|---|
| Skill, command, agent | The plugin provides at least one |
| Hook | The plugin declares at least one command, HTTP, prompt or agent hook |
| Mod | The plugin's hooks configuration declares a JavaScript or TypeScript module (`modules`) |
| MCP server | The plugin declares at least one |

A plugin can have several. A mod with ordinary hooks too counts as both.

## Acceptance Criteria

Detection

- [ ] F-1: WHEN a plugin version is scanned THE SYSTEM SHALL record which of the six content types it has, and how many of each it can count.
- [ ] F-2: THE SYSTEM SHALL find content the way Claude Code loads it: from default locations and manifest keys, honouring keys that replace a default ([plugin components](https://code.claude.com/docs/en/plugins/components)).
- [ ] F-3: WHEN a declaration cannot be read or parsed THE SYSTEM SHALL record that type as unknown, never as absent.
- [ ] F-4: THE SYSTEM SHALL only read a plugin's files, and never run them.
- [ ] F-16: WHEN a plugin is listed by a marketplace and has no `plugin.json` THE SYSTEM SHALL still record its contents from the default locations.
- [ ] F-5: WHEN the change ships THE SYSTEM SHALL record contents for every listed plugin already scanned, without waiting for a new version.

Discovery (added after review, 2026-12-13)

The crawler listed only plugins that a repo's own `marketplace.json` pointed at by path, so most
plugins, and most mods, were missing. Without these the filters have little to filter.

- [ ] F-17: WHEN a crawled repo has a folder with `.claude-plugin/plugin.json` that no marketplace entry covers THE SYSTEM SHALL list it as a plugin, except under `node_modules`, test and fixture folders.
- [ ] F-18: WHEN a marketplace entry's `url`, `github` or `git-subdir` source names its own repo THE SYSTEM SHALL list that folder as a plugin.
- [ ] F-19: WHEN a `git-subdir` source names another GitHub repo THE SYSTEM SHALL crawl that repo.
- [ ] F-20: THE SYSTEM SHALL search GitHub for mods and for `plugin.json` files.
- [ ] F-21: WHEN the discovery rules change THE SYSTEM SHALL read already crawled repos again, once.

Filtering

- [ ] F-6: WHILE the Plugins tab is selected THE SYSTEM SHALL offer filters for mods, commands, agents and hooks, each with the number of matching plugins.
- [ ] F-7: WHEN a filter is chosen THE SYSTEM SHALL show only plugins whose current version has that content, and keep the search text, topic and sort.
- [ ] F-8: WHEN a filtered page is reloaded or its address shared THE SYSTEM SHALL show the same filter.
- [ ] F-9: WHILE a content filter is active and some listed plugins have no recorded contents THE SYSTEM SHALL say how many are not included.
- [ ] F-10: WHEN the content filter is cleared or another tab is chosen THE SYSTEM SHALL show results without it.

Item page

- [ ] F-11: THE SYSTEM SHALL list a plugin's contents on its page, with counts where known.
- [ ] F-12: WHEN contents are not recorded THE SYSTEM SHALL say "not checked yet". WHEN a type is not found THE SYSTEM SHALL NOT claim the plugin has none, only that none was found in its files.
- [ ] F-13: WHEN a plugin is a mod THE SYSTEM SHALL say it works in Claude Code only and runs code inside it.

Unchanged behaviour

- [ ] F-14: WHEN no content filter is chosen THE SYSTEM SHALL CONTINUE TO return the same results in the same order as before.
- [ ] F-15: WHEN contents are added to a stored scan THE SYSTEM SHALL CONTINUE TO serve the existing scan findings, context cost, access facts and signatures.

## Out of Scope

- Listing commands, agents or hooks that are not inside a plugin.
- Installing plugins (Phase 2c of the kit spec).
- A filter by the tool an item works with, and a harness listing. Both are agreed and come later.
- Showing the text of each command, agent or hook.
- Content filters or rows in search from the CLI, the desktop app or the compare page.

## Decisions

- 2026-12-13, John: filters for plugin contents come before install work and before any protocol change.
- Derived: the four filters are the types that have no listing of their own. Skills and MCP servers have tabs, so they show on the item page only.
- Derived: one content filter at a time, as topics work today.

## Open Questions

None. Storage and the marketplace-entry gap are settled in [design.md](design.md).

## Dependencies

- A new fact in the scan and a rescan of listed plugins (2,366 on 2026-12-13). Scan results are signed over their counts only, so a new fact should need no re-signing.
- One database migration (to queue the rescan) and an index deploy.
- No `harness.yaml` or Harness Protocol change.

## Commands

```bash
pnpm --filter @harness-kit/core build
pnpm --filter @harness-kit/core test
pnpm --filter @harness-kit/index-service test
pnpm --filter harness-kit-docs dev
pnpm --filter harness-kit-docs test
pnpm --filter harness-kit-docs build
node scripts/check-token-literals.mjs
```

## Testing

- Vitest in `packages/core` and `packages/index-service`, in each `__tests__/`. `node --test` for the website's index client.
- Every criterion gets a test named for its id, or a note saying why it is checked by hand.
- Detection is tested with hostile input: broken JSON, huge files, paths that point outside the plugin.
- Website changes are checked in a browser at desktop and mobile widths.

## Project Structure

| Path | Holds |
|---|---|
| `packages/core/src/index-records/` | Facts worked out from a version's files |
| `packages/index-service/` | Scan job, read API, numbered migrations |
| `website/lib/index-api/` | API client and filter state |
| `website/components/marketplace/` | Filters and the item page |

## Code Style

Follow the neighbouring file. Third-party files are untrusted, so parsing fails to a safe value, as `facts.ts` does:

```ts
function json(text: string | undefined): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text ?? "");
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
```

## Git Workflow

One branch and PR, conventional commits, never commit to `main`. CI must pass.

## Boundaries

- ✅ Always: treat plugin files as untrusted; say "unknown" or "not checked yet" when contents are not known; run the tests above before a PR.
- ⚠️ Ask first: applying a database migration, any GCP or deploy change, starting the rescan.
- 🚫 Never: commit secrets; run a plugin's code; call a plugin safe because it lacks hooks or is not a mod.
