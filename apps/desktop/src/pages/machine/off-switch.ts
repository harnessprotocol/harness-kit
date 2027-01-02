import { homeDir } from "@tauri-apps/api/path";
import { planOffSwitch, redactFileContent } from "@harness-kit/core";
import type { GridCell, GridRow, OffSwitchPlan, SurfaceId } from "@harness-kit/core";
import { resolveDesktopDefinitions } from "../../lib/definitions";
import { TauriFsProvider } from "../../lib/harness-fs";
import { surfaceLabel } from "../../lib/surface-labels";
import { detectDesktopPlatform } from "./machine-data";

/** Turning one resource off and on for one tool: what the drawer plans and previews. */

/** Whether the drawer can switch this cell, and which way. Null hides the switch. */
export function switchFor(row: GridRow, cell: GridCell): { on: boolean } | { projectOnly: true } | null {
  if (row.kind !== "skill" && row.kind !== "mcp-server") return null;
  if (cell.status !== "present") return null;
  const user = cell.entries.filter((entry) => entry.scope === "user");
  if (user.length === 0) return { projectOnly: true };
  return { on: user.every((entry) => entry.off) };
}

export async function buildOffSwitch(
  row: GridRow,
  surface: SurfaceId,
  on: boolean,
  detected: readonly SurfaceId[],
): Promise<OffSwitchPlan> {
  const home = await homeDir();
  const { surfaces } = await resolveDesktopDefinitions();
  return planOffSwitch(
    new TauriFsProvider(home),
    { kind: row.kind as "skill" | "mcp-server", name: row.name, surface, on, detected },
    { projectRoot: null, homeRoot: home, platform: detectDesktopPlatform() },
    surfaces,
  );
}

/** One sentence on what Apply does. */
export function describeOffSwitch(plan: OffSwitchPlan, on: boolean, surface: SurfaceId): string {
  const file = `~/${plan.file}`;
  switch (plan.how) {
    case "setting":
      return `Changes ${surfaceLabel(surface)}'s own setting in ${file}. Nothing is deleted.`;
    case "entry":
      return `Changes the on/off line of this server in ${file}. Nothing is deleted.`;
    case "set-aside":
      return on
        ? `Moves the server's entry back to ${file}, as it was.`
        : `${surfaceLabel(surface)} has no off setting, so its entry moves from ${file} to ~/.harness/off/servers.json until you turn it on.`;
    case "rename":
      return on
        ? `Renames SKILL.md.off back to SKILL.md in ${file}.`
        : `${surfaceLabel(surface)} has no off setting, so SKILL.md becomes SKILL.md.off in ${file} until you turn it on.`;
    default:
      return "";
  }
}

export interface ChangedLines {
  removed: string[];
  added: string[];
}

/** The changed lines of the tool's own file, secrets hidden. Null when a rename says it all. */
export function changedLines(plan: OffSwitchPlan): ChangedLines | null {
  if (plan.how === "rename" || plan.file === undefined) return null;
  const change = plan.changes.find((c) => c.path.endsWith(`/${plan.file}`));
  if (!change) return null;
  const lines = (text: string | null) => (text ? redactFileContent(change.path, text).replace(/\n$/, "").split("\n") : []);
  const before = lines(change.before);
  const after = lines(change.after);
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end++;
  }
  return { removed: before.slice(start, before.length - end), added: after.slice(start, after.length - end) };
}
