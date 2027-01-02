import type { FsProvider } from "../fs-provider.js";
import type { ObserveOptions } from "../observe/observe-surface.js";
import type { SurfaceDescriptor, SurfaceId } from "../surfaces/types.js";
import type { HarnessResourceKind } from "../portability/types.js";
import { SURFACES } from "../surfaces/registry.js";
import { planCellAction } from "./plan-cell-action.js";
import type { CellActionPlan, CellActionRequest } from "./plan-cell-action.js";
import type { PlannedFileChange } from "./write-store.js";

/** Copy several resources from one tool to several others, as one transaction. */
export interface BulkCopyRequest {
  resources: ReadonlyArray<{ kind: HarnessResourceKind; name: string }>;
  from: SurfaceId;
  to: readonly SurfaceId[];
  /** Include copies that replace a different version, or that the target cannot fully express. */
  includeUnconfirmed: boolean;
}

/**
 * - `copy`: part of the transaction.
 * - `shared`: an earlier copy in this batch writes the file this tool reads too.
 * - `same`: the target already holds this content.
 * - `needs-confirmation`: left out until `includeUnconfirmed`; the plan says why.
 * - `refused`: cannot be written; `plan.reason` says why.
 */
export type BulkCopyOutcome = "copy" | "shared" | "same" | "needs-confirmation" | "refused";

export interface BulkCopyItem {
  request: CellActionRequest;
  plan: CellActionPlan;
  outcome: BulkCopyOutcome;
}

export interface BulkCopyPlan {
  items: BulkCopyItem[];
  /** One change per file, from what is on disk now to the result of every copy. */
  changes: PlannedFileChange[];
}

/** The planned content of files, over the real disk. Reads only. */
class PlannedFs implements FsProvider {
  readonly planned = new Map<string, PlannedFileChange>();

  constructor(private readonly disk: FsProvider) {}

  /** Folds a later change to the same file into the first, keeping the first preimage. */
  add(change: PlannedFileChange): void {
    const earlier = this.planned.get(change.path);
    this.planned.set(change.path, { ...change, before: earlier ? earlier.before : change.before });
  }

  private under(path: string): string[] {
    const prefix = path.endsWith("/") ? path : `${path}/`;
    return [...this.planned.values()]
      .filter((change) => change.after !== null && change.path.startsWith(prefix))
      .map((change) => change.path.slice(prefix.length).split("/")[0]!);
  }

  private async list(path: string, read: (path: string) => Promise<string[]>): Promise<string[]> {
    const added = this.under(path);
    const onDisk = added.length > 0 && !(await this.disk.exists(path)) ? [] : await read(path);
    return [...new Set([...onDisk, ...added])];
  }

  async readFile(path: string): Promise<string> {
    const change = this.planned.get(path);
    if (!change) return this.disk.readFile(path);
    if (change.after === null) throw new Error(`no such file: ${path}`);
    return change.after;
  }
  async exists(path: string): Promise<boolean> {
    const change = this.planned.get(path);
    if (change) return change.after !== null;
    return this.under(path).length > 0 || this.disk.exists(path);
  }
  async isDirectory(path: string): Promise<boolean> {
    return this.under(path).length > 0 || this.disk.isDirectory(path);
  }
  readDir(path: string): Promise<string[]> {
    return this.list(path, (p) => this.disk.readDir(p));
  }
  readDirAll(path: string): Promise<string[]> {
    return this.list(path, (p) => (this.disk.readDirAll ? this.disk.readDirAll(p) : this.disk.readDir(p)));
  }
  async isSymlink(path: string): Promise<boolean> {
    return (await this.disk.isSymlink?.(path)) ?? false;
  }
  joinPath(...segments: string[]): string {
    return this.disk.joinPath(...segments);
  }
  dirname(path: string): string {
    return this.disk.dirname(path);
  }
  homedir(): Promise<string> {
    return this.disk.homedir();
  }
  cwd(): string {
    return this.disk.cwd();
  }
  writeFile(): Promise<void> {
    return readOnly();
  }
  mkdir(): Promise<void> {
    return readOnly();
  }
  renameFile(): Promise<void> {
    return readOnly();
  }
}

function readOnly(): Promise<never> {
  return Promise.reject(new Error("planning does not write"));
}

/**
 * Plan every copy in turn, each against the files as the earlier ones leave
 * them: several servers go into one config file, and two tools can read the
 * same folder. The result is one change per file, which the transaction engine
 * applies, backs up and undoes as a whole.
 */
export async function planBulkCopy(
  fs: FsProvider,
  request: BulkCopyRequest,
  opts: ObserveOptions,
  registry: readonly SurfaceDescriptor[] = SURFACES,
): Promise<BulkCopyPlan> {
  const files = new PlannedFs(fs);
  const items: BulkCopyItem[] = [];
  for (const { kind, name } of request.resources) {
    for (const to of request.to) {
      if (to === request.from) continue;
      const cell: CellActionRequest = { kind, name, from: request.from, to, scope: "user" };
      const plan = await planCellAction(files, cell, opts, registry);
      let outcome = outcomeOf(plan, request.includeUnconfirmed);
      // Nothing left to write: is that so on disk too, or because of an earlier copy here?
      if (outcome === "same" && files.planned.size > 0 && outcomeOf(await planCellAction(fs, cell, opts, registry), true) !== "same") {
        outcome = "shared";
      }
      if (outcome === "copy") for (const change of plan.changes) files.add(change);
      items.push({ request: cell, plan, outcome });
    }
  }
  return {
    items,
    changes: [...files.planned.values()].filter((change) => change.before !== change.after),
  };
}

function outcomeOf(plan: CellActionPlan, includeUnconfirmed: boolean): BulkCopyOutcome {
  // A plugin plan has no file changes: the tool's own installer runs it.
  if (!plan.supported || plan.plugin !== undefined) return "refused";
  if (plan.noop || plan.alreadyPresent) return "same";
  return plan.requiresConfirmation && !includeUnconfirmed ? "needs-confirmation" : "copy";
}
