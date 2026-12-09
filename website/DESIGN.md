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

## Brand

- **Wordmark:** `harness-kit` in lowercase, Schibsted Grotesk 800. The hyphen is drawn as a rounded bar (`.hk-cursor`) in `--site-accent`: green on light, lime on dark.
  - The bar is a terminal cursor. It blinks three times on load, then rests.
  - It never blinks under `prefers-reduced-motion`.
  - Screen readers get a real hyphen.
- **Mark:** a prompt chevron with the same bar under it, read as `>_`. Use it only where the wordmark does not fit: favicon, app icon, share card.
  - Draw it on a pine tile (`#0f1f15`) with a light chevron (`#eaf3e6`) and a lime bar (`#c6f06a`).
- **Placement:** the nav, the footer and the docs sidebar show the wordmark only.
- **Name in text:** "Harness Kit". The lowercase `harness-kit` form is the logotype only. Page titles come from the layout template (`%s | Harness Kit`), so pages set a bare title.
- **Copies to keep in sync:** the mark is drawn by hand in four places. Change them together:
  - `components/site/HarnessKitLogo.tsx`
  - `app/icon.svg` (favicon)
  - `app/opengraph-image.tsx` (share card)
  - `apps/desktop/src-tauri/icons/icon.svg`, the master for the desktop app icons. Regenerate the PNG, ICNS and ICO set from `apps/desktop` with `pnpm tauri icon src-tauri/icons/icon.svg`. The desktop sidebar draws the mark from the `brandMark*` tokens in `packages/design-tokens`.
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
