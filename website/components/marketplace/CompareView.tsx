'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Fragment, useEffect, useState } from 'react';
import { detailHref, getItem } from '@/lib/index-api/client';
import type { IndexDetail } from '@/lib/index-api/client';
import { compareRows, copyGroups } from '@/lib/index-api/compare';
import type { Cell } from '@/lib/index-api/compare';
import { MAX_COMPARE, compareHref, idsFromSearch } from '@/lib/index-api/tray';
import { useTray } from './tray';

// Up to four items side by side. Everything shown is third-party text, rendered as text.

type Load = { status: 'loading' } | { status: 'gone' } | { status: 'error' } | { status: 'ready'; detail: IndexDetail };

const focusRing = 'outline-none focus-visible:ring-2 focus-visible:ring-fd-primary/50';
const surface = { background: 'var(--bg-surface)' };
const elevated = { background: 'var(--bg-elevated)' };
const button = `h-11 cursor-pointer rounded-xl px-4 text-sm text-fd-foreground ${focusRing}`;

/** The id without its scheme: enough to tell two items of one name apart. */
const shortId = (id: string) => id.slice(id.indexOf(':') + 1);

export function CompareView() {
  const tray = useTray();
  const search = useSearchParams().toString();
  const linked = idsFromSearch(search);
  const ids = linked.length ? linked : tray.items.map((t) => t.id);
  const key = ids.join('\n');

  const [loads, setLoads] = useState<Record<string, Load>>({});
  const [picked, setPicked] = useState<string[]>([]);
  const [onlyDifferent, setOnlyDifferent] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!key) return;
    const list = key.split('\n');
    setPicked((p) => {
      const kept = p.filter((id) => list.includes(id));
      return kept.length > 1 ? kept : list.slice(0, MAX_COMPARE);
    });
    const controller = new AbortController();
    for (const id of list) {
      const set = (load: Load) => !controller.signal.aborted && setLoads((l) => ({ ...l, [id]: load }));
      getItem(id, controller.signal)
        .then((detail) => set({ status: 'ready', detail }))
        .catch((e: Error) => set({ status: e.message === '404' || e.message === '400' ? 'gone' : 'error' }));
    }
    return () => controller.abort();
  }, [key]);

  const load = (id: string): Load => loads[id] ?? { status: 'loading' };
  const nameOf = (id: string) => {
    const l = load(id);
    return l.status === 'ready' ? l.detail.item.name : (tray.items.find((t) => t.id === id)?.name ?? shortId(id));
  };

  // With four or fewer there is no chooser, so all of them show.
  const shown = ids.length <= MAX_COMPARE ? ids : picked.filter((id) => ids.includes(id));
  const ready = shown.flatMap((id) => {
    const l = load(id);
    return l.status === 'ready' ? [{ id, detail: l.detail }] : [];
  });
  const unavailable = ids.filter((id) => load(id).status === 'gone' || load(id).status === 'error');
  const rows = compareRows(ready.map((r) => r.detail));
  const visible = onlyDifferent && ready.length > 1 ? rows.filter((r) => r.differs) : rows;
  const copies = copyGroups(ready.map((r) => r.detail));

  // A link someone else sent: it shows their items and leaves the visitor's own selection alone.
  const mine = new Set(tray.items.map((t) => t.id));
  const foreign = linked.some((id) => !mine.has(id));
  const linkedItems = linked.flatMap((id) => {
    const l = load(id);
    return l.status === 'ready' ? [{ id, name: l.detail.item.name, kind: l.detail.item.kind }] : [];
  });

  if (ids.length === 0) {
    return (
      <div className="rounded-2xl px-6 py-16 text-center" style={surface}>
        <p className="mb-4 text-fd-muted-foreground">Nothing selected. Use “+ Compare” on two or more items.</p>
        <Link href="/marketplace" className="text-fd-foreground">Back to the marketplace</Link>
      </div>
    );
  }

  return (
    <div>
      <nav aria-label="Breadcrumb" className="mb-5 text-[15px]">
        <Link href="/marketplace" className="text-fd-muted-foreground no-underline hover:text-fd-foreground">← Marketplace</Link>
      </nav>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <h1 className="font-display m-0 text-4xl font-bold tracking-tight text-fd-foreground">Compare</h1>
        <div className="flex flex-wrap items-center gap-2">
          {ready.length > 1 && (
            <label className="flex h-11 cursor-pointer items-center gap-2 px-2 text-sm text-fd-foreground">
              <input type="checkbox" className={`h-4 w-4 accent-[var(--accent)] ${focusRing}`} checked={onlyDifferent} onChange={(e) => setOnlyDifferent(e.target.checked)} />
              Only differences
            </label>
          )}
          <button
            type="button"
            className={button}
            style={surface}
            onClick={() => {
              navigator.clipboard?.writeText(new URL(compareHref(ids), window.location.origin).href).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            {copied ? 'Link copied' : 'Copy link'}
          </button>
        </div>
      </div>

      {foreign && linkedItems.length > 0 && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl py-2 pl-5 pr-2" style={surface}>
          <p className="m-0 text-sm text-fd-muted-foreground">Shared selection. Your own is unchanged.</p>
          <div className="flex gap-2">
            <button type="button" className={button} style={elevated} onClick={() => tray.add(linkedItems)}>Add to mine</button>
            {tray.items.length > 0 && (
              <button type="button" className={button} style={elevated} onClick={() => tray.replace(linkedItems)}>Replace mine</button>
            )}
          </div>
        </div>
      )}

      {ids.length > MAX_COMPARE && (
        <div className="mb-5">
          <fieldset className="m-0 border-0 p-0">
            <legend className="mb-2 text-sm text-fd-muted-foreground">Pick up to {MAX_COMPARE} of {ids.length} to compare</legend>
            <div className="flex flex-wrap gap-2">
              {ids.map((id) => {
                const checked = shown.includes(id);
                const off = !checked && shown.length >= MAX_COMPARE;
                return (
                  <label key={id} title={shortId(id)} className={`flex h-11 items-center gap-2 rounded-xl px-3.5 text-sm text-fd-foreground ${off ? 'opacity-50' : 'cursor-pointer'}`} style={checked ? elevated : surface}>
                    <input type="checkbox" className={`accent-[var(--accent)] ${focusRing}`} checked={checked} disabled={off} onChange={() => setPicked(checked ? shown.filter((p) => p !== id) : [...shown, id])} />
                    {nameOf(id)}
                  </label>
                );
              })}
            </div>
          </fieldset>
        </div>
      )}

      {unavailable.map((id) => (
        <div key={id} className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl py-2 pl-5 pr-2 text-sm" style={surface}>
          <p className="m-0 break-words text-fd-muted-foreground">
            <span className="text-fd-foreground">{nameOf(id)}</span>
            {load(id).status === 'gone' ? ' is no longer in the index.' : ' could not be loaded: the index is not responding.'}
          </p>
          {mine.has(id) && (
            <button type="button" className={button} style={elevated} onClick={() => tray.remove(id)}>Remove</button>
          )}
        </div>
      ))}

      {copies.map((group) => (
        <p key={group.join()} className="mb-3 rounded-2xl px-5 py-3 text-sm" style={{ background: 'var(--accent-light)', color: 'var(--accent-text)' }}>
          Copies: {group.map((i) => shortId(ready[i]!.id)).join(' and ')} have identical installed files.
        </p>
      ))}

      {ids.length === 1 && <p className="mb-4 text-sm text-fd-muted-foreground">Add another item to compare.</p>}

      {shown.some((id) => load(id).status === 'loading') ? (
        <div aria-busy="true" aria-label="Loading" className="h-80 animate-pulse rounded-2xl" style={surface} />
      ) : (
        ready.length > 0 && (
          <div className="overflow-x-auto rounded-2xl" style={surface}>
            <table className="w-full table-fixed border-collapse text-sm" style={{ minWidth: `${7 + ready.length * 9}rem` }}>
              <thead>
                <tr className="align-top">
                  <th scope="col" className="sticky left-0 w-28 p-4 text-left sm:w-48" style={surface}>
                    <span className="sr-only">Fact</span>
                  </th>
                  {ready.map(({ id, detail }) => (
                    <th key={id} scope="col" className="p-4 text-left font-normal">
                      <Link href={detailHref(id)} prefetch={false} className={`break-words text-lg font-semibold text-fd-foreground no-underline hover:underline ${focusRing}`}>
                        {detail.item.name}
                      </Link>
                      <div className="mt-1 break-all font-mono text-xs text-fd-muted-foreground">{shortId(id)}</div>
                      {detail.blocked && (
                        <div className="mt-2 inline-block rounded-lg px-2.5 py-1 text-xs" style={{ background: 'var(--danger-light)', color: 'var(--danger-text)' }}>
                          Blocked. Do not install.
                        </div>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.map((row, i) => (
                  <Fragment key={row.label}>
                    {row.group !== visible[i - 1]?.group && (
                      <tr>
                        <th scope="colgroup" colSpan={ready.length + 1} className="px-4 pb-1 pt-5 text-left text-[13px] font-semibold" style={{ color: 'var(--accent-text)' }}>
                          {row.group}
                        </th>
                      </tr>
                    )}
                    <tr className="align-top">
                      <th scope="row" className="sticky left-0 p-4 py-2.5 text-left font-normal text-fd-muted-foreground" style={surface}>{row.label}</th>
                      {row.cells.map((cell, column) => (
                        <td key={ready[column]!.id} className="px-4 py-2.5">
                          <Value cell={cell} />
                        </td>
                      ))}
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
            {onlyDifferent && ready.length > 1 && visible.length === 0 && <p className="px-5 py-4 text-sm text-fd-muted-foreground">No differences in these facts.</p>}
          </div>
        )
      )}

      <p className="mt-4 text-[13px] text-fd-muted-foreground">
        Token counts are estimates from file length. Access is found by pattern matching and can miss things, so “none found” is not a guarantee.
      </p>
    </div>
  );
}

function Value({ cell }: { cell: Cell }) {
  return (
    <>
      <div
        className={cell.tone === 'unknown' ? 'text-fd-muted-foreground italic' : cell.tone === 'found' ? 'font-medium' : 'text-fd-foreground'}
        style={cell.tone === 'found' ? { color: 'var(--warning-text)' } : undefined}
      >
        {cell.text}
      </div>
      {cell.note && <div className="text-xs text-fd-muted-foreground">{cell.note}</div>}
      {cell.list && (
        <ul className="m-0 mt-1 list-none space-y-0.5 p-0 text-xs text-fd-muted-foreground">
          {cell.list.map((entry) => (
            <li key={entry} className={`break-words ${entry.includes(' ') ? '' : 'font-mono'}`}>{entry}</li>
          ))}
        </ul>
      )}
    </>
  );
}
