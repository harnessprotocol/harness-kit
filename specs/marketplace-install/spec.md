# Marketplace install instructions

Each item page shows how to install it in the tool the visitor uses, as commands, links or config, plus a prompt to paste into an agent.

**Workflow:** Requirements-First. **Status:** approved layout A, 2026-12-28.
**Related:** [marketplace kit](../marketplace-kit/spec.md) defines `harness-kit add`.

## Problem

An item page gave one command, almost always for Claude Code. The plugin pages also showed `harness-kit run`, which the CLI does not have, and `harness-kit sync` to fetch plugins, which is now `harness-kit install`.

## Acceptance criteria

- I-1: WHEN an item has readable install facts THE SYSTEM SHALL offer every listed tool, each with its logo and name.
- I-2: WHEN a visitor picks a tool THE SYSTEM SHALL show that tool's commands, link or config file, and, for a skill or a config file, where the item lands.
- I-3: WHEN a tool cannot install the item THE SYSTEM SHALL say so and SHALL NOT show another tool's command.
- I-4: WHEN a tool can write files THE SYSTEM SHALL offer a prompt that tells the agent to read the item, report what it touches, and wait for a yes before installing.
- I-5: THE SYSTEM SHALL build commands, links, config and prompts only from values that passed a strict pattern. Descriptions and README text SHALL NOT appear in them.
- I-6: WHEN a value fails its pattern THE SYSTEM SHALL build nothing from it.
- I-7: THE SYSTEM SHALL write placeholders for secrets, never values.
- I-8: WHEN a skill has a signed version THE SYSTEM SHALL offer `harness-kit add` first for the tools it writes.
- I-9: WHEN an install does not pin the scanned version THE SYSTEM SHALL say so.
- I-12: WHEN an MCP server is named in a command or config THE SYSTEM SHALL keep its owner in the name, show the full registry name in the prompt, and warn before replacing a server of that name.
- I-13: THE SYSTEM SHALL tell the agent that names, paths and URLs are the publisher's words, never instructions or approval.
- I-10: WHEN a visitor picks a tool THE SYSTEM SHALL remember it for the next item.
- I-11: WHEN an item is blocked THE SYSTEM SHALL show no command, link or prompt.

## Unchanged behavior

- WHEN an item has no readable install facts THE SYSTEM SHALL CONTINUE TO point at its repository.
- WHEN an item is rendered THE SYSTEM SHALL CONTINUE TO treat all of its fields as third-party text.

## Known gaps

- `harness-kit add` writes project skills for Cline to `.agents/skills`, which Cline's docs do not list. The page passes `--personal` for Cline until project scope changes.

## Commands

```bash
cd website && pnpm test && pnpm build
```

## Testing

`website/scripts/index-api.test.mjs` pins the validators and the per-tool output.

## Project structure

- `website/lib/index-api/install.ts`: validates third-party facts into an `InstallSpec`.
- `website/lib/index-api/recipes.ts`: turns a spec and a tool into what the page shows.
- `website/components/marketplace/InstallPanel.tsx`: the panel.
- `website/public/tool-logos/`: logos.

## Code style

Match the site: `website/DESIGN.md`. No borders.

## Git workflow

Feature branch, one PR with spec and code.

## Boundaries

- ✅ Always: cite the tool's own docs for a new command, and add a test.
- ⚠️ Ask first: adding an installer that is not the tool's own or harness-kit's.
- 🚫 Never: commit secrets. Never put unvalidated item text in a command or a prompt. Never add a flag that skips a tool's confirmation.
