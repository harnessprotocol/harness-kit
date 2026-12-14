'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { detailHref, getItem } from '@/lib/index-api/client';
import { SKILL_FOLDERS, buildKit, kitSummary } from '@/lib/index-api/kit';
import type { KitInput } from '@/lib/index-api/kit';
import { idsFromSearch } from '@/lib/index-api/tray';
import { useTray } from './tray';

// The add command for the selection. Everything shown is third-party text, rendered as text.

const focusRing = 'outline-none focus-visible:ring-2 focus-visible:ring-fd-primary/50';
const surface = { background: 'var(--bg-surface)' };
const elevated = { background: 'var(--bg-elevated)' };
const heading = 'mb-3 mt-0 text-[13px] font-semibold';
const accent = { color: 'var(--accent-text)' };

const shortId = (id: string) => id.slice(id.indexOf(':') + 1);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function KitView() {
  const tray = useTray();
  const search = useSearchParams().toString();
  const linked = idsFromSearch(search);
  const ids = linked.length ? linked : tray.items.map((t) => t.id);
  const key = ids.join('\n');
  const [loads, setLoads] = useState<Record<string, KitInput>>({});

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    for (const id of key.split('\n')) {
      const set = (input: KitInput) => !controller.signal.aborted && setLoads((l) => ({ ...l, [id]: input }));
      getItem(id, controller.signal)
        .then((detail) => set({ id, detail }))
        .catch((e: Error) => set({ id, detail: null, problem: e.message === '404' || e.message === '400' ? 'gone' : 'error' }));
    }
    return () => controller.abort();
  }, [key]);

  if (ids.length === 0) {
    return (
      <div className="rounded-2xl px-6 py-16 text-center" style={surface}>
        <p className="mb-4 text-fd-muted-foreground">Nothing selected. Use “+ Compare” on the skills you want.</p>
        <Link href="/marketplace" className="text-fd-foreground">Back to the marketplace</Link>
      </div>
    );
  }

  const loading = ids.some((id) => !loads[id]);
  const kit = buildKit(ids.flatMap((id) => (loads[id] ? [loads[id]] : [])));
  const summary = kitSummary(kit.items);

  return (
    <div>
      <nav aria-label="Breadcrumb" className="mb-5 text-[15px]">
        <Link href="/marketplace" className="text-fd-muted-foreground no-underline hover:text-fd-foreground">← Marketplace</Link>
      </nav>
      <h1 className="font-display mb-6 mt-0 text-4xl font-bold tracking-tight text-fd-foreground">Get command</h1>

      {loading ? (
        <div aria-busy="true" aria-label="Loading" className="h-80 animate-pulse rounded-2xl" style={surface} />
      ) : (
        <div className="space-y-4">
          {kit.left.length > 0 && (
            <div className="rounded-2xl p-5" style={surface}>
              <h2 className={heading} style={{ color: 'var(--warning-text)' }}>Not in the command</h2>
              <ul className="m-0 list-none space-y-2 p-0 text-sm">
                {kit.left.map(({ id, reason }) => (
                  <li key={id} className="break-words text-fd-muted-foreground">
                    <span className="break-all font-mono text-xs text-fd-foreground">{shortId(id)}</span>
                    <br />
                    {reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {kit.command && kit.yaml ? (
            <>
              <Copyable title="Command" text={kit.command} note="Needs Node 24 or later. It checks each skill’s signature and files, shows what it will write, and asks before writing." />

              <div className="rounded-2xl p-5" style={surface}>
                <h2 className={heading} style={accent}>{plural(kit.items.length, 'skill')}</h2>
                <ul className="m-0 list-none space-y-2 p-0 text-sm">
                  {kit.items.map((item) => (
                    <li key={item.id}>
                      <Link href={detailHref(item.id)} prefetch={false} className={`text-fd-foreground no-underline hover:underline ${focusRing}`}>{item.name}</Link>
                      <div className="break-all font-mono text-xs text-fd-muted-foreground">{item.ref.slice(3)}</div>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-2xl p-5" style={surface}>
                  <h2 className={heading} style={accent}>Access, all together</h2>
                  <dl className="m-0 space-y-2 text-sm">
                    {summary.access.map((row) => (
                      <div key={row.label}>
                        <dt className="text-fd-muted-foreground">{row.label}</dt>
                        <dd className="m-0 text-fd-foreground">
                          {row.found ? `found in ${row.found} of ${kit.items.length}` : row.unknown === kit.items.length ? 'unknown' : 'none found'}
                          {row.unknown > 0 && row.unknown < kit.items.length && `, unknown for ${row.unknown}`}
                          {row.names.length > 0 && <span className="block break-all font-mono text-xs text-fd-muted-foreground">{row.names.join(' ')}</span>}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
                <div className="rounded-2xl p-5" style={surface}>
                  <h2 className={heading} style={accent}>Context cost, all together</h2>
                  <dl className="m-0 space-y-2 text-sm">
                    {summary.context.map((row) => (
                      <div key={row.label}>
                        <dt className="text-fd-muted-foreground">{row.label}</dt>
                        <dd className="m-0 text-fd-foreground">
                          {row.unknown === kit.items.length ? 'unknown' : `about ${row.tokens.toLocaleString('en-US')} tokens`}
                          {row.unknown > 0 && row.unknown < kit.items.length && `, plus ${plural(row.unknown, 'skill')} unknown`}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mb-0 mt-3 text-xs text-fd-muted-foreground">Estimates from file length. Access is found by pattern matching and can miss things.</p>
                </div>
              </div>

              <div className="rounded-2xl p-5" style={surface}>
                <h2 className={heading} style={accent}>What each tool gets</h2>
                <p className="mt-0 text-sm text-fd-muted-foreground">Each skill’s whole folder, with nothing left behind. The command asks which tools, and whether to add them to this project or your personal profile.</p>
                <table className="w-full border-collapse text-sm">
                  <tbody>
                    {SKILL_FOLDERS.map(({ folder, tools }) => (
                      <tr key={folder} className="align-top">
                        <th scope="row" className="py-1 pr-4 text-left font-mono text-xs font-normal text-fd-muted-foreground">{folder}</th>
                        <td className="py-1 text-fd-foreground">{tools.map(([, label]) => label).join(', ')}</td>
                      </tr>
                    ))}
                    <tr className="align-top">
                      <th scope="row" className="py-1 pr-4 text-left text-xs font-normal text-fd-muted-foreground">nothing</th>
                      <td className="py-1 text-fd-muted-foreground">Pi does not read these skills.</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <Copyable title="harness.yaml entries" text={kit.yaml} note="What the command writes. Add them by hand if you prefer, then run harness compile." />
            </>
          ) : (
            <p className="rounded-2xl px-5 py-4 text-sm text-fd-muted-foreground" style={surface}>None of the selected items can be added with the command.</p>
          )}
        </div>
      )}
    </div>
  );
}

function Copyable({ title, text, note }: { title: string; text: string; note: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-2xl p-5" style={surface}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="m-0 text-[13px] font-semibold" style={accent}>{title}</h2>
        <button
          type="button"
          aria-label={`Copy ${title}`}
          className={`h-11 cursor-pointer rounded-xl px-4 text-sm text-fd-foreground ${focusRing}`}
          style={elevated}
          onClick={() => {
            navigator.clipboard?.writeText(text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre tabIndex={0} className={`m-0 overflow-x-auto rounded-xl p-3 font-mono text-xs text-fd-foreground ${focusRing}`} style={elevated}>{text}</pre>
      <p className="mb-0 mt-3 text-[13px] text-fd-muted-foreground">{note}</p>
    </div>
  );
}
