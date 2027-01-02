# Design: harness registry refresh (December 2026)

**Spec:** [spec.md](spec.md) · **Research:** [research.md](research.md)

## Intent

Make harness-kit's knowledge of each AI coding tool true again as of 2026-12-07, keep it
visibly dated, then extend it to the tools people use now. The registry is the product:
when it is wrong, every downstream feature (Machine grid, Drift, Compile, Install to)
reports or writes the wrong thing.

## Decisions (John, 2026-12-07)

| # | Decision |
|---|---|
| D1 | One PR for everything: stale fixes, renames, MCP dialects, new surfaces. |
| D2 | Renamed products get new ids; old ids stay as aliases. |
| D3 | Mid-migration formats: read old and new, write new, fall back to old only where the installed version cannot read the new one. |
| D4 | Keep Gemini CLI as a legacy surface; add Antigravity as its own surface. |
| D5 | Rust changes under `apps/desktop/src-tauri` are approved for this PR (`changes.rs`, `harness_state.rs`, generated `write-scope.json`). John: the hard-coded ids there are poor design; find a better way later (see Follow-ups). |
| D6 | New surfaces compile through the AGENTS.md family adapter (AGENTS.md + `.agents/skills`) plus their own MCP store. No per-harness compile adapter. |

## Derived calls (mine, from D1–D4; correct any)

| # | Call | Reason |
|---|---|---|
| C1 | Ids: `cursor` → `grok-build`, `windsurf` → `devin`. New `grok-cli` surface for the `grok` TUI. | Grok Build desktop still uses `.cursor/`; the `grok` CLI has its own `~/.grok/config.toml` and TOML MCP, so it is a separate store set and therefore a separate surface. |
| C2 | Devin Desktop and Devin CLI are ONE surface (`devin`, `mergedClients: ["devin-desktop", "devin-cli"]`). | Both read `~/.config/devin` and `.devin/` (Devin Local shares the CLI harness), same rule as Codex. |
| C3 | Product family ids follow: `cursor` → `grok`, `windsurf` → `devin`; new families `antigravity`, `zed`, `cline`, `goose`, `kilo`, `kiro`, `qwen`, `amp`. Family ids get aliases like surface ids. | Bundles carry `family` and `fromBundle` rejects unknown families (`definitions/bundle.ts` `validateSurface`). |
| C4 | Copilot VS Code project writes go to `.mcp.json`; `.vscode/mcp.json` is read only. Revised 2027-01-02. | D3: VS Code's docs now say the Copilot harness reads the portable workspace file with or without `chat.mcp.workspaceRootConfig.enabled`. |
| C5 | OpenCode writes V2 (`mcp.servers`) unless the target file already holds V1 entries. | D3 applied per file: a file with V1 entries belongs to a 1.x install or an un-migrated config. |
| C6 | `gemini` stays `priority: false`, relabelled "Gemini CLI (legacy)"; `antigravity` is `priority: true`. | D4. |
| C7 | New surfaces are `priority: true` except `amp` and `qwen` (`priority: false`). | Ranking in research.md; Amp and Qwen are lower adoption and less documented. Easy to flip. |
| C8 | `jsonc-parser` (Microsoft, MIT, no eval, no deps) becomes a `packages/core` dependency. | AC-17 needs comment-preserving edits; hand-rolling a JSONC editor is the larger risk. Spec marks it ask-first; this doc's approval is that ask. |
| C9 | Staleness threshold for `harness doctor`: 120 days. | Two renames happened inside 4 months this year. |
| C10 | Devin user MCP writes go to `~/.config/devin/mcp_config.json`; the legacy `~/.codeium/windsurf` file is read-only. | Vendor docs conflict, but the Desktop's own "Open MCP config file" action opens `~/.config/devin/mcp_config.json`, and Devin Local shares the CLI harness. D3 fallback is not needed. |
| C11 | Copilot VS Code user-scope writes go to `~/.copilot/mcp-config.json`, shared with copilot-cli; the profile `mcp.json` is read only. Revised 2027-01-02. | D3: the profile file goes away with the Local harness in Feb 2027, and VS Code's own guided setup writes the shared file. A write there reaches Copilot CLI too. |
| C12 | Cline and Kilo surfaces model their CLI/standalone config, the only paths vendors document. Extension globalStorage files are added only if a vendor documents them. Kiro IDE and `kiro-cli` are one surface (shared `~/.kiro/settings/mcp.json`). | Registry facts must be vendor-cited (anti-goal). |
| C13 | A new surface ships when its MCP store is verified. Kinds whose paths stay unverified are left out of `stores` and render "unmanaged locally" (existing three-state model). A surface with no verified MCP store is dropped and noted in the PR. | Same rule as claude-desktop skills today; partial truth beats no column. |

## Approaches considered

