import { homedir } from "node:os";
import { resolve } from "node:path";
import chalk from "chalk";
import { stringify } from "yaml";
import {
  LEGACY_PERSONAL_PROFILE_PATH,
  PERSONAL_PROFILE_PATH,
  applyFileTransaction,
  importFromInventory,
  importMachine,
  redactFieldForDisplay,
  redactForDisplay,
  describeRemovedSecrets,
  validateHarness,
  withInventorySections,
} from "@harness-kit/core";
import type {
  HarnessConfig,
  HarnessResourceKind,
  MachineInventory,
  SurfaceDescriptor,
  SurfaceId,
} from "@harness-kit/core";
import { NodeFsProvider } from "@harness-kit/core/node";
import { defaultStatePath, SqliteStateStore } from "../state/sqlite-store.js";
import { resolveDefinitions } from "../definitions/resolve-definitions.js";
import { cliObserveOptions, readOptional, relativeInside, timestamp } from "./portability-common.js";

export interface StartFlags {
  /** Write without asking. */
  yes?: boolean;
  /** Machine-readable report; never prompts, writes only with --yes. */
  json?: boolean;
}

export interface StartDeps {
  log?: (line: string) => void;
  /**
   * Asks before writing: write, show the whole file first (offered while
   * `canShow`), or stop. Defaults to an @inquirer/prompts select.
   */
  choose?: (message: string, canShow: boolean) => Promise<StartChoice>;
  /** Whether a person can answer the prompt. Defaults to stdin and stdout being a TTY. */
  interactive?: boolean;
  /** Home directory to scan and write under. Defaults to os.homedir(). */
  home?: string;
  /** Surface registry. Defaults to the verified definitions bundle, else the compiled-in one. */
  surfaces?: readonly SurfaceDescriptor[];
  /** PATH lookup for tool detection. Defaults to the real PATH. */
  which?: (command: string) => Promise<string | null>;
}

export type StartChoice = "write" | "show" | "cancel";

export interface StartResult {
  output: string;
  /** "written", "exists" (left alone), "declined", or "preview" (no one to ask). */
  outcome: "written" | "exists" | "declined" | "preview";
  inventory: MachineInventory;
  harnessYaml: string;
}

/** Columns shown per tool, in order. */
const KIND_COLUMNS: Array<{ kind: HarnessResourceKind; label: string }> = [
  { kind: "mcp-server", label: "MCP servers" },
  { kind: "skill", label: "Skills" },
  { kind: "instructions", label: "Instructions" },
  { kind: "permissions", label: "Permissions" },
  { kind: "plugin", label: "Plugins" },
];

/** Most gaps and differences listed before "and N more". */
const LIST_LIMIT = 8;

async function loadSurfaces(): Promise<readonly SurfaceDescriptor[]> {
  let store: SqliteStateStore | undefined;
  try {
    store = await SqliteStateStore.open(defaultStatePath());
  } catch {
    store = undefined;
  }
  try {
    return (await resolveDefinitions(store)).surfaces;
  } finally {
    await store?.close();
  }
}

export function presentCount(inventory: MachineInventory, surface: SurfaceId, kind: HarnessResourceKind): number {
  return inventory.rows.filter((row) => row.kind === kind && row.cells[surface]?.status === "present").length;
}

/** A tool counts as found when it is installed or holds any config. */
function found(inventory: MachineInventory): MachineInventory["surfaces"] {
  return inventory.surfaces.filter((s) => s.detected || s.resourceCount > 0);
}

function formatTools(inventory: MachineInventory, labelOf: (id: SurfaceId) => string): string[] {
  const detected = found(inventory);
  const lines: string[] = [];
  if (detected.length === 0) {
    lines.push("No AI coding tools found in your home directory.");
    return lines;
  }
  const columns = KIND_COLUMNS.filter(
    (col) => col.kind !== "plugin" || inventory.rows.some((row) => row.kind === "plugin"),
  );
  const nameWidth = Math.max(...detected.map((s) => labelOf(s.id).length)) + 2;
  lines.push(
    chalk.bold(
      `Found ${detected.length} tool${detected.length === 1 ? "" : "s"}`,
    ),
  );
  lines.push("");
  lines.push(
    chalk.dim(" ".repeat(nameWidth + 2) + columns.map((c) => c.label.padStart(c.label.length + 2)).join("")),
  );
  for (const surface of detected) {
    const cells = columns.map((c) => {
      const n = presentCount(inventory, surface.id, c.kind);
      const text = String(n).padStart(c.label.length + 2);
      return n === 0 ? chalk.dim(text) : text;
    });
    lines.push(`  ${labelOf(surface.id).padEnd(nameWidth)}${cells.join("")}`);
  }
  const shown = new Set(detected.map((s) => s.id));
  const missing = inventory.surfaces.filter((s) => !shown.has(s.id)).map((s) => labelOf(s.id));
  if (missing.length > 0) {
    lines.push("");
    lines.push(chalk.dim(`Not found: ${missing.join(", ")}`));
  }
  return lines;
}

