import { Command, CommanderError } from "commander";
import chalk from "chalk";
import { validateCommand } from "./commands/validate.js";
import { compileCommand } from "./commands/compile.js";
import { migrateCommand } from "./commands/migrate.js";
import { checkCommand } from "./commands/check.js";
import { detectCommand } from "./commands/detect.js";
import { doctorCommand } from "./commands/doctor.js";
import { initCommand, initSkillCommand } from "./commands/init.js";
import { scanCommand } from "./commands/scan.js";
import { startCommand } from "./commands/start.js";
import { syncCommand } from "./commands/sync.js";
import { importCommand } from "./commands/import.js";
import { statusCommand } from "./commands/status.js";
import { diffCommand } from "./commands/diff.js";
import { fixCommand } from "./commands/fix.js";
import { captureCommand } from "./commands/capture.js";
import { reconcileCommand } from "./commands/reconcile.js";
import { applyCommand } from "./commands/apply.js";
import { addCommand } from "./commands/add.js";
import { rollbackCommand } from "./commands/rollback.js";
import { surfaceSyncCommand } from "./commands/surface-sync.js";
import {
  skillsApplyCommand,
  skillsDiscoverCommand,
  skillsPromoteCommand,
  skillsReconcileCommand,
  skillsRollbackCommand,
  skillsUpdateCommand,
} from "./commands/skills.js";
import {
  listOrganizations,
  createOrganization,
  joinOrganization,
} from "./commands/org.js";
import { syncOrganizationRollout } from "./commands/org-rollout.js";
import { authLoginCommand, authLogoutCommand, authStatusCommand } from "./commands/auth.js";
import {
  keygenCommand,
  offerCommand,
  acceptCommand,
} from "./commands/exchange.js";
import {
  attachTelemetryHook,
  defaultStatePath,
  isReleaseBuild,
  maybeSendTelemetry,
  telemetryCommand,
  TELEMETRY_TIMEOUT_MS,
} from "./commands/telemetry.js";

declare const __CLI_VERSION__: string;
declare const __CLI_RELEASE__: boolean | undefined;

// NO_COLOR / dumb terminal support (https://no-color.org)
if (process.env.NO_COLOR !== undefined || process.env.TERM === "dumb") {
  chalk.level = 0;
}

const program = new Command();
let pendingTelemetry: Promise<void> | undefined;

program
  .name("harness-kit")
  .description("One setup for every AI coding tool")
  .version(__CLI_VERSION__)
  .option("--no-color", "Disable colored output")
  .hook("preAction", (thisCommand) => {
    if (thisCommand.opts().color === false) {
      chalk.level = 0;
    }
  });

const releaseBuild = isReleaseBuild(typeof __CLI_RELEASE__ === "undefined" ? false : __CLI_RELEASE__);

attachTelemetryHook(program, () => {
  pendingTelemetry = maybeSendTelemetry({
    env: process.env,
    statePath: defaultStatePath(),
    version: typeof __CLI_VERSION__ === "string" ? __CLI_VERSION__ : "0.0.0",
    releaseBuild,
    fetchFn: fetch,
    now: new Date(),
    stderr: (s) => process.stderr.write(s),
  });
});

program
  .command("start")
  .description("Scan the AI coding tools on this machine and offer to write one harness.yaml from them")
  .option("--yes", "Write ~/.harness/harness.yaml without asking")
  .option("--json", "Output a machine-readable report (never prompts)")
  .addHelpText(
    "after",
    `
Running harness-kit with no command does the same thing.

Examples:
  npx @harnessprotocol/cli          Scan, preview, and ask before writing
  harness-kit start --yes           Write without asking`,
  )
  .action(async (flags) => {
    await startCommand(flags);
  });

