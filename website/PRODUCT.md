# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Developers who use two or more AI coding tools (Claude Code, Cursor, Codex and similar) and keep re-creating the same MCP servers, skills, instructions and permissions in each tool's own files. They install from the terminal (Homebrew) and judge a tool in seconds. Confirmed with the owner on 2026-12-07.

## Product Purpose
harness-kit keeps one `harness.yaml` and writes each AI coding tool's own config files from it. harnesskit.ai holds the docs, a plugin marketplace and an explorer. Success is a visitor who understands this in one viewport, watches the demo, and installs.

## Positioning
One source-of-truth file compiled into each tool's native format, with a capability matrix generated from the code so the site cannot claim more than is built. Not a Claude Code-only marketplace.

## Operating Context
Terminal and editor. Install is `brew install --cask harnessprotocol/tap/harness-kit` (desktop app) or the CLI formula. Tool config lives in dot folders such as `.claude/`, `.cursor/`, `.codex/`. Docs are fumadocs MDX; the site is a Next static export on Cloudflare Pages.

## Capabilities and Constraints
- Tool support levels per resource are native, translated, harness.yaml only, or unsupported. Do not claim more than the generated matrix says.
- Hero headline is approved: "One configuration for all your AI coding tools."
- Static export; no server runtime. Docs theme (fumadocs-ui) must keep working in light and dark.
- Writing rules: flat and plain copy, no em dashes, no invented statistics.

## Brand Commitments
Keep the name "harness-kit" and the file name `harness.yaml`. The current logo, colors and type are all replaced (owner dislikes the serif hero font, the brown-tinted dark ground and the logo). Owner wants a logo with concept and character (a literal gear object such as a carabiner was liked), a design with distinct character that still reads modern and professional, and no hard thick borders (prefers soft shapes).

## Evidence on Hand
Real demo video and poster in `website/public/media/`. A generated tool-support matrix. No testimonials, customer logos or benchmarks exist; do not invent any.

## Product Principles
- Show the mechanism (one file in, each tool's files out) before any claim.
- The site must not claim more than the code does.
- Plain words and real files over decoration.
- Character comes from the object and the mark, not from noise.