1. **Data-only patch.** Edit paths and labels in the registry; leave new shapes for later.
   Cheap, but Zed, Goose, Amp, Kilo, OpenCode 2 and the Grok CLI cannot be expressed in
   today's `shape: { rootKey, envRefDialect }`, so most of goal 3 slips. Rejected by D1.
2. **One codec per new format.** Add `json-zed`, `yaml-goose`, `json-amp`, … each with its
   own reader and writer. Works, but repeats the same translate/reverse-translate logic 8+
   times and makes the next harness another codec.
3. **MCP dialect descriptor + three file codecs (chosen).** Separate *file syntax* (JSON,
   JSONC, TOML, YAML) from *entry dialect* (root path, field names, transport values, env
   syntax). One generic translator drives all dialects; three codecs handle syntax. New
   harnesses with a known syntax become registry data.

## Architecture

### 1. One registry

`adapters/target-metadata.ts` (`TARGETS`) is folded into `surfaces/registry.ts`. Compile
adapters read paths from `SurfaceDescriptor` stores instead. `compile/targets.ts` keeps its
exports as a thin shim computed from the registry, so CLI and desktop callers compile
unchanged. `detect/detect-platforms.ts` derives its probe table from each surface's
`detect` probes plus a new optional `ambiguous` probe list (AGENTS.md stays ambiguous).

### 2. Surface descriptor additions

```ts
interface SurfaceDescriptor {
  // existing fields …
  aliases?: string[];            // old ids, e.g. ["cursor"] on grok-build
  verifiedAt: string;            // ISO date of the last vendor-doc check
  docs: string[];                // vendor URLs backing this entry
  requiredBinary?: string | string[]; // any of these on PATH counts (grok-cli: ["grok", "agent"])
  appBundles?: string[];         // macOS detection, e.g. ["Grok Build.app", "Cursor.app"]
}
interface ConfigStore {
  // existing fields …
  syntax?: "json" | "jsonc" | "toml" | "yaml"; // default json
  mcp?: McpDialect;              // replaces shape.rootKey / shape.envRefDialect for mcp stores
  writable?: false;              // read-only legacy stores (~/.codeium/windsurf, V1-only paths)
  writeWhen?: { file: string; scope: SurfaceScope; jsonPath: string; equals: unknown }; // C4
  trustGated?: true;             // AC-19
}
```

`shape.rootKey` and `shape.envRefDialect` stay readable for one release and are mapped into
`McpDialect` by the bundle reader, so old bundles still load.

### 3. McpDialect

```ts
interface McpDialect {
  root: string[];                       // ["mcpServers"], ["servers"], ["mcp","servers"], ["context_servers"], ["amp.mcpServers"], ["extensions"], ["mcp_servers"]
  transport: { field: "type" | "transport" | null;   // null = infer from url/command
               values: Partial<Record<"stdio"|"http"|"sse"|"ws", string>>; // e.g. cline http→"streamableHttp", opencode stdio→"local", http→"remote"
               omitForStdio?: boolean };
  urlField: "url" | "serverUrl" | "httpUrl" | "uri";
  sseUrlField?: string;                 // gemini/qwen: SSE uses "url", HTTP uses "httpUrl"
  command: "string+args" | "array";     // opencode/kilo: command is an array
  commandField?: "command" | "cmd";     // goose: cmd
  envField: "env" | "environment" | "envs";
  envRef: "plain" | "vscode" | "opencode" | "none"; // ${X} | ${env:X} | {env:X} | literal only
  disabled?: { field: "disabled" | "enabled"; invert: boolean };
  supports: Array<"stdio"|"http"|"sse"|"ws">;       // AC-22 refusals
  extraFields?: Record<string, unknown>;            // fixed fields some tools require (goose enabled: true)
}
```

`compile/mcp-servers.ts` `translateMcpJson` / `reverseTranslateServer` become
`toDialect(server, dialect)` / `fromDialect(entry, dialect)`. Unknown fields on an existing
entry are preserved on rewrite (tolerant writer), so OAuth blocks, `tools`, `autoApprove`
and similar survive a harness-kit edit. Today's two dialects become the `claude` and
`vscode` dialect constants; their existing tests must pass unchanged.

### 4. File codecs

| Syntax | Read | Write |
|---|---|---|
| json | existing | existing |
| jsonc | `jsonc-parser` `parse` (allow trailing commas) | `jsonc-parser` `modify` + `applyEdits` on the server entry path only |
| toml | `smol-toml` parse | existing managed-region writer from `toml-codex`, generalized to take the root table name (`mcp_servers` for codex and grok-cli) |
| yaml | `yaml` `parseDocument` | edit the `Document` node for the entry and `toString()`, which keeps comments and order |

Plugin codecs for Codex stay as they are. Copilot CLI gains a read-only directory codec
for `~/.copilot/installed-plugins/{marketplace}/{plugin}/` (`dir-copilot-plugins`).

### 5. Ids and aliases

- `SURFACE_IDS` gains `grok-build`, `grok-cli`, `devin`, `antigravity`, `zed`, `cline`,
  `goose`, `kilo`, `kiro`, `qwen`, `amp`, and loses `cursor`, `windsurf`.
