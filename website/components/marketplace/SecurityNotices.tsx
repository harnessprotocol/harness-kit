'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { API_URL, detailHref } from '@/lib/index-api/client';

// The public list of blocked items, read from the index's signed blocklist. Entries are
// written by `admin block` (a person's decision or an upstream removal): rendered as text,
// linked only to our own detail page.

interface Entry {
  itemId: string;
  digest?: string;
  reason: string;
  at: string;
}

type Load = { status: 'loading' } | { status: 'error' } | { status: 'ready'; entries: Entry[]; signedAt: string | null };

function parse(body: unknown): { entries: Entry[]; signedAt: string | null } {
  const record = (body as { record?: { entries?: unknown; signedAt?: unknown } } | null)?.record;
  const raw = Array.isArray(record?.entries) ? record.entries : [];
  const entries = raw.flatMap((e): Entry[] => {
    const x = e as Record<string, unknown>;
    if (typeof x.itemId !== 'string' || typeof x.reason !== 'string' || typeof x.at !== 'string') return [];
    return [{ itemId: x.itemId, reason: x.reason, at: x.at, ...(typeof x.digest === 'string' ? { digest: x.digest } : {}) }];
  });
  entries.sort((a, b) => b.at.localeCompare(a.at));
  return { entries, signedAt: typeof record?.signedAt === 'string' ? record.signedAt : null };
}

const date = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
};

export function SecurityNotices() {
  const [load, setLoad] = useState<Load>({ status: 'loading' });

  useEffect(() => {
    const ctl = new AbortController();
    fetch(`${API_URL}/api/v1/blocklist`, { signal: ctl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body) => setLoad({ status: 'ready', ...parse(body) }))
      .catch((e: Error) => {
        if (e.name !== 'AbortError') setLoad({ status: 'error' });
      });
    return () => ctl.abort();
  }, []);

  if (load.status === 'loading') return <p className="text-[15px] text-fd-muted-foreground">Loading the blocklist…</p>;
  if (load.status === 'error') return <p className="text-[15px] text-fd-muted-foreground">The blocklist could not be loaded. Try again later.</p>;
  if (load.entries.length === 0) {
    return (
      <p className="text-[15px] text-fd-muted-foreground">
        No items are blocked.{load.signedAt ? ` List signed ${date(load.signedAt)}.` : ''}
      </p>
    );
  }
  return (
    <div>
      <ul className="flex flex-col gap-2">
        {load.entries.map((e) => (
          <li key={`${e.itemId}@${e.digest ?? ''}`} className="rounded-2xl px-5 py-4" style={{ background: 'var(--bg-surface)' }}>
            <Link href={detailHref(e.itemId)} prefetch={false} className="break-all font-mono text-[14px] text-fd-foreground no-underline hover:underline">
              {e.itemId}
            </Link>
            <p className="mt-1 text-[15px] text-fd-foreground">{e.reason}</p>
            <p className="mt-1 text-[13px] text-fd-muted-foreground">
              {date(e.at)} · {e.digest ? 'One version' : 'Every version'}
            </p>
          </li>
        ))}
      </ul>
      {load.signedAt && <p className="mt-4 text-[13px] text-fd-muted-foreground">List signed {date(load.signedAt)}.</p>}
    </div>
  );
}
