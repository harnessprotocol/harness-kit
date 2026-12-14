'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { KIND_LABEL, detailHref, getItem } from '@/lib/index-api/client';
import type { ItemKind } from '@/lib/index-api/client';
import { MAX_TRAY, addToTray, compareHref, parseTray, removeFromTray } from '@/lib/index-api/tray';
import type { TrayItem } from '@/lib/index-api/tray';
import { kitHref } from '@/lib/index-api/kit';

// The selection lives in this browser's storage; nothing about it reaches a server.

const KEY = 'harness-kit:tray';
const focusRing = 'outline-none focus-visible:ring-2 focus-visible:ring-fd-primary/50';
const elevated = { background: 'var(--bg-elevated)' };

const listeners = new Set<() => void>();
const EMPTY = { items: [] as TrayItem[], full: false };
let state = EMPTY;
let raw: string | null = null;

const emit = () => listeners.forEach((l) => l());

/** Re-reads storage, keeping the same object while nothing changed. */
function read() {
  let next: string | null;
  try {
    next = window.localStorage.getItem(KEY);
  } catch {
    // Storage is off: the selection lasts for this page only.
    return state;
  }
  if (next !== raw) {
    raw = next;
    state = { items: parseTray(next), full: false };
  }
  return state;
}

function write(items: TrayItem[], full = false) {
  raw = JSON.stringify(items);
  state = { items, full };
  try {
    window.localStorage.setItem(KEY, raw);
  } catch {
    // Kept in memory.
  }
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function useTray() {
  const { items, full } = useSyncExternalStore(subscribe, read, () => EMPTY);
  return {
    items,
    full,
    add(more: TrayItem[]) {
      const next = addToTray(read().items, more);
      write(next.tray, next.full);
    },
    remove: (id: string) => write(removeFromTray(read().items, id)),
    replace(more: TrayItem[]) {
      const next = addToTray([], more);
      write(next.tray, next.full);
    },
    clear: () => write([]),
  };
}

export function SelectButton({ item, className }: { item: TrayItem; className?: string }) {
  const tray = useTray();
  const added = tray.items.some((t) => t.id === item.id);
  return (
    <button
      type="button"
      aria-pressed={added}
      aria-label={added ? `Remove ${item.name} from comparison` : `Add ${item.name} to comparison`}
      className={`cursor-pointer whitespace-nowrap ${added ? 'font-medium' : ''} ${focusRing} ${className ?? ''}`}
      style={added ? { color: 'var(--accent-text)' } : undefined}
      onClick={() => (added ? tray.remove(item.id) : tray.add([{ id: item.id, name: item.name, kind: item.kind }]))}
    >
      {added ? '✓ Selected' : '+ Compare'}
    </button>
  );
}

type Status = 'gone' | 'blocked';

/** Which selected items left the index or were blocked, checked while the list is open. */
function useStatuses(items: TrayItem[], open: boolean) {
  const [statuses, setStatuses] = useState<Record<string, Status>>({});
  const ids = items.map((i) => i.id).join('\n');
  useEffect(() => {
    if (!open || !ids) return;
    const controller = new AbortController();
    for (const id of ids.split('\n')) {
      const set = (status: Status) => !controller.signal.aborted && setStatuses((s) => ({ ...s, [id]: status }));
      getItem(id, controller.signal)
        .then((d) => d.blocked && set('blocked'))
        .catch((e: Error) => e.message === '404' && set('gone'));
    }
    return () => controller.abort();
  }, [ids, open]);
  return statuses;
}

export function TrayBar() {
  const tray = useTray();
  const [open, setOpen] = useState(false);
  const statuses = useStatuses(tray.items, open);
  const path = usePathname();
  // The open list would cover the page just arrived at.
  useEffect(() => setOpen(false), [path]);
  const n = tray.items.length;
  if (n === 0) return null;

  return (
    <>
      {/* Keeps the bar from covering the end of the page. */}
      <div aria-hidden="true" className="h-40 sm:h-28" />
      <aside aria-label="Selected items" className="fixed inset-x-3 bottom-3 z-40 mx-auto max-w-[720px] rounded-2xl p-2 shadow-[var(--shadow-md)]" style={{ background: 'var(--bg-surface)' }}>
        {open && (
          <ul id="tray-list" className="m-0 mb-2 max-h-[50vh] list-none overflow-y-auto p-0">
            {tray.items.map((t) => (
              <li key={t.id} className="flex items-center gap-3 rounded-xl px-3 py-1">
                <Link href={detailHref(t.id)} prefetch={false} className={`min-w-0 flex-1 truncate text-sm text-fd-foreground no-underline hover:underline ${focusRing}`}>
                  {t.name}
                </Link>
                {statuses[t.id] ? (
                  <span className="shrink-0 text-xs" style={{ color: 'var(--danger-text)' }}>
                    {statuses[t.id] === 'blocked' ? 'Blocked' : 'No longer in the index'}
                  </span>
                ) : (
                  <span className="shrink-0 text-xs text-fd-muted-foreground">{KIND_LABEL[t.kind as ItemKind] ?? ''}</span>
                )}
                <button type="button" aria-label={`Remove ${t.name}`} className={`h-11 w-11 shrink-0 cursor-pointer rounded-lg text-fd-muted-foreground hover:text-fd-foreground ${focusRing}`} onClick={() => tray.remove(t.id)}>
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
        <div role="status" className="px-3 text-sm" style={{ color: 'var(--warning-text)' }}>
          {tray.full && <p className="m-0 pb-2">The selection holds {MAX_TRAY} items. Remove one to add another.</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" aria-expanded={open} aria-controls="tray-list" className={`h-11 basis-full cursor-pointer rounded-xl px-3 text-left sm:flex-1 sm:basis-0 text-sm text-fd-foreground ${focusRing}`} onClick={() => setOpen(!open)}>
            {n} selected <span className="text-fd-muted-foreground">{open ? '· hide' : '· show'}</span>
          </button>
          <button type="button" className={`h-11 cursor-pointer rounded-xl px-4 text-sm text-fd-muted-foreground hover:text-fd-foreground ${focusRing}`} onClick={tray.clear}>
            Clear
          </button>
          <Link
            href={compareHref(tray.items.map((t) => t.id))}
            prefetch={false}
            onClick={() => setOpen(false)}
            className={`inline-flex h-11 items-center justify-center rounded-xl px-4 text-sm no-underline max-sm:flex-1 ${focusRing}`}
            style={{ ...elevated, color: 'var(--fg-base)' }}
          >
            Compare
          </Link>
          <Link
            href={kitHref(tray.items.map((t) => t.id))}
            prefetch={false}
            onClick={() => setOpen(false)}
            className={`inline-flex h-11 items-center justify-center whitespace-nowrap rounded-xl px-4 text-sm font-semibold no-underline max-sm:flex-1 ${focusRing}`}
            style={{ background: 'var(--accent)', color: 'var(--bg-base)' }}
          >
            Get command
          </Link>
        </div>
      </aside>
    </>
  );
}