- `TARGET_ALIASES` gains `cursor → grok-build`, `windsurf → devin` and is renamed
  `SURFACE_ALIASES`; `resolveSurfaceAlias` is applied at every input boundary: harness.yaml
  parse, CLI flags, `fromBundle`, state DB reads, desktop preferences load, the Rust state
  commands (`apps/desktop/src-tauri/src/commands/changes.rs` and any other reader of
  surface ids). Writers always emit canonical ids (AC-4).
- State DB rows are not rewritten in place; aliasing on read is enough and keeps the
  change reversible.
- `COMPILE_SURFACE_IDS`: `cursor` → `grok-build`, `windsurf` → `devin`; add all nine new
  surfaces (D6). Each compiles through the `agents-md` adapter (AGENTS.md + `.agents/skills`)
  and writes MCP through its own dialect store. A surface that does not read AGENTS.md
  (Qwen reads `QWEN.md` unless configured) compiles skills and MCP only, with a note.

### 6. Per-surface entries

Every entry is built from research.md. Paths listed there as UNVERIFIED are NOT added; the
builder re-checks them first (see "Left to the builder"). Highlights:

- `grok-build`: stores as today's cursor, plus `.agents/skills`, `~/.cursor/rules` (directory),
  `appBundles: ["Grok Build.app", "Cursor.app"]`, binary `grok-build` or `cursor`.
- `grok-cli`: `~/.grok/config.toml` + `.grok/config.toml` (toml, root `mcp_servers`, envRef
  plain), skills `.grok/skills`, `~/.grok/skills`, `~/.agents/skills`, instructions AGENTS.md
  and `.grok/rules` (directory, `.md` only), plugins native via `grok plugin install`
  (installer allowlist widening is ask-first; ship read-only if not approved).
- `devin`: MCP user `~/.config/devin/mcp_config.json`, project `.devin/mcp_config.json`, legacy
  read-only `~/.codeium/windsurf/mcp_config.json`; dialect `transport` field (http|sse),
  `url` (read `serverUrl` too), envRef vscode.
- `copilot-vscode`: four MCP stores (C4), deprecated pair marked with `deprecatedAfter: "2027-02"`
  for display.
- `opencode`: dialect V2 by default; codec detects V1 per file (C5); also `opencode.jsonc`.
- `antigravity`: MCP `~/.gemini/config/mcp_config.json`, `.agents/mcp_config.json`, urlField
  `serverUrl`, supports http only; skills `.agents/skills`, `~/.gemini/config/skills`;
  instructions AGENTS.md, `.agents/rules` (directory).
- `zed`, `cline`, `goose`, `kilo`, `kiro`, `qwen`, `amp`: per research.md table.

### 7. Desktop app

No new pages. Changes are data-driven: `pages/fleet/adapter-meta.ts` gains labels and icons
for new families, the Machine grid shows new columns when detected (existing hide rule), the
row drawer shows "Verified <date>" with doc links, the trust-gated note (AC-19) and a
"deprecated format" tag for C4 legacy stores.

### 8. Testing

- Fixture per new or changed MCP store, copied from the vendor doc example (cited in the
  fixture header), round-tripped through read → normalize → write → read.
- Comment-preservation tests for jsonc and yaml (AC-17, AC-18).
- Alias tests at each input boundary (AC-1, AC-2), including an old bundle fixture.
- Registry test: every surface has `verifiedAt` and at least one `docs` URL (AC-23).
- Existing suites must pass with only id renames in expectations.

## Constraints

- Definitions bundles reject unknown surface ids and families, so new surfaces need an app
  release. No bundle is published yet (`PUBLISHER_KEYS` is empty), so builds load only their
  compiled snapshot; cross-version bundle compatibility is deferred until publishing starts.
- No runtime schema compilers in core (webview CSP).
- Paths must be vendor-cited; aggregators only as leads.

## Follow-ups (not this PR)

- **Stop hard-coding surface ids in Rust.** `changes.rs` and `harness_state.rs` list ids by
  hand, so every harness change needs a Rust edit. `write-scope.json` is already generated
  from the registry by `apps/desktop/scripts/generate-write-scope.mjs`; the id list (and
  aliases) should come from the same generated file, or Rust should accept any id the core
  registry exports. Design this separately.
- Emit Agent Plugins 1.0 manifests from harness-kit plugins.
- Hooks and subagent sync once a shared format exists.

## Left to the builder

- Re-verify every UNVERIFIED item in research.md before adding it; drop what stays
  unverified and note it in the PR.
- Zed's settings file path (macOS `~/.config/zed/settings.json` expected) and whether Zed
  reads a project `.zed/settings.json` for `context_servers`.
- Binary names for `agy`, `kilo`, `qwen`, `cline`, `junie`.
- Icons for new families.
- Order of columns in the Machine grid for new surfaces.
