# Rust surface ids from generated registry data

Status: approved approach A (2026-12-07). Builds after the harness registry refresh
(`specs/harness-registry-refresh/`) merges.

## Intent

The desktop app's Rust side lists surface ids by hand (`changes.rs` `SURFACE_IDS`), so every
rename or new harness in `packages/core/src/surfaces/registry.ts` needs a Rust edit. The
refresh (cursor→grok-build, windsurf→devin, nine new surfaces) showed the cost. After this
change, adding a surface id to the registry needs no Rust change.

## Goals

- WHEN a surface is added to or renamed in the registry THE SYSTEM SHALL need only a
  regenerate (`pnpm --filter harness-kit-desktop generate:registry`), no Rust edit.
- WHEN the committed generated file differs from the registry THE SYSTEM SHALL fail the
  desktop vitest suite in CI.
- WHEN `record_transaction` receives a registry id or an alias (`SURFACE_ALIASES`) THE
  SYSTEM SHALL accept it and store the current (canonical) id in the ledger and audit entry.
- WHEN it receives any other surface id THE SYSTEM SHALL CONTINUE TO refuse the record.

## Non-goals

- `harnesses.rs` (Parity CLI detection: binaries, models) stays hand-written. Those are CLI
  tools, not registry surfaces.
- `plugin_installer.rs` `ALLOWED_BINARIES` stays hand-written. It is a security allowlist and
  widening it is ask-first.
- No build-time generation in `build.rs`.

## Approaches

- **A, chosen: generated JSON.** `scripts/generate-surface-ids.mjs` writes
  `src-tauri/generated/surfaces.json` as `{ "ids": [...], "aliases": { old: new } }`, sorted.
  Rust embeds it with `include_str!` and parses once (`OnceLock`), as `surface_write.rs` does
  with `write-scope.json`. A vitest test deep-compares the file to `SURFACE_IDS` and
  `SURFACE_ALIASES`. Same pattern as write-scope, so one mental model.
- B: a generated, committed `.rs` file of const arrays. Typed at compile time, but the drift
  test compares source text, and it adds a second pattern. Not chosen.
- Rejected: `build.rs` running Node (CI runs `cargo test` before core is built), and dropping
  the Rust registry check (weakens validation of webview-supplied ledger rows).

## Design

- New module `src-tauri/src/surfaces.rs`: `is_known(id)`, `canonical(id) -> Option<&str>`,
  `count()`. Panics at first use if the embedded file fails to parse (a build-time artifact,
  caught by `cargo test`).
- `changes.rs`: delete `SURFACE_IDS`; `check_surfaces` uses `surfaces::canonical`.
  `record_transaction` (harness_state.rs) rewrites `surfaces` and `copied_from` to canonical
  ids after the check.
- `harness_state.rs`: `MAX_SURFACES` becomes `surfaces::count()` (a record names each
  surface at most once); drop the stale "11 surfaces" comment.
- `package.json`: `generate:surface-ids`, plus `generate:registry` running both registry
  generators.
- Replace the regex test `surface-ids-rust.test.ts` with a deep-equal test on
  `surfaces.json`.
- Rust tests: every generated id accepted, an alias accepted and stored canonical, an
  unknown id refused. They read ids from the generated file, not a hand list.
- CLAUDE.md gotcha: after editing the registry, run `generate:registry`.

## Left to the builder

Exact function names; whether duplicate surfaces after canonicalizing are deduped (my call:
dedupe, keep first order).

## As built (2026-12-08)

The refresh (#488) landed first and changed three details, all derived from it:

- The generator is the existing `apps/desktop/scripts/generate-write-scope.mjs` (one script, one
  manifest set); it also writes `generated/surfaces.json` as `{ids, renamed}`.
  `generate:registry` is an alias of `generate:write-scope`.
- Only `RENAMED_SURFACE_IDS` goes in (not `agents-md`, a CLI target alias).
- Aliases are resolved on read and accepted on write, as the refresh already did: ledger rows
  keep their stored ids. Canonicalizing on write and deduping are dropped; they would contradict
  that decision.
- `changes.rs` keeps `resolve_surface_alias` and `surface_spellings` as thin wrappers over
  `crate::surfaces`, so callers did not change. `MAX_SURFACES` is `2 * ids().len()`.
