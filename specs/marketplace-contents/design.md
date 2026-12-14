# Plugin content filters: design

Covers [spec.md](spec.md).

## Where contents are stored

Contents go in the scan report beside the other facts, at `report.facts.contents`. Like other facts
they are not signed. Search reads
them from the current version's scan. There is no new column, grant or index: the read role can
already select `scans`, and the lookup runs over a few thousand plugins.

A column on `items` was the other choice. The scanner cannot write that table, so the crawler
would have to work out contents and backfill them a second way.

```ts
interface Contents {
  // Number found. 0: none found in the plugin's files. null: unknown.
  skills: number | null;
  commands: number | null;
  agents: number | null;
  hooks: number | null; // hook handlers
  mods: number | null; // entries in `modules`
  mcpServers: number | null;
}
```

## Detection

A new pure module, `packages/core/src/index-records/contents.ts`, called from `itemFacts`. It
looks paths up in the version's file list and never touches a disk.

| Type | Default location | `plugin.json` key | Key and default |
|---|---|---|---|
| Skills | `skills/<name>/SKILL.md`; a root `SKILL.md` if there is neither `skills/` nor the key | `skills` | adds |
| Commands | `commands/**/*.md` | `commands` (path, array or map) | replaces |
| Agents | `agents/**/*.md` | `agents` | replaces |
| Hooks | `hooks/hooks.json`, `hooks` | `hooks` (path, inline or array) | merges |
| Mods | `modules` in a hooks file | through `hooks` | merges |
| MCP servers | `.mcp.json` | `mcpServers` | merges by name |

- Contents are worked out for every archive. The scanner cannot tell a plugin without a
  `plugin.json` from a skill folder (F-16), so the read side shows contents for plugins only.
- A declared file that is missing, unreadable, not JSON or outside the folder makes its type
  `null`, unless something else of that type was found (F-3).
- An unreadable `plugin.json` makes every type with nothing found `null`.
- `.mcp.json` is read with or without an `mcpServers` wrapper. Confirm both shapes against the
  Claude Code docs when writing the tests.

A marketplace entry can declare components that the plugin's folder does not show. The index
does not store the entry, so the page says "found in the plugin's files" and never "has none".

## Discovery

The review found 40 of 40 searched mods absent from the index. Three causes are in
`src/sources/` and one in the search queries.

- A `plugin.json` folder becomes a plugin item when no marketplace entry covers it (F-17). Its
  name and description come from the manifest. It has no install command, because there is no
  marketplace to add.
- `git-subdir` is read as repo plus path, and a source naming its own repo is read as a local
  path (F-18, F-19). The entry's `ref` and `sha` are ignored: the index holds the default branch.
- Two queries join the search list, mods first: `"modules" filename:hooks.json` (about 300 files,
  under the 1,000-result limit) and `filename:plugin.json path:.claude-plugin`.
- `RepoState` records the rules version. A repo read under older rules is fetched without its
  etag (F-21). This costs one full pass, spread over several daily runs.

Not done: splitting queries by file size to get past 1,000 results each. It would grow the index
several times over, with the storage and scan cost that brings. That is John's call.

Because plugins now share repos and names, the item page builds a fallback install command only
from a marketplace entry that points at the same repo and folder. A matching name is not enough.

Plugins found this way are only as current as the next crawl, and they raise the plugin count.

## Read API

- `GET /api/v1/items?contains=mods|commands|agents|hooks`. Implies `kind=plugin`; combines with
  `q`, `tag` and `sort`. Any other value is `invalid-contains`. A plugin matches when its current
  version's count is above zero.
- `GET /api/v1/contents` returns `{ counts, unchecked }` over listed plugins, scoped like
  `/tags` (copies hidden, first-party mode honoured). `unchecked` counts plugins whose current
  version has no `contents` (F-9).
- Item detail adds `facts.contents`, with each value checked as a non-negative integer or `null`.
  A report with no `contents` gives `null`.

The in-memory repository gets the same behaviour, held to Postgres by the shared contract tests.

## Website

- On the Plugins tab, a row of four filters with counts sits above the topics. The address is
  `?kind=plugin&has=mods`. Changing tab clears it.
- The filters appear only when `/contents` answers. An API without it would ignore `contains`
  and return everything.
- The item page gains "What's inside": the types found with their counts, the mod note (F-13),
  "not checked yet" when `contents` is `null`, and which types could not be read.

## Rescan

`015_plugin_contents.sql` queues the current version of every listed plugin whose report lacks
`facts.contents`.

A rescan replaces the whole report, so findings can change if the security rules have changed
since the last one, and changed counts are signed again. A rescan that fails keeps the old report, and that plugin stays "not checked".

## Rollout

Order matters: an old scanner would consume the new jobs and record nothing.

1. Wait for the current scan queue to drain. On 2026-12-13 the latest run stopped at its limit
   (`scanned=10000`), and 23 of 100 sampled plugins had facts.
2. Deploy the new index image to the crawl job, scan job and API.
3. Run `index-migrate`, then `index-scan`. The next crawls find the new plugins.
4. Release the website.

Steps 2 to 4 each need John's go-ahead.

## Tests

| Criteria | Where |
|---|---|
| F-1 to F-4, F-16 | `packages/core` unit tests over file lists, including hostile manifests and paths |
| F-5 | migration test: queues plugins without contents, and nothing else |
| F-6 to F-10 | read API and repository contract tests; website client tests; browser check |
| F-11 to F-13 | website tests and browser check |
| F-17 to F-21 | adapter and crawl tests in `packages/index-service` |
| F-14, F-15 | existing search, scan and signing tests stay unchanged and pass |
