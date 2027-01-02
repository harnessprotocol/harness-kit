import { homeDir } from "@tauri-apps/api/path";
import { planBulkCopy, redactFileContent } from "@harness-kit/core";
import type { BulkCopyItem, BulkCopyPlan, GridRow, SurfaceId } from "@harness-kit/core";
import type { DiffLine } from "@harness-kit/ui";
import { resolveDesktopDefinitions } from "../../lib/definitions";
import { TauriFsProvider } from "../../lib/harness-fs";
import { surfaceLabel } from "../../lib/surface-labels";
import { applyHomePlan, leavesOutText, presentSources, type CellApplyResult } from "./cell-actions";
import { detectDesktopPlatform } from "./machine-data";
import { diffText } from "./skill-updates";

/** Copying several rows to several tools at once: what the panel plans, previews and applies. */

const COPYABLE: ReadonlySet<GridRow["kind"]> = new Set(["mcp-server", "skill", "instructions"]);

/** Undo refuses more files than this, and the ledger more resources (MAX_FILES_PER_CHANGE, MAX_LIST_ENTRIES in Rust). */
export const MAX_FILES = 256;

/** The tools that hold this row in the home folder, switched on. A project's own copy is not copied from here. */
export function bulkSources(row: GridRow): SurfaceId[] {
  if (!COPYABLE.has(row.kind)) return [];
  return presentSources(row).filter((id) => row.cells[id].entries.some((entry) => entry.scope === "user" && !entry.off));
}

/** Tools that hold at least one of these rows, the ones holding most first. */
export function sourceChoices(rows: readonly GridRow[], order: readonly SurfaceId[]): Array<{ id: SurfaceId; count: number }> {
  return order
    .map((id) => ({ id, count: rows.filter((row) => bulkSources(row).includes(id)).length }))
    .filter((choice) => choice.count > 0)
    .sort((a, b) => b.count - a.count);
}

export async function buildBulkCopy(
  rows: readonly GridRow[],
  from: SurfaceId,
  to: readonly SurfaceId[],
  includeUnconfirmed: boolean,
): Promise<BulkCopyPlan> {
  const home = await homeDir();
  const { surfaces } = await resolveDesktopDefinitions();
  return planBulkCopy(
    new TauriFsProvider(home),
    { resources: rows.map(({ kind, name }) => ({ kind, name })), from, to, includeUnconfirmed },
    { projectRoot: null, homeRoot: home, platform: detectDesktopPlatform() },
    surfaces,
  );
}

/** Items whose target ends up with the resource because of this change. */
export const copied = (plan: BulkCopyPlan): BulkCopyItem[] =>
  plan.items.filter((item) => item.outcome === "copy" || item.outcome === "shared");

export async function applyBulkCopy(plan: BulkCopyPlan, from: SurfaceId): Promise<CellApplyResult> {
  const done = copied(plan);
  const resources = new Map(done.map(({ request }) => [`${request.kind}:${request.name.toLowerCase()}`, request]));
  return applyHomePlan(
    {
      supported: true,
      changes: plan.changes,
      noop: plan.changes.length === 0,
      carriesSecret: done.some((item) => item.plan.carriesSecret),
      loss: null,
      // Each copy that needs a yes is in the plan only after the panel's own
      // checkbox put it there.
      requiresConfirmation: false,
    },
    {
      surfaces: [...new Set(done.map((item) => item.request.to))],
      resources: [...resources.values()],
      copiedFrom: from,
    },
  );
}

/** What happens to one resource in one tool, in a few words. */
export function describeItem({ outcome, plan, request }: BulkCopyItem): string {
  const fields = plan.overwrites?.map((delta) => delta.path).join(", ");
  const different = request.kind === "instructions"
    ? "adds or updates the Harness Kit block; text outside it stays"
    : fields
      ? `replaces its version (${fields})`
      : (plan.loss?.losses.map((loss) => loss.detail).join("; ") ?? "");
  const notes = [
    ...(plan.carriesSecret ? ["Contains a secret value, copied literally to this machine only."] : []),
    ...(plan.leavesOut ? [leavesOutText(plan.leavesOut)] : []),
  ];
  const withNotes = (text: string) => (notes.length > 0 ? `${text}. ${notes.join(" ")}` : text);
  switch (outcome) {
    case "copy":
      return withNotes(plan.requiresConfirmation ? different : "added");
    case "shared":
      return "added, through a file it shares with another tool here";
    case "same":
      return "already there";
    case "needs-confirmation":
      return plan.overwrites ? `has a different version (${fields}), left alone` : `left out: ${different}`;
    default:
      return plan.reason ?? "cannot be copied";
  }
}

export interface FilePreview {
  /** Under the home folder. */
  path: string;
  isNew: boolean;
  /** Null when the file is too large to show. Empty when only hidden values change. */
  lines: DiffLine[] | null;
}

/** Each file the change writes, with its changed lines and secrets hidden. */
export async function previewFiles(plan: Pick<BulkCopyPlan, "changes">): Promise<FilePreview[]> {
  const home = (await homeDir()).replace(/\/$/, "");
  return plan.changes.map(({ path, before, after }) => {
    const text = (content: string | null) => (content ? redactFileContent(path, content) : "");
    const [old, next] = [text(before), text(after)];
    return {
      path: path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path,
      isNew: before === null,
      lines: old === next ? [] : diffText(old, next),
    };
  });
}

/** "github" or "3 resources", "Codex" or "Codex and Gemini". */
export function bulkTitle(plan: BulkCopyPlan): string {
  const done = copied(plan);
  const names = new Map(done.map(({ request }) => [`${request.kind}:${request.name}`, request.name]));
  const tools = [...new Set(done.map((item) => surfaceLabel(item.request.to)))];
  const what = names.size === 1 ? [...names.values()][0] : `${names.size} resources`;
  const where = tools.length < 3 ? tools.join(" and ") : `${tools.length} tools`;
  return `${what} to ${where}`;
}