program
  .command("add")
  .description("Add marketplace skills, pinned and verified, to a harness.yaml and your tools")
  .argument("<items...>", "Item references, as <id>@<version>")
  .option("--project", "Add to ./harness.yaml")
  .option("--personal", "Add to ~/.harness/harness.yaml")
  .option("--target <targets>", "Tools to write skills for, comma separated")
  .option("--yes", "Write without the final question")
  .addHelpText(
    "after",
    `
Examples:
  harness-kit add gh:owner/repo/skills/review@<version>
  harness-kit add <item> --project --target claude-code,codex --yes`,
  )
  .action(async (items: string[], flags) => {
    await addCommand(items, flags);
  });

program
  .command("validate")
  .description("Validate a Harness Protocol v1 or v2 profile")
  .argument("[path]", "Path to harness.yaml", "harness.yaml")
  .option("--json", "Output results as JSON")
  .addHelpText(
    "after",
    `
Examples:
  harness-kit validate                    Validate ./harness.yaml
  harness-kit validate ~/dotfiles/harness.yaml   Validate a specific file`,
  )
  .action(async (path: string, flags) => {
    await validateCommand(path, flags);
  });

program
  .command("migrate")
  .description("Migrate a harness profile to the current protocol version (v2.1)")
  .argument("[path]", "Path to harness.yaml", "harness.yaml")
  .option("--write", "Write the migrated profile back to the file (default is a dry run)")
  .addHelpText(
    "after",
    `
Examples:
  harness-kit migrate                 Preview the migration for ./harness.yaml (dry run)
  harness-kit migrate --write         Migrate ./harness.yaml in place
  harness-kit migrate ~/team.yaml     Preview the migration for a specific file`,
  )
  .action(async (path: string, flags) => {
    await migrateCommand(path, flags);
  });

program
  .command("compile")
  .description("Compile harness.yaml into native config files for AI coding tools")
  .argument("[path]", "Path to harness.yaml", "harness.yaml")
  .option(
    "--target <targets>",
    "Target platforms: claude-code, grok-build, copilot-vscode, codex, opencode, devin, gemini, junie, grok-cli, antigravity, zed, cline, goose, kilo, kiro, qwen, amp, agents-md (alias of codex: AGENTS.md and .agents/skills); cursor and windsurf are accepted aliases of grok-build and devin (comma-separated), or all",
  )
  .option("--dry-run", "Preview output without writing files")
  .option("--clean", "Remove orphaned marker blocks from previous compilations")
  .option("--verbose", "Show skipped slots and extra detail")
  .option("--force", "Recompile even if source fingerprint is unchanged")
  .option("--watch", "Watch harness.yaml and recompile automatically on change")
  .addHelpText(
    "after",
    `
Examples:
  harness-kit compile                           Interactive platform detection
  harness-kit compile --target all --dry-run    Preview output for all platforms
  harness-kit compile --target claude-code      Compile for Claude Code only
  harness-kit compile --target grok-build,copilot-vscode   Compile for Grok Build and Copilot
  harness-kit compile --clean                   Compile and remove orphaned blocks
  harness-kit compile --watch                   Recompile automatically on harness.yaml changes`,
  )
  .action(async (path: string, flags) => {
    await compileCommand(path, flags);
  });

program
  .command("install")
  .description("Fetch plugins into ~/.harness/cache/ and write harness.lock")
  .argument("[path]", "Path to harness.yaml", "harness.yaml")
  .option("--frozen", "Verify cached plugins without fetching (for CI)")
  .option("--locked", "Fail if harness.lock is out of date with harness.yaml, then fetch")
  .addHelpText(
    "after",
    `
Examples:
  harness-kit install            Fetch missing plugins, refresh harness.lock
  harness-kit install --frozen   Verify cache is intact (no network, for CI)
  harness-kit install --locked   Fail if lock is stale, then fetch

Workflow: harness-kit install && harness-kit compile

Note: this was 'harness-kit sync' before v0.2. 'sync' is now cross-surface
resource sync — see 'harness-kit sync --help'.`,
  )
  .action(async (path: string, flags) => {
    await syncCommand(path, flags);
  });