function rowLabel(inventory: MachineInventory, key: string): string {
  const row = inventory.rows.find((r) => r.key === key);
  return row ? `${row.kind} ${row.name}` : key;
}

/** "Cursor, Codex" for a short list, "4 other tools" past three. */
function toolList(ids: SurfaceId[], labelOf: (id: SurfaceId) => string, other = false): string {
  if (ids.length <= 3) return ids.map(labelOf).join(", ");
  return `${ids.length} ${other ? "other " : ""}tools`;
}

/** One entry per resource set differently somewhere: the pairwise diffs grouped by row. */
export function differingRows(inventory: MachineInventory): Array<{ row: string; surfaces: SurfaceId[]; fields: string[] }> {
  const byRow = new Map<string, { surfaces: Set<SurfaceId>; fields: Set<string> }>();
  for (const diff of inventory.diffs) {
    const entry = byRow.get(diff.row) ?? { surfaces: new Set(), fields: new Set() };
    for (const id of diff.surfaces) entry.surfaces.add(id);
    for (const delta of diff.delta) entry.fields.add(delta.path);
    byRow.set(diff.row, entry);
  }
  const order = inventory.surfaces.map((s) => s.id);
  return [...byRow].map(([row, entry]) => ({
    row,
    surfaces: [...entry.surfaces].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
    fields: [...entry.fields],
  }));
}

function formatDifferences(inventory: MachineInventory, labelOf: (id: SurfaceId) => string): string[] {
  const lines: string[] = [];
  // Most widely shared first: those are the gaps worth closing.
  const gaps = [...inventory.gaps].sort((a, b) => b.presentOn.length - a.presentOn.length);
  const differing = differingRows(inventory);
  if (gaps.length === 0 && differing.length === 0) {
    if (found(inventory).length > 1) {
      lines.push(chalk.green("Your tools agree: no gaps or differences."));
    }
    return lines;
  }
  lines.push(chalk.bold("Where they differ"));
  if (gaps.length > 0) {
    lines.push("");
    lines.push(`  ${chalk.yellow(`${gaps.length} gap${gaps.length === 1 ? "" : "s"}`)}: set up in one tool, missing in another`);
    for (const gap of gaps.slice(0, LIST_LIMIT)) {
      lines.push(
        `    ${rowLabel(inventory, gap.row)}` +
          chalk.dim(`  in ${toolList(gap.presentOn, labelOf)}; missing in ${toolList(gap.missingOn, labelOf, true)}`),
      );
    }
    if (gaps.length > LIST_LIMIT) lines.push(chalk.dim(`    and ${gaps.length - LIST_LIMIT} more`));
  }
  if (differing.length > 0) {
    lines.push("");
    lines.push(
      `  ${chalk.yellow(`${differing.length} difference${differing.length === 1 ? "" : "s"}`)}: same name, different settings`,
    );
    for (const entry of differing.slice(0, LIST_LIMIT)) {
      const fields = entry.fields.slice(0, 3).join(", ") + (entry.fields.length > 3 ? ", ..." : "");
      lines.push(
        `    ${rowLabel(inventory, entry.row)}` +
          chalk.dim(`  across ${toolList(entry.surfaces, labelOf)}${fields ? `: ${fields}` : ""}`),
      );
    }
    if (differing.length > LIST_LIMIT) lines.push(chalk.dim(`    and ${differing.length - LIST_LIMIT} more`));
  }
  lines.push("");
  lines.push(chalk.dim("  Full detail: harness-kit status"));
  return lines;
}

