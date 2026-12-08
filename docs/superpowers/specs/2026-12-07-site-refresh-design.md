# harnesskit.ai refresh: design

## Intent and why
The public site describes a product that no longer exists (Observatory, Memory, Comparator, a fake sessions dashboard) and has no real demo. The README and desktop app now say something different: the MCP servers, skills, instructions and permissions each AI coding tool keeps in its own files are held in one `harness.yaml` and compiled into each tool's native files. The site should say that, show it with the real demo clip, and feel designed rather than assembled.

Visitor goal (decided): watch the demo, then install.

## Goals
- Home page leads with the one-sentence problem, the real demo (`docs/media/demo.mp4`, poster from the GIF), and the install command directly beneath.
- Every claim matches what ships today (README claims are the reference; "sample data" stays labelled).
- One coherent visual system across home, docs, marketplace, explore, changelog, nav, footer, OG image.
- Remove retired features and the fake `DesktopMock` dashboard; use real app screenshots or clip frames.
- Docs and marketplace keep working: same routes, search, MDX content, install widgets.

## Non-goals
- No rewrite of docs content, plugin data, or marketplace logic.
- No new backend, analytics, or auth. No hosting or deploy change.

## Anti-goals
- A pretty site that overclaims (a tool shown as supported when it is source-only; retired features).
- Broken docs links, lost search, failed `next build`, or a heavy page (clip lazy-loaded, poster first).
- Hard thick borders (user preference): soft surfaces, spacing, shadow.

## Constraints
- Next 16, fumadocs-ui 16, Tailwind 4; `website/` has no own lockfile.
- Colours come from `packages/design-tokens` (edit `tokens.ts`, run generate); never hand-edit generated blocks.
- Capability matrix stays generated from `@harness-kit/core`.
- Public repo: no token-shaped strings, no invented statistics.
- Light and dark both work; honour `prefers-reduced-motion`.
- Copy: flat and plain, no banned words, no em dashes in short copy.