program
  .command("sync")
  .description("Copy resources between harness surfaces to close machine gaps")
  .option("--from <surface>", "Only copy FROM this surface")
  .option("--to <surface...>", "Only copy TO these surfaces")
  // The value name must be a bare identifier ending in `...` for commander
  // to treat the option as variadic. `<kind[:name]...>` silently yields a
  // STRING instead of an array, which crashed every `sync --only`.
  .option("--only <kind...>", "Only these resource kinds, or one named resource (kind, or kind:name)")
  .option("--scope <scope>", "user (default) or project", "user")
  .option("--dry-run", "Report proposed actions without writing (the default)")
  .option(
    "--yes",
    "Apply the proposed actions. For plugin rows this RUNS the target surface's own installer",
  )
  .option("--json", "Output machine-readable JSON")
  .option("--prompt", "Generate agent prompts for the selected actions instead of applying")
  .option("--out <path>", "Also write generated prompts to this file")
  .option("--reveal-secrets", "Include literal secret values in generated prompts")
  // Retired flags from the pre-v0.2 sync: accepted only so the action can
  // fail with the mapping to `install` instead of a generic parse error.
  .option("--frozen", "(retired — see harness-kit install)")
  .option("--locked", "(retired — see harness-kit install)")
  .addHelpText(
    "after",
    `
Bare 'sync' reports and writes nothing. Applying requires --yes.

Examples:
  harness-kit sync                                    Show every gap and its action
  harness-kit sync --only mcp-server                  Just MCP servers
  harness-kit sync --from claude-code --to grok-build     One direction
  harness-kit sync --only mcp-server:postgres --yes   Apply one resource
  harness-kit sync --to pi --prompt                   Agent prompts for cells we cannot write

Plugin rows are applied by running the target surface's own installer
(claude plugin install / codex plugin add / copilot plugin install), not by
editing its config. Filter with --only before --yes if you would rather not
spawn one per gap.

Note: plugin installation moved to 'harness-kit install' in v0.2.`,
  )
  .action(async (flags) => {
    await surfaceSyncCommand(flags);
  });

program
  .command("check")
  .description("Check compiled output is in sync with harness.yaml (drift detection)")
  .argument("[path]", "Path to harness.yaml", "harness.yaml")
  .option(
    "--target <targets>",
    "Target platforms to check (comma-separated; agents-md is an alias of codex), or all",
  )
  .option("--json", "Output results as JSON")
  .addHelpText(
    "after",
    `
Examples:
  harness-kit check                         Check all targets
  harness-kit check --target grok-build,copilot-vscode Check specific targets

Exit code 0 if all ok. Exit code 1 if any drift or missing.`,
  )
  .action(async (path: string, flags) => {
    await checkCommand(path, flags);
  });

program
  .command("detect")
  .description("Show which AI coding platforms are detected in the current directory")
  .option("--json", "Output results as JSON")
  .action(async (flags) => {
    await detectCommand(flags);
  });

const initCmd = program
  .command("init")
  .description("Scaffold a new harness.yaml or plugin skill")
  .argument("[path]", "Output path for harness.yaml", "harness.yaml")
  .action(async (path: string) => {
    await initCommand(path);
  });

initCmd
  .command("skill")
  .description("Scaffold a new plugin skill")
  .argument("<name>", "Skill name (lowercase kebab-case)")
  .addHelpText(
    "after",
    `
Examples:
  harness-kit init skill my-skill
  harness-kit init skill code-review

Creates:
  skills/<name>/SKILL.md   — Skill definition template
  plugin.json              — Plugin manifest (if not present)`,
  )
  .action(async (name: string) => {
    await initSkillCommand(name);
  });

