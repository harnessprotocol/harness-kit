import { homedir } from "node:os";
import chalk from "chalk";
import { confirm, select } from "@inquirer/prompts";
import {
  applyKitInstall,
  findKitConflicts,
  kitPolicyRefusals,
  MAX_KIT_ITEMS,
  NodeFsProvider,
  parseKitRef,
  planKitInstall,
  prepareKit,
  type KitContext,
  type KitRef,
  type KitScope,
  type KitSkill,
  type PrepareOptions,
} from "@harness-kit/core/node";
import { interactiveTargetSelection, parseTargets } from "./compile.js";

export interface AddFlags {
  project?: boolean;
  personal?: boolean;
  target?: string;
  yes?: boolean;
}

export interface AddDeps {
  interactive?: boolean;
  cwd?: string;
  home?: string;
  prepare?: PrepareOptions;
}

/** Third-party text for a terminal: no escape sequences or hidden characters. */
function printable(text: string): string {
  return text.replace(/[\u0000-\u001F\u007F-\u009F؜​‎‏‪-‮⁠-⁤⁦-⁩﻿]/g, " ");
}

/** An error message with its line breaks kept and everything else made safe to print. */
function fail(message: string): void {
  console.error(`${chalk.red("Error:")} ${message.split("\n").map(printable).join("\n")}`);
  process.exitCode = 1;
}

const MAX_CRITICAL_SHOWN = 50;

function criticalLines(messages: string[]): string[] {
  const distinct = [...new Set(messages)];
  const lines = distinct.slice(0, MAX_CRITICAL_SHOWN).map((message) => `  ${chalk.red("critical")} ${printable(message).slice(0, 200)}`);
  const more = distinct.length - MAX_CRITICAL_SHOWN;
  return more > 0 ? [...lines, `  and ${more} more critical findings`] : lines;
}

function describe(skill: KitSkill): string {
  const { access, context } = skill.facts;
  const reach = (["shell", "network", "files", "env"] as const)
    .map((key) => `${key} ${access[key] === "none-found" ? "none found" : access[key]}`)
    .join(", ");
  const tokens = (value: number | null) => (value === null ? "unknown" : `~${value}`);
  const scan =
    skill.record.scanStatus === "not-scanned"
      ? "not scanned"
      : `${skill.record.criticalCount} critical, ${skill.record.warningCount} warnings`;
  const lines = [
    `${chalk.bold(skill.name)}  ${printable(skill.ref.itemId)}`,
    `  version  ${skill.digest.slice(0, 12)} (commit ${skill.source.split("@").at(-1)!.slice(0, 7)}, ${skill.files.length} files)`,
    `  access   ${reach}`,
    ...(access.envNames.length ? [`  reads    ${access.envNames.join(", ")}`] : []),
    `  context  ${tokens(context.startTokens)} tokens at start, ${tokens(context.useTokens)} on use (estimates)`,
    `  scan     ${scan}`,
    ...criticalLines(skill.critical),
  ];
  return lines.join("\n");
}

/** `harness-kit add <id>@<digest> …`: verify, show, ask, then write. */
export async function addCommand(references: string[], flags: AddFlags, deps: AddDeps = {}): Promise<void> {
  try {
    await run(references, flags, deps);
  } catch (error) {
    // Messages here can carry file and folder names a publisher chose.
    fail(error instanceof Error ? error.message : String(error));
  }
}