/** Structural diffs carry config values, so the JSON report prints them redacted. */
function redactInventory(inventory: MachineInventory): MachineInventory {
  return {
    ...inventory,
    diffs: inventory.diffs.map((diff) => ({
      ...diff,
      delta: diff.delta.map((delta) => ({
        ...delta,
        ...("left" in delta ? { left: redactFieldForDisplay(delta.path, delta.left) } : {}),
        ...("right" in delta ? { right: redactFieldForDisplay(delta.path, delta.right) } : {}),
      })),
    })),
  };
}

async function defaultChoose(message: string, canShow: boolean): Promise<StartChoice> {
  const { select } = await import("@inquirer/prompts");
  return select<StartChoice>({
    message,
    choices: [
      { name: "Write it", value: "write" },
      ...(canShow ? [{ name: "Show the whole file first", value: "show" as const }] : []),
      { name: "Not now", value: "cancel" },
    ],
  });
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** What the file will hold, one line per section: the preview before the prompt. */
export function summarizeConfig(config: HarnessConfig): string[] {
  const lines: string[] = [];
  const names = (list: string[]) => {
    const shown = list.slice(0, 6).join(", ");
    return chalk.dim(list.length > 6 ? `${shown}, and ${list.length - 6} more` : shown);
  };
  const servers = Object.keys(config["mcp-servers"] ?? {});
  if (servers.length > 0) lines.push(`${plural(servers.length, "MCP server").padEnd(16)}${names(servers)}`);
  const skills = (config.skills ?? []).map((skill) => skill.name);
  if (skills.length > 0) lines.push(`${plural(skills.length, "skill").padEnd(16)}${names(skills)}`);
  const plugins = (config.plugins ?? []).map((plugin) => plugin.name);
  if (plugins.length > 0) lines.push(`${plural(plugins.length, "plugin").padEnd(16)}${names(plugins)}`);
  const slots = Object.keys(config.instructions ?? {});
  if (slots.length > 0) lines.push(`${"instructions".padEnd(16)}${names(slots)}`);
  const tools = config.permissions?.tools;
  const rules = [
    tools?.allow?.length ? `${tools.allow.length} allow` : "",
    tools?.deny?.length ? `${tools.deny.length} deny` : "",
    tools?.ask?.length ? `${tools.ask.length} ask` : "",
  ].filter(Boolean);
  if (rules.length > 0) lines.push(`${"permissions".padEnd(16)}${chalk.dim(rules.join(", "))}`);
  const env = (config.env ?? []).map((entry) => entry.name);
  if (env.length > 0) lines.push(`${plural(env.length, "secret ref").padEnd(16)}${names(env)}`);
  if (lines.length === 0) lines.push(chalk.dim("metadata only: no MCP servers, skills or permissions were found"));
  return lines;
}

/**
 * `harness-kit start` (also the bare `harness-kit` with no command): the first
 * run. Scans the user-level config of every AI coding tool on this machine,
 * shows what each holds and where they disagree, then offers to write the
 * personal harness.yaml from what was found. Nothing is written without a yes.
 *
 * The scan is the Machine grid's inventory (`importFromInventory`), and the
 * file is built the way desktop onboarding builds it (AC-56): MCP servers and
 * permissions from the inventory, the other sections from the per-tool import.
 * Only user-level stores are read, so a project's committed servers never
 * land in the personal profile.
 */
export async function startCommand(flags: StartFlags = {}, deps: StartDeps = {}): Promise<StartResult> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const home = deps.home ?? homedir();
  const interactive = deps.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const surfaces = deps.surfaces ?? (await loadSurfaces());
  const labelOf = (id: SurfaceId): string => surfaces.find((s) => s.id === id)?.label ?? id;

  const fs = new NodeFsProvider(home);
  const fromInventory = await importFromInventory(
    fs,
    { ...cliObserveOptions(null, home, home), ...(deps.which ? { which: deps.which } : {}) },
    surfaces,
    { name: "personal", description: "Built from this machine's AI tool config by harness-kit." },
  );
  const scan = await importMachine({
    fs,
    name: "personal",
    description: "Built from this machine's AI tool config by harness-kit.",
  });
  const combined = withInventorySections(scan, fromInventory.harnessConfig);
  const config: HarnessConfig = { ...combined.harnessConfig, scope: "personal" };
  const removed = [...fromInventory.removedSecrets, ...combined.removedSecrets];
  const validation = validateHarness(config);
  if (!validation.valid) {
    const detail = validation.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
    throw new Error(`the harness.yaml built from this machine is not valid: ${detail}`);
  }
  const harnessYaml = stringify(config, { lineWidth: 0 });
  const inventory = fromInventory.inventory;

  const output = resolve(home, PERSONAL_PROFILE_PATH);
  // A legacy ~/.claude/harness.yaml is an existing profile too: never shadow it.
  const legacy = resolve(home, LEGACY_PERSONAL_PROFILE_PATH);
  const existingPath = (await readOptional(output)) !== null ? output : (await readOptional(legacy)) !== null ? legacy : null;
  const existing = existingPath;

  if (flags.json) {
    let outcome: StartResult["outcome"] = existing !== null ? "exists" : "preview";
    if (outcome === "preview" && flags.yes) {
      await write(home, output, harnessYaml);
      outcome = "written";
    }
    log(
      JSON.stringify(
        {
          tools: inventory.surfaces.map((s) => ({
            id: s.id,
            label: labelOf(s.id),
            detected: s.detected,
            counts: Object.fromEntries(KIND_COLUMNS.map((c) => [c.kind, presentCount(inventory, s.id, c.kind)])),
          })),
          inventory: redactInventory(inventory),
          output,
          outcome,
          harnessYaml: stringify(redactForDisplay(config), { lineWidth: 0 }),
        },
        null,
        2,
      ),
    );
    return { output, outcome, inventory, harnessYaml };
  }

  log(chalk.bold("harness-kit") + chalk.dim("  what your AI coding tools hold"));
  log("");
  for (const line of formatTools(inventory, labelOf)) log(line);
  const differences = formatDifferences(inventory, labelOf);
  if (differences.length > 0) {
    log("");
    for (const line of differences) log(line);
  }
  log("");

  if (existing !== null) {
    log(`You already have a harness.yaml at ${existingPath}. Nothing was written.`);
    log(chalk.dim("Check your tools against it: harness-kit status --global"));
    return { output, outcome: "exists", inventory, harnessYaml };
  }

  if (found(inventory).length === 0) {
    log(chalk.dim("Install an AI coding tool, then run this again. Docs: https://harnesskit.ai/docs"));
    return { output, outcome: "preview", inventory, harnessYaml };
  }

  log(chalk.bold("One harness.yaml for all of them") + chalk.dim(`  ${output}`));
  for (const line of summarizeConfig(config)) log(`  ${line}`);
  for (const line of describeRemovedSecrets(removed)) log(chalk.yellow(`  ${line}`));
  log("");

  const fullFile = () => {
    log(chalk.dim("─".repeat(40)));
    log(stringify(redactForDisplay(config), { lineWidth: 0 }).trimEnd());
    log(chalk.dim("─".repeat(40)));
  };

  let approved = Boolean(flags.yes);
  if (!approved) {
    if (!interactive) {
      log(`Nothing written. Run ${chalk.bold("harness-kit start --yes")} to write it, or --json to see the whole file.`);
      return { output, outcome: "preview", inventory, harnessYaml };
    }
    const choose = deps.choose ?? defaultChoose;
    let choice = await choose(`Write ${output}?`, true);
    if (choice === "show") {
      fullFile();
      choice = await choose(`Write ${output}?`, false);
    }
    approved = choice === "write";
  }
  if (!approved) {
    log(chalk.dim("Nothing written."));
    return { output, outcome: "declined", inventory, harnessYaml };
  }

  await write(home, output, harnessYaml);
  log(chalk.green(`Wrote ${output}`));
  log("");
  log("Next:");
  if (inventory.gaps.length > 0) {
    log(`  harness-kit sync              ${chalk.dim("preview copying what each tool is missing (--yes writes)")}`);
  }
  log(`  harness-kit status --global   ${chalk.dim("check your tools against this file")}`);
  return { output, outcome: "written", inventory, harnessYaml };
}

async function write(home: string, output: string, harnessYaml: string): Promise<void> {
  const result = await applyFileTransaction(
    [{ path: relativeInside(home, output), before: null, after: harnessYaml }],
    { fs: new NodeFsProvider(home), timestamp: timestamp() },
  );
  if (!result.committed) throw new Error(result.error ?? "writing harness.yaml failed");
}