program
  .command("import")
  .description("Scan existing AI tool configs and synthesize a harness.yaml")
  .option("--global", "Also scan user-level (global) config roots, merged into the result")
  .option("--dry-run", "Preview the synthesized harness.yaml without writing it")
  .option("--force", "Overwrite an existing harness.yaml")
  .addHelpText(
    "after",
    `
Examples:
  harness-kit import                Scan the current project and write harness.yaml
  harness-kit import --dry-run      Preview the synthesized harness.yaml
  harness-kit import --global       Also scan global config, merged into the result
  harness-kit import --force        Overwrite an existing harness.yaml`,
  )
  .action(async (flags) => {
    await importCommand(flags);
  });

program
  .command("capture")
  .description("Capture native configuration into a Harness Kit profile")
  .option("--portable", "Export a Protocol v1 project profile without native vendor blocks")
  .option("--scope <scope>", "Capture scope: personal, project, or session", "project")
  .option("--output <path>", "Output profile path")
  .option("--dry-run", "Preview without writing")
  .option("--yes", "Write the captured profile (default is preview only)")
  .option("--force", "Replace an existing profile transactionally")
  .option("--json", "Output a machine-readable capture report")
  .action(async (flags) => {
    await captureCommand(flags);
  });

const collectResolution = (value: string, previous: string[]): string[] => [...previous, value];

program
  .command("reconcile")
  .description("Three-way reconcile native state, the last-applied base, and layered profiles")
  .argument("[path]", "Project harness profile", "harness.yaml")
  .option("--organization <path>", "Organization profile")
  .option("--personal <path>", "Personal profile (defaults to ~/.harness/harness.yaml when present; ~/.claude/harness.yaml is a read-only fallback)")
  .option("--session <path>", "Ephemeral session overlay")
  .option("--target <targets>", "Comma-separated targets, or all", "all")
  .option("--resolve <conflict=choice>", "Resolve one conflict; may be repeated", collectResolution, [])
  .option("--json", "Output the full reconciliation plan as JSON")
  .action(async (path: string, flags) => {
    await reconcileCommand(path, flags);
  });

program
  .command("apply")
  .description("Preview or transactionally apply a reconciled whole-harness configuration")
  .argument("[path]", "Project harness profile", "harness.yaml")
  .option("--organization <path>", "Organization profile")
  .option("--personal <path>", "Personal profile (defaults to ~/.harness/harness.yaml when present; ~/.claude/harness.yaml is a read-only fallback)")
  .option("--session <path>", "Ephemeral session overlay (source-only unless a target has native support)")
  .option("--target <targets>", "Comma-separated targets, or all", "all")
  .option("--resolve <conflict=choice>", "Resolve one conflict; may be repeated", collectResolution, [])
  .option("--adopt", "Explicitly claim an unowned native file shown in the preview")
  .option("--yes", "Apply the previewed transaction (default is preview only)")
  .option("--json", "Output the apply preview as JSON")
  .action(async (path: string, flags) => {
    await applyCommand(path, flags);
  });

program
  .command("rollback")
  .description("Preview or restore a complete prior Harness Kit transaction")
  .option("--transaction <id|path>", "Transaction id from --list, or a manifest path (defaults to last-known-good)")
  .option("--list", "List recorded rollback points, newest first")
  .option("--yes", "Execute the rollback (default is preview only)")
  .option("--json", "Output the rollback preview as JSON")
  .action(async (flags) => {
    await rollbackCommand(flags);
  });

const addSkillLayerOptions = (command: Command): Command => command
  .option("--organization <path>", "Organization profile")
  .option("--personal <path>", "Personal profile (defaults to ~/.harness/harness.yaml when present; ~/.claude/harness.yaml is a read-only fallback)")
  .option("--session <path>", "Ephemeral session overlay")
  .option("--target <targets>", "Comma-separated targets, or all", "all")
  .option("--resolve <conflict=choice>", "Resolve one conflict; may be repeated", collectResolution, [])
  .option("--json", "Output machine-readable JSON");

const skillsCommand = program
  .command("skills")
  .description("Discover, promote, reconcile, deploy, update, and roll back skill catalogs");

