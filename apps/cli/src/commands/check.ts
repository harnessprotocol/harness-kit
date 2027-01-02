import { missingProfileMessage } from "./missing-profile.js";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import chalk from "chalk";
import {
  parseHarness,
  validateHarness,
  checkCompiled,
  getCheckableTargets,
  resolveTargetAlias,
} from "@harness-kit/core";
import { NodeFsProvider } from "@harness-kit/core/node";
import type { CheckEntry, CheckResult, SurfaceId } from "@harness-kit/core";
import { currentPlatform, ALIAS_NAMES, legacyTargetHint } from "./portability-common.js";

interface CheckFlags {
  target?: string;
  json?: boolean;
}

const ALL_TARGETS = getCheckableTargets();

function parseTargets(targetStr: string): SurfaceId[] {
  if (targetStr === "all") return ALL_TARGETS;
  const parsed = targetStr.split(",").map((t) => {
    const trimmed = resolveTargetAlias(t.trim()) as SurfaceId;
    if (!ALL_TARGETS.includes(trimmed)) {
      console.error(`Unknown target: ${trimmed}${legacyTargetHint(trimmed)}. Valid targets: ${ALL_TARGETS.join(", ")}, ${ALIAS_NAMES}, all`);
      process.exit(1);
    }
    return trimmed;
  });
  return [...new Set(parsed)];
}

function statusColor(status: CheckEntry["status"]): string {
  switch (status) {
    case "ok":
      return chalk.green("ok");
    case "drift":
      return chalk.yellow("drift") + chalk.dim("  (recompile needed)");
    case "skipped":
      return chalk.dim("skipped");
    case "unsupported":
      return chalk.dim("unsupported");
    case "missing":
      return chalk.red("missing");
  }
}

function formatCheckResult(result: CheckResult): string {
  const lines: string[] = [];

  for (const [kind, label] of Object.entries({
    instruction: "instructions", skill: "skills", "mcp-server": "MCP servers", permissions: "permissions",
  })) {
    const group = result.entries.filter(e => e.kind === kind);
    if (!group.length) continue;
    lines.push(chalk.bold(label + ":"));
    for (const entry of group) lines.push("  " + entry.name.padEnd(18) + " " + entry.target.padEnd(18) + statusColor(entry.status));
  }
  if (!lines.length) lines.push(chalk.dim("Nothing to check for these targets."));

  return lines.join("\n");
}

export async function checkCommand(
  filePath: string | undefined,
  flags: CheckFlags,
): Promise<void> {
  const resolved = resolve(filePath ?? "harness.yaml");
  const fs = new NodeFsProvider(dirname(resolved));

  let yamlString: string;
  try {
    yamlString = await readFile(resolved, "utf-8");
  } catch {
    if (flags.json) {
      console.log(JSON.stringify({ drifted: false, changes: [], error: `No harness.yaml found at ${resolved}.` }));
    } else {
      console.error(missingProfileMessage(resolved));
    }
    process.exit(1);
  }

  let config;
  try {
    ({ config } = parseHarness(yamlString));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (flags.json) {
      console.log(JSON.stringify({ drifted: false, changes: [], error: msg }));
    } else {
      console.error(msg);
    }
    process.exit(1);
  }

  const validation = validateHarness(config);
  if (!validation.valid) {
    const msg = `harness.yaml is invalid — run harness validate for details.`;
    if (flags.json) {
      console.log(JSON.stringify({ drifted: false, changes: [], error: msg }));
    } else {
      console.error(msg);
    }
    process.exit(1);
  }

  const targets = flags.target ? parseTargets(flags.target) : ALL_TARGETS;
  const result = await checkCompiled(config, targets, fs, currentPlatform());

  if (flags.json) {
    console.log(JSON.stringify({
      drifted: result.hasDrift,
      changes: result.entries.map((e) => ({
        kind: e.kind,
        name: e.name,
        target: e.target,
        status: e.status,
      })),
    }));
  } else {
    console.log(formatCheckResult(result));
  }

  if (result.hasDrift) {
    process.exit(1);
  }
}
