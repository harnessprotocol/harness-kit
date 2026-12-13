'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { KIND_LABEL, MAX_OFFSET, PAGE_SIZE, detailHref, getTags, listedBy, repoUrl, searchItems, topicLabel } from '@/lib/index-api/client';
import type { IndexItem, ItemKind, SortKey } from '@/lib/index-api/client';

// The crawled, scanned and signed index (packages/index-service). Every field is
// third-party text: it renders as text and links only to GitHub or our own detail page.
// Scan labels stay off the cards: stored scans predate the rule fixes in #506.

export interface FeaturedPlugin {
  slug: string;
  name: string;
  description: string;
}

const KINDS: Array<{ value: '' | ItemKind; label: string }> = [
  { value: '', label: 'All' },
  { value: 'plugin', label: 'Plugins' },
  { value: 'skill', label: 'Skills' },
  { value: 'mcp-server', label: 'MCP servers' },
];

const KIND_COLOR: Record<string, string> = {
  plugin: 'var(--success-text)',
  skill: 'var(--chart-2)',
  workflow: 'var(--chart-3)',
  'mcp-server': 'var(--chart-7)',
};

const SORTS: Array<{ value: SortKey; label: string }> = [
  { value: 'popular', label: 'Popular' },
  { value: 'new', label: 'Recently added' },
  { value: 'recent', label: 'Recently updated' },
];

type State = { status: 'loading' } | { status: 'error' } | { status: 'ready'; items: IndexItem[]; total: number };

const focusRing = 'outline-none focus-visible:ring-2 focus-visible:ring-fd-primary/50';

export function formatStars(n?: number): string | null {
  if (typeof n !== 'number' || n <= 0) return null;
  if (n < 1000) return String(n);
  return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
}

function readUrl() {
  const p = new URLSearchParams(window.location.search);
  const kind = KINDS.find((k) => k.value === p.get('kind'))?.value ?? '';
  const sort = SORTS.find((x) => x.value === p.get('sort'))?.value ?? 'popular';
  const tag = /^[a-z][a-z-]{0,30}$/.test(p.get('tag') ?? '') ? p.get('tag')! : '';
  const page = Math.max(1, Number.parseInt(p.get('page') ?? '1', 10) || 1);
  return { q: (p.get('q') ?? '').slice(0, 200), kind, sort, tag, offset: Math.min((page - 1) * PAGE_SIZE, MAX_OFFSET) };
}