skillsCommand
  .command("discover")
  .description("Discover project and optional personal skills, grouped by content fingerprint")
  .option("--global", "Include personal catalogs")
  .option("--json", "Output machine-readable JSON")
  .action(async (flags) => {
    await skillsDiscoverCommand(flags);
  });

skillsCommand
  .command("promote")
  .description("Pin an in-place skill or package it as a validated content-addressed capsule")
  .argument("<directory>", "Skill directory containing SKILL.md")
  .option("--mode <mode>", "Promotion mode: reference or capsule", "reference")
  .option("--scope <scope>", "Catalog scope: organization, personal, or project", "personal")
  .option("--organization <id>", "Organization id for organization-scope submission")
  .option("--profile <path>", "Profile to update")
  .option("--source <owner/repo/path>", "Explicit source identity")
  .option("--revision <commit>", "Pinned source revision")
  .option("--publisher <name>", "Capsule publisher", "personal")
  .option("--name <name>", "Deployment alias (defaults to skill frontmatter)")
  .option("--version <version>", "Capsule semantic version", "0.1.0")
  .option("--include <path>", "Explicit local dependency; may be repeated", collectResolution, [])
  .option("--replace", "Choose this skill as the explicit winner for an existing alias")
  .option("--exception <id>", "Audited administrator exception scoped to this artifact digest")
  .option("--yes", "Commit the promotion (default is preview only)")
  .option("--json", "Output machine-readable JSON")
  .action(async (directory: string, flags) => {
    await skillsPromoteCommand(directory, flags);
  });

const skillsReconcile = addSkillLayerOptions(
  skillsCommand.command("reconcile").description("Three-way reconcile only skill resources"),
).argument("[path]", "Project harness profile", "harness.yaml");
skillsReconcile.action(async (path: string, flags) => {
  await skillsReconcileCommand(path, flags);
});

const skillsApply = addSkillLayerOptions(
  skillsCommand.command("apply").description("Preview or deploy only reconciled skill resources"),
)
  .argument("[path]", "Project harness profile", "harness.yaml")
  .option("--adopt", "Explicitly claim an unowned native skill file")
  .option("--yes", "Apply transactionally (default is preview only)");
skillsApply.action(async (path: string, flags) => {
  await skillsApplyCommand(path, flags);
});

const skillsUpdate = addSkillLayerOptions(
  skillsCommand.command("update").description("Preview or approve pinned skill catalog updates"),
)
  .argument("[path]", "Project harness profile", "harness.yaml")
  .option("--adopt", "Explicitly claim an unowned native skill file")
  .option("--yes", "Approve and apply updates (default is preview only)");
skillsUpdate.action(async (path: string, flags) => {
  await skillsUpdateCommand(path, flags);
});

skillsCommand
  .command("rollback")
  .description("Preview or roll back a skill deployment transaction")
  .option("--transaction <path>", "Transaction manifest (defaults to last-known-good)")
  .option("--yes", "Execute the rollback")
  .option("--json", "Output machine-readable JSON")
  .action(async (flags) => {
    await skillsRollbackCommand(flags);
  });

program
  .command("status")
  .description("Show the fleet: which harnesses are installed, where, and how drifted")
  .option("--global", "Include the personal catalog and global native tool state")
  .option("--json", "Output the raw FleetReport as JSON")
  .option("--baseline <path>", "Diff the machine against a team baseline harness.yaml (AC-10)")
  .addHelpText(
    "after",
    `
Examples:
  harness-kit status              Human-readable fleet table
  harness-kit status --json       Machine-readable FleetReport`,
  )
  .action(async (flags) => {
    await statusCommand(flags);
  });

