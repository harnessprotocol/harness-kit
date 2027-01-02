import { invoke } from "@tauri-apps/api/core";
import { scanInstalledFolder, scanInstalledServer } from "@harness-kit/core";
import type { InstalledFolder, InstalledItem } from "@harness-kit/core";
import type { SecurityReport } from "@harness-kit/shared";
import { errorDetails } from "../../lib/error-details";

/** The result for one installed copy: a report, or why there is none. */
export type ItemScan = { item: InstalledItem } & ({ report: SecurityReport } | { notScanned: string });

/** Largest file whose text is scanned. Same as `file_bytes` in installed_item.rs. */
export const MAX_TEXT_BYTES = 1024 * 1024;
/** Folders read and scanned at once. */
const CONCURRENCY = 3;
/** How long the rules may hold the webview's only thread before the UI gets a turn. */
const SLICE_MS = 12;

export function yielder(): () => Promise<void> {
  let last = performance.now();
  return async () => {
    if (performance.now() - last < SLICE_MS) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    last = performance.now();
  };
}

type Outcome = { report: SecurityReport } | { notScanned: string };

/**
 * Scan every item. A folder several tools share is read and scanned once. One
 * item that fails is reported as not scanned and stops nothing else.
 * `onResult` is called as each item lands; after `signal` aborts it is not.
 */
export async function scanInstalledItems(
  items: readonly InstalledItem[],
  onResult: (scan: ItemScan) => void,
  signal: AbortSignal,
): Promise<void> {
  const beforeFile = yielder();
  const folders = new Map<string, Promise<Outcome>>();

  const attempt = async (run: () => Promise<SecurityReport>): Promise<Outcome> => {
    try {
      const report = await run();
      return report.scan_status === "not_scanned"
        ? { notScanned: "No readable files were found." }
        : { report };
    } catch (error) {
      return { notScanned: errorDetails(error) };
    }
  };
  const scan = (item: InstalledItem): Promise<Outcome> => {
    const { source } = item;
    if (source.type === "none") return Promise.resolve({ notScanned: source.reason });
    if (source.type === "server") return attempt(() => scanInstalledServer(source.resource));
    let folder = folders.get(source.dir);
    if (!folder) {
      folder = attempt(async () => {
        const files = await invoke<InstalledFolder>("read_installed_item", { path: source.dir });
        return scanInstalledFolder(files, {
          maxTextBytes: MAX_TEXT_BYTES,
          beforeFile: async () => {
            await beforeFile();
            signal.throwIfAborted();
          },
        });
      });
      folders.set(source.dir, folder);
    }
    return folder;
  };

  let next = 0;
  const worker = async () => {
    while (next < items.length && !signal.aborted) {
      const item = items[next++]!;
      const outcome = await scan(item);
      await beforeFile();
      if (!signal.aborted) onResult({ item, ...outcome });
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}
