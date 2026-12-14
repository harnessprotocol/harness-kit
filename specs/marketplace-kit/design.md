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

# Phase 2: the kit command

Covers K-1 to K-19. Decided 2026-12-13: skills ship first, end to end; a plugin's skills are
carried as skill entries until a protocol change can pin a whole plugin.

## Slices

| Slice | Delivers | Criteria |
|---|---|---|
| 2a Trust | Verifier in core, public key in the CLI, signed records served for older versions | K-2, K-10 |
| 2b Skills | Fetch and pin, `add` command, kit panel on the website | K-1 to K-13 |
| 2c Plugins | A plugin's skills as entries, with what is left behind | K-15 |
| 2d MCP | `mcp-servers` entries | K-16 to K-19 |
| Later, needs a HEP | Whole plugin install for Claude Code | K-14 |

## The command

`npx @harnessprotocol/cli add <id>@<digest32> …`. Thirty-two characters of the folder digest
name the version. Twelve would be shorter, but a publisher can prepare two versions that
share them. The website and the command both
reject an id or digest that fails strict validation (K-6).

## Trust (2a)

- `verifyRecord` moves from the index service to core (`@harness-kit/core/node`), with the
  public key and key id of the index signing key. `checkIndexedVersion` refuses a version
  unless its signature, item, digest and a current signed blocklist all check out. A rotated
  key ships in a CLI release before the index signs with it.
- The API serves only the current version's signature today. A command copied yesterday must
  still verify, so `items/:id/versions/:digest` returns any version's stored signature.
- The signed record has no name or facts. The entry name comes from the item's folder, and
  access shown by the command is recomputed from the downloaded bytes.

## Fetch and pin (2b)

1. Read the signed record and blocklist; stop the item on any failure.
2. Download the repository at the record's commit from GitHub, take the item's folder with
   the caps and link rejection the crawler uses, and match the folder digest.
3. Store the bytes unchanged in the content store and add one `skills` entry with
   `source: owner/repo/path@commit` and `integrity.sha256`.

The download is checked byte for byte against the signed digest, with the crawler's own
unpacking code (moved into core). Everything after that writes text, so a skill holding a
file that is not valid UTF-8, a `.git` folder or a `capsule.json` is refused with that
reason: an installed folder must keep the signed digest. Binary files wait for a byte-level
file transaction. In a check of 39 live skills on 2026-12-13, one was refused for this.

File names must be safe on any disk: ASCII letters, accents on them and scripts without
letter case. Other cased letters are refused, because a disk can treat two of them as one
name and overwrite a signed file.

Entry names are the item's folder name (the repo name at a repo root). Two skills of the
same folder name in one command get `name` and `name-2`.

## Writing safely

- Scope is asked every time: the project's `harness.yaml` or `~/.harness/harness.yaml`
  (K-8). No terminal and no `--project` or `--personal` flag is an error (K-9).
- The YAML edit keeps comments and asks before replacing a name (K-12).
- The verified files for the content store, the compiled skill folders and the YAML edit
  apply through one `applyFileTransaction`, so a failure restores everything (K-13). Only
  the new entries are compiled, by the same function `compile` uses.
- A skill folder that already differs is treated like an existing entry: the command asks
  before replacing it, `--yes` does not, and files the new version lacks are removed.
- The profile's source policy applies; a deny rule may name the repo, the folder or the pin.
- Personal scope writes to each tool's global skill folder. `compile` writes project
  folders only.
- The command does not turn on `require-integrity`: it would reject a user's own unpinned
  entries and every package-based MCP server.

## Open

- Slice 2d: MCP servers have no version or signed record. Registry facts are read at add
  time and shown as unverified.
- Slice 2c: skill names from one plugin can collide with each other.