program
  .command("diff")
  .description("Show drift between harness.yaml and deployed tool configs")
  .argument("[path]", "Path to harness.yaml", "harness.yaml")
  .option(
    "--target <targets>",
    "Target platforms to check (comma-separated), or all",
  )
  .option("--from <surface>", "Cross-surface mode: compare from this surface")
  .option("--to <surface>", "Cross-surface mode: compare to this surface")
  .option("--only <kind[:name]>", "Cross-surface mode: filter rows by kind or kind:name prefix")
  .option("--json", "Output the raw DriftReport as JSON")
  .addHelpText(
    "after",
    `
Examples:
  harness-kit diff                        Show drift for all targets
  harness-kit diff --target claude-code   Show drift for Claude Code only
  harness-kit diff --from claude-code --to grok-build   Compare two surfaces' observed state
  harness-kit diff --from claude-code --to grok-build --only mcp-server   Only MCP server rows

Exit code 0 if no drift. Exit code 1 if any drift.`,
  )
  .action(async (path: string, flags) => {
    await diffCommand(path, flags);
  });

program
  .command("fix")
  .description("Repair drift between harness.yaml and deployed tool configs")
  .argument("[path]", "Path to harness.yaml", "harness.yaml")
  .option(
    "--target <targets>",
    "Target platforms to fix (comma-separated), or all",
  )
  .option("--apply", "Execute the fix plan (default is dry-run preview only)")
  .option("--yes", "Skip the confirmation prompt when applying")
  .option("--json", "Output the raw FixPlan as JSON")
  .addHelpText(
    "after",
    `
Examples:
  harness-kit fix                  Preview the fix plan (dry run, default)
  harness-kit fix --apply          Apply the fix plan (writes a backup first)
  harness-kit fix --apply --yes    Apply without the confirmation prompt

"user-modified-outside" items are never auto-repaired — they are listed for manual review.`,
  )
  .action(async (path: string, flags) => {
    await fixCommand(path, flags);
  });

program
  .command("doctor")
  .description("Warn about surface definitions not verified against vendor docs in over 120 days")
  .option("--json", "Output stale surfaces as JSON")
  .action(async (flags) => {
    await doctorCommand(flags);
  });

program
  .command("scan")
  .description("Run security scan on a plugin directory")
  .argument("[path]", "Path to plugin directory", ".")
  .option("--json", "Output results as JSON")
  .addHelpText(
    "after",
    `
Examples:
  harness-kit scan                        Scan current directory
  harness-kit scan ./plugins/research     Scan a specific plugin`,
  )
  .action(async (path: string, flags) => {
    await scanCommand(path, flags);
  });

const orgCommand = program
  .command("org")
  .description("Manage organizations");

orgCommand
  .command("list")
  .description("List all organizations")
  .action(async () => {
    await listOrganizations();
  });

orgCommand
  .command("create")
  .description("Create a new organization")
  .action(async () => {
    await createOrganization();
  });

orgCommand
  .command("join")
  .description("Join an organization")
  .argument("<slug>", "Organization slug to join")
  .action(async (slug: string) => {
    await joinOrganization(slug);
  });

orgCommand
  .command("rollout-sync")
  .description("Preview or apply the rollout assigned to this device")
  .argument("<organization>", "Organization id")
  .option("--project <path>", "Project harness profile", "harness.yaml")
  .option("--target <targets>", "Comma-separated targets, or all", "all")
  .option("--adopt", "Explicitly claim unowned native files shown in the preview")
  .option("--yes", "Apply an optional rollout; organization-mandated updates apply automatically")
  .option("--json", "Output a machine-readable rollout result")
  .action(async (organization: string, flags) => {
    await syncOrganizationRollout(organization, flags);
  });

const authCommand = program.command("auth").description("Authenticate with the Harness Kit registry");
authCommand.command("login").description("Authorize this device with a short-lived session").action(authLoginCommand);
authCommand.command("status").description("Show registry authentication status").action(authStatusCommand);
authCommand.command("logout").description("Remove the local registry session").action(authLogoutCommand);

// ─── exchange command group ───────────────────────────────────────────────────

