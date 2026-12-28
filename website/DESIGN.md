# Design

This is the visual system of harnesskit.ai as it exists in code. Product context is in `PRODUCT.md`. The files:

- Colours: `app/site-theme.css`.
- Home page and shared component styles: `app/site-home.css`.
- Docs styles: `app/site-docs.css`.
- Fonts: `app/layout.tsx`.
- Brand marks: `components/site/HarnessKitLogo.tsx`.

## Visual world

The direction is called "Field". Pine ink sits on cool paper, with one green accent and lime for the action that matters. The headline carries the character; there is no hero illustration.

The home page is deliberately short: headline with two actions, the demo, one line of tool names, one `harness.yaml` beside its outputs, and Install. The support matrix lives at `/tools`. Keep plugin lists and feature grids off the home page.

Light (`:root`) is the default. `.dark` is the pine variant. The theme layer is site-only and is not part of `packages/design-tokens`.

`/explore` is the app as a page: one window of real screens, clickable where the app's controls are, with tabs below. It stays dark in both themes. Refresh its screens with `pnpm demo:stills` in `apps/desktop`; it writes `public/media/explore/` and `components/site/explore/screens.json`.

## Brand

- **Wordmark:** `harness-kit` in lowercase, Schibsted Grotesk 800. The hyphen is drawn as a rounded bar (`.hk-cursor`) in `--site-accent`: green on light, lime on dark.
  - The bar is a terminal cursor. It blinks three times on load, then rests.
  - It never blinks under `prefers-reduced-motion`.
  - Screen readers get a real hyphen.
- **Mark:** "Rail". Two columns of tiles, one per tool, with an accent rail running through every row: one config reaching every tool. The bottom-right tile is hollow, a gap the rail can fill.
  - On its tile: pine (`#0f1f15`) ground, paper (`#eaf3e6`) tiles, lime (`#c6f06a`) rail. Untiled: tiles in the text colour, rail in `--site-accent`.
  - It holds at 16 px. Keep the hollow tile; it is what separates the mark from a plain grid icon.
- **Placement:** the nav shows the untiled mark beside the wordmark. The footer and the docs sidebar show the wordmark only. The favicon and app icon show the mark alone on its tile.
- **Name in text:** "Harness Kit". The lowercase `harness-kit` form is the logotype only. Page titles come from the layout template (`%s | Harness Kit`), so pages set a bare title.
- **Copies to keep in sync:** the mark is drawn by hand in four places. Change them together:
  - `components/site/HarnessKitLogo.tsx`
  - `app/icon.svg` (favicon)
  - `apps/desktop/src/layouts/AppLayout.tsx` (desktop sidebar), coloured by the `brandMark*` tokens in `packages/design-tokens`.
  - `apps/desktop/src-tauri/icons/icon.svg`, the master for the desktop app icons. It sits on the macOS icon grid: an 824 px body inset 100 px in the 1024 canvas, corner radius 185, soft shadow. Never fill the whole canvas; the Dock shows a full-bleed icon larger than its neighbours. Regenerate the PNG, ICNS and ICO set from `apps/desktop` with `pnpm tauri icon src-tauri/icons/icon.svg`.
  - The share card (`app/opengraph-image.tsx`) draws the wordmark, not the mark; it shares the cursor hyphen.
- **Share card font:** `ImageResponse` cannot use the web font, so `assets/fonts/` holds static Schibsted Grotesk TTFs (500 and 800, OFL) for it.

## Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--site-bg` | `#f2f5f0` | `#070e0a` | Page ground |
| `--site-surface` | `#f8faf6` | `#0d1812` | Cards, popovers |
| `--site-surface-2` | `#e1e9de` | `#14241b` | Inline code, matrix, file cards, active sidebar item |
| `--site-ink` | `#0f1f15` | `#eaf3e6` | Text |
| `--site-ink-2` | `#43544a` | `#a9bcae` | Secondary text |
| `--site-accent` | `#0f7a45` | `#c6f06a` | Headline emphasis, links, the cursor bar, point numerals |
| `--site-lime` | `#c6f06a` | `#c6f06a` | Primary button fill and step numbers |
| `--site-glow` | `#9fd24a` | `#2f7d44` | The soft glow behind the demo and the agent card |
| `--site-on-lime` | `#0f1f15` | `#0f1f15` | Text on lime |
| `--site-code-bg` | `#0f1f15` | `#040906` | The harness.yaml block |
| `--site-code-key` | `#c6f06a` | `#c6f06a` | YAML keys in that block |
| `--site-ok` | `#0f7a45` | `#9ee0a8` | Matrix: native |
| `--site-translated` | `#2d6a8a` | `#8cc8e6` | Matrix: translated |
| `--site-warn` | `#8a5a00` | `#e8bf6a` | Matrix: harness.yaml only |
| `--site-line` | ink at 10% | ink at 10% | Hairline rules in tables only |

Rules:
- Lime is a fill colour. On light ground it is not readable as text, so use it as text only on pine.
- Fumadocs `--color-fd-*` and the shared `--bg-*`, `--fg-*` and `--accent` variables are mapped onto these tokens (`site-theme.css`, `site-overrides.css`). Docs, marketplace and explore follow the same palette.
- `global.css` styles every `<code>` with `!important`. Site rules that restyle code have to use `!important` too.

## Typography

- One family: Schibsted Grotesk for text and display. `--font-display` points at `--font-sans`, and `.font-display` is weight 750.
- Code is JetBrains Mono.
- Hero headline: weight 800, tracking `-0.035em`, line-height 0.98, `clamp(2.6rem, 6.4vw, 5.4rem)`. The emphasised half is upright, in `--site-accent`.
- Section headings: weight 800, tracking `-0.03em`.
- Docs h1: weight 800. Docs h2: weight 750.

## Shape and depth

- No borders on elements. Separate with surface steps and spacing.
- Radii are 10 to 14px on blocks and 6px on inline code.
- Shadows are only for the demo video, and use `--site-shadow`.

## Install panel

`components/marketplace/InstallPanel.tsx`.

- Type: 14px for labels and titles, 13px JetBrains Mono for code, 12px for meta.
- Tool logos (`public/tool-logos/`) sit on a tile of 32px in the picker and 40px in headers, with the glyph at 5/8 of the tile. Colour logos keep their colours. Single-colour logos take the text colour. A tool with no logo gets its first letter.
- Picker buttons are at least 52px tall and 10px round. Cards are 14px round.
- The picked tool is the only one with an accent ring.

## Marketplace covers

Every marketplace card and item page opens with a cover (`components/marketplace/ItemCover.tsx`).

- Our copy of a README image when the index has one and its shape fits. Copies come only from permissively licensed repos, are served from our image host, and are credited on the item page.
- Otherwise a drawn cover: tiles in the topic or kind colour, one in the accent, with the owner's avatar or initials. The same item always draws the same tiles.
- harness-kit's own plugins carry the Rail mark on their category colour.
