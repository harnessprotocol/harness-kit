import { useEffect, useRef, useState } from "react";
import type { InstalledItem } from "@harness-kit/core";
import { scanInstalledItems, type ItemScan } from "./installed-scan";

export interface InstalledScanState {
  /** Results by grid row key. */
  byRow: ReadonlyMap<string, ItemScan[]>;
  done: number;
  total: number;
}

const NOTHING: InstalledScanState = { byRow: new Map(), done: 0, total: 0 };
/** Results are published in batches, so a machine with hundreds of items does not redraw per item. */
const PUBLISH_MS = 150;

/**
 * Scans `items` in the background whenever the list changes (each Machine
 * scan makes a new one). While a rescan runs, a row not reached yet keeps its
 * previous result, so findings and the Findings filter do not blink out.
 */
export function useInstalledScan(items: readonly InstalledItem[] | null): InstalledScanState {
  const [state, setState] = useState<InstalledScanState>(NOTHING);
  const settled = useRef<ReadonlyMap<string, ItemScan[]>>(NOTHING.byRow);

  useEffect(() => {
    if (!items) return;
    const controller = new AbortController();
    const previous = settled.current;
    const fresh = new Map<string, ItemScan[]>();
    const remaining = new Map<string, number>();
    for (const item of items) remaining.set(item.row, (remaining.get(item.row) ?? 0) + 1);
    let done = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const publish = () => {
      timer = undefined;
      const byRow = new Map<string, ItemScan[]>();
      for (const [row, left] of remaining) {
        const scans = (left > 0 && previous.get(row)) || fresh.get(row);
        if (scans) byRow.set(row, [...scans]);
      }
      settled.current = byRow;
      setState({ byRow, done, total: items.length });
    };
    publish();
    void scanInstalledItems(
      items,
      (scan) => {
        done += 1;
        const { row } = scan.item;
        fresh.set(row, [...(fresh.get(row) ?? []), scan]);
        remaining.set(row, (remaining.get(row) ?? 1) - 1);
        timer ??= setTimeout(publish, PUBLISH_MS);
      },
      controller.signal,
    ).then(() => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      publish();
    });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [items]);

  return state;
}