const exchangeCommand = program
  .command("exchange")
  .description("Peer-to-peer harness fragment sharing (HEP-7)");

exchangeCommand
  .command("keygen")
  .description("Generate an ed25519 keypair for Exchange")
  .option("--force", "Overwrite an existing keypair")
  .option("--json", "Output as JSON")
  .action(async (flags) => {
    await keygenCommand(flags);
  });

exchangeCommand
  .command("offer")
  .description("Build and sign an offer envelope from a fragment file")
  .argument("<fragment>", "Path to the fragment .harness.yaml file")
  .option("--out <file>", "Write the offer envelope to a file (default: stdout)")
  .option("--expires <value>", "Expiry: ISO 8601 or +Nd/+Nh shorthand (default: +7d)")
  .option("--message <text>", "Optional message to include in the offer")
  .option("--json", "Force JSON output")
  .action(async (fragment: string, flags) => {
    await offerCommand(fragment, flags);
  });

exchangeCommand
  .command("accept")
  .description("Review and accept/edit/reject a received offer envelope")
  .argument("<offer>", "Path to the offer JSON file")
  .option("--into <harness>", "Target harness.yaml to add the extends entry (default: ./harness.yaml)")
  .option("--yes", "Auto-accept without the interactive prompt (preview is still shown)")
  .option("--json", "Output result as JSON")
  .action(async (offer: string, flags) => {
    await acceptCommand(offer, flags);
  });

const telemetryGroup = program
  .command("telemetry")
  .description("Show or change anonymous usage telemetry (https://harnesskit.ai/docs/telemetry)");

for (const [name, description] of [
  ["status", "Show whether telemetry is on, why, the install ID and the fields sent"],
  ["on", "Turn telemetry on"],
  ["off", "Turn telemetry off"],
  ["reset", "Generate a new install ID and keep the on/off choice"],
] as const) {
  telemetryGroup
    .command(name)
    .description(description)
    .action(() => {
      telemetryCommand(name, { releaseBuild });
    });
}

// No command: the first-run scan. Set after every subcommand exists, because
// subcommands copy the parent's settings when created and must keep rejecting
// stray arguments.
program.allowExcessArguments(true).action(async (_flags, command: Command) => {
  if (command.args.length > 0) {
    command.error(`error: unknown command '${command.args[0]}'. See harness-kit --help.`);
  }
  await startCommand();
});

program.addHelpText(
  "after",
  `
Start here:
  harness-kit            See what each AI coding tool on this machine holds
  harness-kit sync       Preview copying what each tool is missing (--yes writes)
  harness-kit import     Build a project's harness.yaml from the config it has
  harness-kit compile    Write each tool's files from harness.yaml
  harness-kit check      Exit 1 when those files no longer match, for CI

Docs: https://harnesskit.ai/docs
`,
);

/** Wait for the telemetry send, never longer than the cap. maybeSendTelemetry cannot reject. */
async function waitForTelemetry(): Promise<void> {
  if (!pendingTelemetry) return;
  let timer: NodeJS.Timeout | undefined;
  const cap = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, TELEMETRY_TIMEOUT_MS);
  });
  try {
    await Promise.race([pendingTelemetry, cap]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Async command actions reject into an unhandled rejection, which Node prints
 * as a stack trace — a CLI's failure mode should be one line on stderr and a
 * non-zero exit. Commander's own errors (bad flags, --help) already handle
 * themselves and exit, so they are re-thrown untouched.
 */
async function main(): Promise<void> {
  try {
    await program.parseAsync();
    await waitForTelemetry();
  } catch (error) {
    if (error instanceof CommanderError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`error: ${message}`);
    process.exitCode = 1;
  }
}

// Not top-level await: the standalone bundle is CJS (Node SEA requires it),
// and esbuild rejects TLA in CJS output. A rethrown CommanderError still
// surfaces as an unhandled rejection with a non-zero exit.
void main();