## Approaches
1. Story-first home, tokens carry the rest: lowest risk.
2. **Full bespoke redesign (John's pick):** new home, nav, footer, plus a new docs-shell treatment and new marketplace card and detail layouts.
3. Copy and imagery swap only: rejected, not a big refresh.

Risk of 2 is breaking docs pages that work today. Mitigation: restyle fumadocs through its layout slots and CSS variables, keep its components and routing, check every route class in a browser.

## Design
- **Home:** hero (problem sentence, demo clip in a framed app window, install command with copy button, docs link) → how it works (one file compiled into each tool's files, as a diagram) → four proof points from the README (see it all, copy what's missing, catch drift, port a setup), each with a real screenshot → generated capability matrix → marketplace strip (17 plugins) → install CTA.
- **Nav/footer:** rebuilt, minimal, same destinations (Docs, Marketplace, Explore, Changelog, GitHub).
- **Docs shell:** fumadocs layout kept; new type scale, sidebar, TOC, code block and callout styling.
- **Marketplace:** new plugin and profile cards, detail pages, trust badge and install widget; behaviour unchanged.
- **Explore, changelog, OG image:** moved onto the same system.
- **Imagery:** stills from the recorded demo flow (`pnpm --filter @harness-kit/desktop demo:record` with `DEMO_SHOTS`), not JSX mocks.

## Builder's calls (John can override)
- Branch `c/site-refresh` from main; one PR if reviewable, else home + shell first, marketplace second.
- Keep Inter variable unless mockups show a clearly better pairing.
- Keep azure accent and warm-neutral base; any palette shift goes through `tokens.ts` so the desktop app stays in step.
- Verify: `next build`, browser pass at 1440/768/390 in light and dark, clip lazy and poster-first.

## Builder-check answers (my calls)
- **Screenshots:** the recorder is Playwright against the Vite dev server with a faked Tauri bridge, so no Tauri build is needed (it ran this session). Stills come from `DEMO_SHOTS`; fall back to frames from `demo.mp4` only if a flow can't be captured.
- **Matrix:** it already renders native, translated, source-only and unsupported from core's registry, so no core change; the site only adds a plain legend.
- **Retired features (corrected after review):** only the Agents app page is truly retired (`apps/agents.md`, already a tombstone): delete it and fix inbound links. Observatory was renamed Usage (`nav.ts:47`): keep the page, retitle it. Comparator ships as a Labs opt-in (`nav.ts:51`): keep it, labelled Labs. `concepts/memory` documents the shipping `membrain` plugin: keep. The home page stops selling any of these as headline features. `architecture-diagram.tsx` hardcodes nav groups and must match `nav.ts`.
- **Copy:** README wording is the source for the problem sentence and proof points, lightly edited for the page. The "17 plugins" count is read from marketplace data, not hardcoded.
- **Docs shell fallback:** use fumadocs layout slots and CSS variables; if a treatment needs more, ship the reduced version rather than replace fumadocs components.
- **Palette:** stay within current tokens. A token change would touch the desktop app and is out of this PR.

## Review findings folded in
- **Point of view:** the hero names one pain: the same MCP server configured three ways in three tools, one quietly broken. The headline is built on that and gets John's sign-off in the mockup before build.
- **Proof inventory:** a real `harness.yaml` shown beside the native files it compiles to (diffable text); the drift check; release version from GitHub; the generated matrix as the honesty proof. Hero copy claims only what the matrix shows as native or translated. Plugin strip is labelled "for Claude Code". Sample-data label stays; the not-notarized install step is explained on the page.
- **Install:** the desktop cask sits under the clip (matches the demo); CLI and plugin installs sit behind one disclosure.
- **One signature visual:** the YAML-to-native-files transform carries the page; two screenshot tiles, not four.
- **Docs shell:** `--color-fd-*` overrides in `global.css` are bare HSL triplets, which fumadocs 16 ignores. First step: convert them to full `hsl(...)` values wired to design-tokens. `slots` exists on `DocsLayout`, so the slot route is feasible.
- **Redirects:** `output: 'export'` means `redirects()` does nothing and `website/public/` does not exist. Add `website/public/_redirects` for each removed slug, and a link-check script over content and hrefs in the verify step (the build does not catch broken links).
- **Demo asset:** commit `demo.mp4` to `website/public/media/` with a small poster (not the 4 MB GIF); no workflow path-filter change needed.
- **Deploy:** a push to main deploys only the preview branch; production needs a release or a `workflow_dispatch`. Go-live is a separate, named step.
- **Build prerequisites:** gitignored `marketplace.generated.json` and `capability-matrix.generated.json` must be generated before `next build` (steps as in `deploy-docs.yml`). The matrix legend includes `not-applicable`. `DesktopMock` is also used outside the home page; check before deleting.

## Acceptance criteria
- WHEN the home page loads at 1440 or 390 wide THE SYSTEM SHALL show the demo poster and the install command above the fold.
- WHEN the page loads THE SYSTEM SHALL NOT fetch the MP4 before the visitor presses play or the clip scrolls into view.
- WHEN the site is built THE SYSTEM SHALL contain no "Agents app" or retired-feature headline strings (grep of the output), and the link check SHALL pass.
- WHEN `next build` runs after the generate steps THE SYSTEM SHALL succeed.
- Before/after screenshots of five routes (home, a docs page, marketplace, a plugin, explore) in light and dark are reviewed by John.

## Direction chosen: A, Paper, dark-forward
Serif display headline (Fraunces) over a warm-neutral dark ground, azure accent, mono for code. Dark is the default theme; a light theme follows from the same tokens. Hero "One configuration for all your AI coding tools." (chosen by John), with a subhead that teaches the word "harness", install under it, the YAML-to-native-files transform as the signature visual, wide demo, four numbered points, generated tool-support table, plugin list labelled "for Claude Code", install CTA with the not-notarized note, footer. Mockup: `website/app/mock/a` (throwaway).

## Open for John
1. Scope: reviewers recommend PR 1 = home, nav, footer, docs shell polish via tokens, retired-content fixes; PR 2 = marketplace redesign only if still wanted. Doc currently says full redesign, sequenced that way.

## Left to the builder
Exact layout, motion, illustration and screenshot choice, within the above.