export function IndexBrowser({ featured }: { featured: FeaturedPlugin[] }) {
  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<'' | ItemKind>('');
  const [tag, setTag] = useState('');
  const [sort, setSort] = useState<SortKey>('popular');
  // null until the API answers /tags; stays null on an API without topic tags, which hides
  // the topic row and the sort control (that API would ignore tag= and sort=).
  const [topics, setTopics] = useState<Array<{ tag: string; count: number }> | null>(null);
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<State>({ status: 'loading' });
  const [counts, setCounts] = useState<Record<string, number>>({});
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const initial = readUrl();
    setQuery(initial.q);
    setSearch(initial.q);
    setKind(initial.kind);
    setSort(initial.sort);
    setTag(initial.tag);
    setOffset(initial.offset);
    setReady(true);
  }, []);

  // Per-kind totals for the tabs, once.
  useEffect(() => {
    const controller = new AbortController();
    for (const k of KINDS) {
      searchItems({ kind: k.value || undefined, offset: 0 }, controller.signal)
        .then((r) => setCounts((c) => ({ ...c, [k.value]: r.total })))
        .catch(() => {});
    }
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    getTags(kind || undefined, controller.signal).then((t) => {
      if (!controller.signal.aborted) setTopics(t);
    });
    return () => controller.abort();
  }, [kind, ready]);

  const supported = topics !== null;

  // ⌘K / Ctrl-K focuses search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => {
      const next = query.trim();
      if (next !== search) {
        setSearch(next);
        setOffset(0);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [query, search, ready]);

  useEffect(() => {
    if (!ready) return;
    const p = new URLSearchParams();
    if (search) p.set('q', search);
    if (kind) p.set('kind', kind);
    if (tag && supported) p.set('tag', tag);
    if (sort !== 'popular' && supported) p.set('sort', sort);
    if (offset) p.set('page', String(offset / PAGE_SIZE + 1));
    const qs = p.toString();
    window.history.replaceState(null, '', qs ? `?${qs}` : window.location.pathname);

    const controller = new AbortController();
    setState({ status: 'loading' });
    searchItems(
      {
        q: search || undefined,
        kind: kind || undefined,
        ...(supported && tag ? { tag } : {}),
        ...(supported ? { sort } : {}),
        offset,
      },
      controller.signal,
    )
      .then((body) => setState({ status: 'ready', items: body.items, total: body.total }))
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: 'error' });
      });
    return () => controller.abort();
  }, [search, kind, tag, sort, supported, offset, attempt, ready]);

  const showFeatured = !search && !tag && sort === 'popular' && offset === 0 && (kind === '' || kind === 'plugin') && featured.length > 0;
  const allCount = counts[''];
  const pageButton = `cursor-pointer rounded-xl px-5 py-2.5 text-sm text-fd-foreground transition-colors disabled:cursor-default disabled:opacity-40 ${focusRing}`;

  return (
    <div>
      <header className="mb-10 flex flex-wrap items-end justify-between gap-8">
        <div className="min-w-0 flex-[1_1_420px]">
          <h1 className="font-display mb-3 text-4xl font-bold tracking-tight text-fd-foreground sm:text-5xl">Marketplace</h1>
          <p className="text-lg text-fd-muted-foreground">
            Plugins, skills and MCP servers from across the ecosystem. Updated daily.
          </p>
        </div>
        <div
          className="flex w-full max-w-[520px] flex-[1_1_420px] items-center gap-2.5 rounded-2xl py-2 pl-4 pr-2 shadow-[var(--shadow-md)] focus-within:ring-2 focus-within:ring-fd-primary/40"
          style={{ background: 'var(--bg-surface)' }}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0 text-fd-muted-foreground" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            ref={input}
            type="search"
            value={query}
            maxLength={200}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={allCount ? `Search ${allCount.toLocaleString()} plugins, skills, MCP servers…` : 'Search plugins, skills, MCP servers…'}
            aria-label="Search the marketplace"
            className="min-w-0 flex-1 bg-transparent py-2 text-base text-fd-foreground outline-none placeholder:text-fd-muted-foreground"
          />
          <kbd className="hidden rounded-lg px-2 py-1 font-mono text-xs text-fd-muted-foreground sm:block" style={{ background: 'var(--bg-elevated)' }}>
            ⌘K
          </kbd>
        </div>
      </header>

      <div className="mb-6 flex flex-wrap items-center justify-between gap-x-8 gap-y-4">
      <div role="tablist" aria-label="Kind" className="flex flex-wrap gap-x-8 gap-y-3">
        {KINDS.map((k) => {
          const active = kind === k.value;
          return (
            <button
              key={k.value}
              type="button"
              role="tab"
              aria-selected={active}
              className={`cursor-pointer pb-2 text-lg transition-colors ${focusRing} ${
                active ? 'font-semibold text-fd-foreground shadow-[inset_0_-2px_0_var(--accent-text)]' : 'text-fd-muted-foreground hover:text-fd-foreground'
              }`}
              onClick={() => {
                setKind(k.value);
                setOffset(0);
              }}
            >
              {k.label}
              {typeof counts[k.value] === 'number' && (
                <span className="ml-2 text-sm font-normal text-fd-muted-foreground">{counts[k.value]!.toLocaleString()}</span>
              )}
            </button>
          );
        })}
      </div>
        {supported && (
          <div role="group" aria-label="Sort" className="flex flex-wrap gap-x-5 gap-y-2 text-[15px]">
            {SORTS.map((o) => (
              <button
                key={o.value}
                type="button"
                aria-pressed={sort === o.value}
                className={`cursor-pointer transition-colors ${focusRing} ${sort === o.value ? 'text-fd-foreground' : 'text-fd-muted-foreground hover:text-fd-foreground'}`}
                onClick={() => {
                  setSort(o.value);
                  setOffset(0);
                }}
              >
                {o.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {supported && topics.length > 0 && (
        <div role="group" aria-label="Topic" className="mb-10 flex flex-wrap gap-x-6 gap-y-2.5 text-base">
          {topics.map((t) => {
            const active = tag === t.tag;
            return (
              <button
                key={t.tag}
                type="button"
                aria-pressed={active}
                className={`cursor-pointer transition-colors ${focusRing} ${active ? 'font-medium text-fd-foreground' : 'text-fd-muted-foreground hover:text-fd-foreground'}`}
                style={active ? { color: 'var(--accent-text)' } : undefined}
                onClick={() => {
                  setTag(active ? '' : t.tag);
                  setOffset(0);
                }}
              >
                {topicLabel(t.tag)}
                <span className="ml-1.5 text-sm text-fd-muted-foreground">{t.count.toLocaleString()}</span>
              </button>
            );
          })}
        </div>
      )}
      {!(supported && topics.length > 0) && <div className="mb-4" />}

      <div className="min-h-[24rem]" aria-live="polite">
        {state.status === 'loading' && <p className="text-sm text-fd-muted-foreground">Loading…</p>}

        {state.status === 'error' && (
          <div className="rounded-2xl px-6 py-16 text-center" style={{ background: 'var(--bg-surface)' }}>
            <p className="mb-4 text-fd-muted-foreground">The index is not responding.</p>
            <button type="button" className={pageButton} style={{ background: 'var(--bg-elevated)' }} onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          </div>
        )}

        {state.status === 'ready' && (
          <>
            {state.items.length === 0 && !showFeatured ? (
              <div className="rounded-2xl px-6 py-16 text-center" style={{ background: 'var(--bg-surface)' }}>
                <p className="text-fd-muted-foreground">Nothing matches.</p>
              </div>
            ) : (
              <ul className="grid list-none gap-5 p-0 sm:grid-cols-2 lg:grid-cols-3">
                {showFeatured &&
                  featured.map((p) => (
                    <li key={`hk-${p.slug}`}>
                      <FeaturedCard plugin={p} />
                    </li>
                  ))}
                {state.items.map((item) => (
                  <li key={item.id}>
                    <IndexCard item={item} />
                  </li>
                ))}
              </ul>
            )}
            {state.total > PAGE_SIZE && (
              <div className="mt-10 flex items-center justify-center gap-3">
                <button
                  type="button"
                  className={pageButton}
                  style={{ background: 'var(--bg-surface)' }}
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                >
                  Previous
                </button>
                <span className="text-sm text-fd-muted-foreground">
                  Page {offset / PAGE_SIZE + 1} of {Math.ceil(Math.min(state.total, MAX_OFFSET + PAGE_SIZE) / PAGE_SIZE).toLocaleString()}
                </span>
                <button
                  type="button"
                  className={pageButton}
                  style={{ background: 'var(--bg-surface)' }}
                  disabled={offset + PAGE_SIZE >= state.total || offset + PAGE_SIZE > MAX_OFFSET}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                >
                  Next
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Star() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--warning-text)" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.2-6.2 3.2L7 14.2 2 9.3l6.9-1z" />
    </svg>
  );
}

function CardShell({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <article className="flex h-full flex-col overflow-hidden rounded-2xl transition-colors" style={{ background: 'var(--bg-surface)' }}>
      {children}
      <div className="flex items-center justify-between gap-3 px-6 py-3.5 text-sm text-fd-muted-foreground" style={{ background: 'color-mix(in srgb, var(--bg-surface) 70%, var(--bg-base))' }}>
        {footer}
      </div>
    </article>
  );
}

function IndexCard({ item }: { item: IndexItem }) {
  const gh = repoUrl(item.repo);
  const stars = formatStars(item.stars);
  const owner = item.repo?.split('/')[0];
  const marketplaces = listedBy(item).length;
  return (
    <CardShell
      footer={
        <>
          <span className="min-w-0 truncate">{owner ? `by ${owner}` : 'MCP Registry'}</span>
          <span className="flex shrink-0 gap-4">
            <Link href={detailHref(item.id)} className={`no-underline text-fd-muted-foreground hover:text-fd-foreground ${focusRing}`}>
              <span className="font-mono">&gt;_</span> Install
            </Link>
            {gh && (
              <a href={gh} target="_blank" rel="noreferrer nofollow" className={`no-underline text-fd-muted-foreground hover:text-fd-foreground ${focusRing}`}>
                GitHub ↗
              </a>
            )}
          </span>
        </>
      }
    >
      <Link href={detailHref(item.id)} className={`group flex flex-1 flex-col gap-3 p-6 no-underline hover:bg-white/[0.02] ${focusRing}`}>
        <div className="flex items-start justify-between gap-3">
          <span className="pt-1 text-[15px]">
            <span className="font-medium" style={{ color: KIND_COLOR[item.kind] }}>{KIND_LABEL[item.kind] ?? item.kind}</span>
            {item.tags?.[0] && (
              <>
                <span className="mx-1.5 text-fd-muted-foreground/50">/</span>
                <span className="text-fd-muted-foreground">{topicLabel(item.tags[0])}</span>
              </>
            )}
          </span>
          {stars && (
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-[10px] px-2.5 py-1.5 text-sm font-medium text-fd-foreground" style={{ background: 'var(--bg-elevated)' }}>
              <Star />
              {stars}
            </span>
          )}
        </div>
        <h2 className="break-words text-xl font-semibold text-fd-foreground">{item.name}</h2>
        <p className="line-clamp-3 flex-1 break-words text-[15px] leading-relaxed text-fd-muted-foreground">
          {item.description || 'No description.'}
        </p>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-fd-muted-foreground">
          {item.license && <span>{item.license}</span>}
          {marketplaces > 0 && <span>In {marketplaces} {marketplaces === 1 ? 'marketplace' : 'marketplaces'}</span>}
        </div>
      </Link>
    </CardShell>
  );
}

function FeaturedCard({ plugin }: { plugin: FeaturedPlugin }) {
  return (
    <CardShell
      footer={
        <>
          <span>by harness-kit</span>
          <Link href={`/marketplace/${plugin.slug}`} className={`no-underline text-fd-muted-foreground hover:text-fd-foreground ${focusRing}`}>
            <span className="font-mono">&gt;_</span> Install
          </Link>
        </>
      }
    >
      <Link href={`/marketplace/${plugin.slug}`} className={`flex flex-1 flex-col gap-3 p-6 no-underline hover:bg-white/[0.02] ${focusRing}`}>
        <div className="flex items-start justify-between gap-3">
          <span className="pt-1 text-[15px] font-medium" style={{ color: 'var(--accent-text)' }}>harness-kit</span>
          <span className="rounded-[10px] px-2.5 py-1.5 text-sm font-medium" style={{ background: 'var(--accent-light)', color: 'var(--accent-text)' }}>
            Featured
          </span>
        </div>
        <h2 className="text-xl font-semibold text-fd-foreground">{plugin.name}</h2>
        <p className="line-clamp-3 flex-1 text-[15px] leading-relaxed text-fd-muted-foreground">{plugin.description}</p>
      </Link>
    </CardShell>
  );
}