async function run(references: string[], flags: AddFlags, deps: AddDeps): Promise<void> {
  const interactive = deps.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const refs = new Map<string, KitRef>();
  for (const text of references) {
    const ref = parseKitRef(text);
    if (!ref) return fail(`'${text}' is not an item reference like gh:owner/repo/path@<32 characters of its version>`);
    if ((refs.get(ref.itemId)?.digest ?? ref.digest) !== ref.digest) return fail(`${ref.itemId} is named at two versions`);
    refs.set(ref.itemId, ref);
  }
  if (refs.size > MAX_KIT_ITEMS) return fail(`one command adds at most ${MAX_KIT_ITEMS} items`);
  if (flags.project && flags.personal) return fail("choose one of --project and --personal");
  let scope: KitScope | undefined = flags.project ? "project" : flags.personal ? "personal" : undefined;
  // Without a terminal nothing can be asked, so every answer has to be a flag.
  if (!interactive) {
    if (!scope) return fail("no terminal: pass --project or --personal. Nothing was written.");
    if (!flags.yes || !flags.target) return fail("no terminal: pass --target and --yes. Nothing was written.");
  }
  const flagTargets = flags.target ? parseTargets(flags.target) : undefined;

  console.log(`Checking ${refs.size} item${refs.size === 1 ? "" : "s"}...`);
  const indexUrl = process.env.HARNESS_KIT_INDEX_URL;
  const results = await prepareKit([...refs.values()], deps.prepare ?? (indexUrl ? { indexUrl } : {}));
  let skills = results.flatMap((result) => (result.ok ? [result.skill] : []));
  const failures = results.flatMap((result) => (result.ok ? [] : [`${result.ref.itemId}: ${result.reason}`]));
  for (const skill of skills) console.log(`\n${describe(skill)}`);

  /** K-10: after a refusal, the rest go in only if the user says so. */
  const continueWithout = async (refused: string[]): Promise<boolean> => {
    console.log(`\n${chalk.yellow("Not added:")}`);
    for (const line of refused) console.log(`  ${printable(line)}`);
    if (skills.length === 0 || !interactive) {
      fail("nothing was written.");
      return false;
    }
    return confirm({ message: `Continue with the other ${skills.length}?`, default: false });
  };
  if (failures.length && !(await continueWithout(failures))) return;

  scope ??= await select<KitScope>({
    message: "Add to which profile?",
    choices: [
      { name: "This project (./harness.yaml)", value: "project" },
      { name: "Personal (~/.harness/harness.yaml)", value: "personal" },
    ],
  });
  const cwd = deps.cwd ?? process.cwd();
  const targets = flagTargets ?? (await interactiveTargetSelection(new NodeFsProvider(cwd)));
  if (targets.length === 0) return console.log("No tools selected. Nothing was written.");
  const context: KitContext = { scope, cwd, home: deps.home ?? homedir(), targets };

  const refused = await kitPolicyRefusals(skills, context);
  if (refused.size) {
    skills = skills.filter((skill) => !refused.has(skill.name));
    if (!(await continueWithout([...refused].map(([name, reason]) => `${name}: ${reason}`)))) return;
  }

  for (const conflict of await findKitConflicts(skills, context)) {
    console.log(`\n${chalk.yellow(conflict.name)} would replace ${conflict.replaces.map(printable).join(" and ")}.`);
    // Replacing something is never implied by --yes.
    if (!interactive) return fail("nothing was written.");
    if (!(await confirm({ message: `Replace it?`, default: false }))) {
      skills = skills.filter((skill) => skill.name !== conflict.name);
    }
  }
  if (skills.length === 0) return console.log("Nothing left to add.");

  const plan = await planKitInstall(skills, context);
  if (plan.changes.length === 0) return console.log("Already added. Nothing to change.");
  const shown = scope === "personal" ? "~/" : "";
  console.log(`\nWill write ${skills.length} ${skills.length === 1 ? "entry" : "entries"} to ${plan.profilePath}`);
  for (const folder of plan.folders) console.log(`  ${shown}${printable(folder)}`);
  if (plan.skipped.length) console.log(`No skill files for: ${plan.skipped.join(", ")}`);
  if (!flags.yes && !(await confirm({ message: "Write these?", default: false }))) {
    return console.log("Nothing was written.");
  }

  const result = await applyKitInstall(plan, context);
  if (!result.committed) return fail(`writing failed and every file was restored: ${result.error}`);
  console.log(`${chalk.green("Added")} ${skills.map((skill) => skill.name).join(", ")}.`);
}
