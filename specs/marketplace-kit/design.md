# Marketplace Kit: design

Covers Phase 1 of [spec.md](spec.md).

## Facts are computed at scan time

The scan job already unpacks each version's archive, so it also works out the facts the
comparison needs and stores them inside the scan report (`report.facts`). No schema change,
no new database role, and nothing is computed while a request waits. The read API returns
them as `facts` on the item detail, or `null` when the version has none.

- MCP servers have no archive, so every fact is unknown.
- Versions scanned before this change have no facts until they are scanned again.
  `012_item_facts.sql` queues them. An operator applies it with `index-migrate`.
- Signatures cover scan counts only, so adding facts re-signs nothing.

## Context cost

Characters divided by four, rounded up.

| Estimate | Counts |
|---|---|
| At session start | name and description of each skill, command and agent |
| On use | the whole text of those files |

Supporting files a skill reads later are not counted, and a plugin's "on use" figure assumes
every part of it is used. A real tokenizer differs by perhaps a quarter either way on English
prose and more on code, so the page calls both numbers estimates. A plugin that bundles an MCP
server shows its figures "plus MCP tools", because tool definitions are not in the files.

## Access

Pattern matching over scripts, fenced code and declared tools, separate from the security
scanner's findings. Each of shell, network, files and environment variables is `found`,
`none-found` or `unknown`. A file that cannot be read as text, or a bundled MCP server, turns
`none-found` into `unknown`. Matching can miss things, which is why no value ever reads "no".

## Website

- The tray lives in `localStorage` and shows as a bar on every marketplace page
  (`app/marketplace/layout.tsx`).
- Compare is a page, `/marketplace/compare?id=…&id=…`, so the address is the shared link.
  Opening one never changes the visitor's tray; a button adds the items.
- Tray and comparison logic are plain modules in `website/lib/index-api/`, tested with
  `node --test`.
