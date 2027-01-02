'use client';

import Link from 'next/link';
import { avatarUrl, coverImageUrl, initials } from '@/lib/index-api/cover';
import { Avatar } from './Avatar';
import { ItemCover } from './ItemCover';
import { useEffect, useRef, useState } from 'react';
import { CONTENT_FILTERS, CONTENT_LABEL, contentFilter } from '@/lib/index-api/contents';
import type { ContentCounts, ContentFilter } from '@/lib/index-api/contents';
import { KIND_LABEL, MAX_OFFSET, PAGE_SIZE, TABLE_PAGE_SIZE, byFamily, detailHref, getContentCounts, getStats, getTags, listedBy, repoUrl, searchItems, timeAgo, topicColor, topicLabel } from '@/lib/index-api/client';
import type { IndexItem, IndexSnapshot, ItemKind, SortKey, TopicCount } from '@/lib/index-api/client';
import { kitReason, readySkills } from '@/lib/index-api/kit';
import { SelectButton } from './tray';

// On a phone each filter group is one row that scrolls sideways, so results start on the first screen.
const PHONE_ROW = 'max-sm:-mx-6 sm:flex-wrap max-sm:overflow-x-auto max-sm:px-6 max-sm:[scrollbar-width:none]';

// The crawled, scanned and signed index (packages/index-service). Every field is
// third-party text: it renders as text and links only to GitHub or our own detail page.
// A card shows the scan when the first-pass scan found something critical, as a flag a person has
// not reviewed yet ("Flagged by automated checks"), or when there was none ("Not scanned"); the
// detail page has the report.

const KINDS: Array<{ value: '' | ItemKind; label: string }> = [
  { value: '', label: 'All' },
  { value: 'plugin', label: 'Plugins' },
  { value: 'skill', label: 'Skills' },
  { value: 'mcp-server', label: 'MCP servers' },
];

export const KIND_COLOR: Record<string, string> = {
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

type View = 'cards' | 'table';
const CANDIDATES = 96;
const VIEW_KEY = 'marketplace-view';
const pageSizeFor = (view: View) => (view === 'table' ? TABLE_PAGE_SIZE : PAGE_SIZE);

type State = { status: 'loading' } | { status: 'error' } | { status: 'ready'; items: IndexItem[]; total: number };

const focusRing = 'outline-none focus-visible:ring-2 focus-visible:ring-fd-primary/50';

export function formatStars(n?: number): string | null {
  if (typeof n !== 'number' || n <= 0) return null;
  if (n < 1000) return String(n);
  return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
}

/** Stars belong to the repository; an item below its root (gh:owner/repo/path) or an MCP server only shares them. */
export function sharesRepoStars(id: string): boolean {
  return id.startsWith('mcp:') || id.startsWith('gh:') && id.split('/').length > 2;
}

function readUrl() {
  const p = new URLSearchParams(window.location.search);
  const kind = KINDS.find((k) => k.value === p.get('kind'))?.value ?? '';
  const sort = SORTS.find((x) => x.value === p.get('sort'))?.value ?? 'popular';
  const tag = /^[a-z][a-z-]{0,30}$/.test(p.get('tag') ?? '') ? p.get('tag')! : '';
  const page = Math.max(1, Number.parseInt(p.get('page') ?? '1', 10) || 1);
  // A content filter belongs to the Plugins tab; elsewhere it is dropped.
  const has = kind === 'plugin' ? contentFilter(p.get('has')) : '';
  // A link names its view; otherwise the visitor's last choice.
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(VIEW_KEY);
  } catch {}
  const view: View = (p.get('view') ?? stored) === 'table' ? 'table' : 'cards';
  const size = pageSizeFor(view);
  // A link without a view was made in the cards view, so its page counts cards. Opened in
  // the table, it lands on the table page that holds that card page's first item.
  const linkSize = p.has('view') ? size : PAGE_SIZE;
  const offset = Math.floor(((page - 1) * linkSize) / size) * size;
  return { kit: kind === 'skill' && p.get('kit') === '1', q: (p.get('q') ?? '').slice(0, 200), kind, sort, tag, has, view, offset: Math.min(offset, Math.floor(MAX_OFFSET / size) * size) };
}

/**
 * `snapshot` is the unfiltered first page as the build fetched it: the static HTML paints it
 * at once, and the browser replaces it with a fresh copy when the API answers.
 */
export function IndexBrowser({ snapshot }: { snapshot: IndexSnapshot | null }) {
  const [ready, setReady] = useState(false);
  const [kit, setKit] = useState(false);
  const [kitAvailable, setKitAvailable] = useState(false);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<'' | ItemKind>('');
  const [tag, setTag] = useState('');
  const [has, setHas] = useState<'' | ContentFilter>('');
  // Null until the API answers; an API without content filters never does, so none are offered.
  const [contents, setContents] = useState<ContentCounts | null>(null);
  const [sort, setSort] = useState<SortKey>('popular');
  const [view, setView] = useState<View>('cards');
  const pageSize = pageSizeFor(view);
  const [topics, setTopics] = useState<TopicCount[]>(snapshot?.topics ?? []);
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<State>(snapshot ? { status: 'ready', items: snapshot.items, total: snapshot.total } : { status: 'loading' });
  // True while a new page loads over the one shown: the old cards stay, dimmed, so the grid does not jump.
  const [pending, setPending] = useState(false);
  const [counts, setCounts] = useState<Record<string, number>>(snapshot?.stats?.counts ?? {});
  const [updatedAt, setUpdatedAt] = useState<string | null>(snapshot?.stats?.updatedAt ?? null);
  const input = useRef<HTMLInputElement>(null);
  const shown = useRef<string | null>(snapshot ? '' : null);

  // A link can turn on a filter that sits past the edge of its row on a phone.
  useEffect(() => {
    for (const row of document.querySelectorAll('[data-phone-row]')) {
      const on = row.querySelector('[aria-pressed="true"], [aria-selected="true"]')?.getBoundingClientRect();
      const edge = row.getBoundingClientRect();
      if (on && (on.left < edge.left || on.right > edge.right)) row.scrollLeft += on.left - edge.left - 24;
    }
  }, [tag, kind, kit, kitAvailable, topics]);

  useEffect(() => {
    const initial = readUrl();
    setQuery(initial.q);
    setSearch(initial.q);
    setKind(initial.kind);
    setKit(initial.kit);
    setSort(initial.sort);
    setTag(initial.tag);
    setHas(initial.has);
    setView(initial.view);
    setOffset(initial.offset);
    // The snapshot is the unfiltered first page: a filtered link shows placeholders, not it.
    if (initial.q || initial.kind || initial.tag || initial.has || initial.sort !== 'popular' || initial.offset) setState({ status: 'loading' });
    setReady(true);
  }, []);

  // Per-kind totals and the last update, once.
  useEffect(() => {
    const controller = new AbortController();
    getStats(controller.signal).then((s) => {
      if (!s || controller.signal.aborted) return;
      setCounts(s.counts);
      setUpdatedAt(s.updatedAt);
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    getTags(kind || undefined, controller.signal).then((t) => {
      if (t && !controller.signal.aborted) setTopics(t);
    });
    return () => controller.abort();
  }, [kind, ready]);

  useEffect(() => {
    if (!ready || kind !== 'plugin') return;
    const controller = new AbortController();
    getContentCounts(controller.signal).then((c) => {
      if (controller.signal.aborted) return;
      setContents(c === 'unsupported' ? null : c);
      // An API that ignores the filter would answer with every plugin. A failure keeps the filter.
      if (c === 'unsupported') setHas('');
    });
    return () => controller.abort();
  }, [kind, ready]);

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
    if (kit) p.set('kit', '1');
    if (tag) p.set('tag', tag);
    if (has) p.set('has', has);
    if (sort !== 'popular') p.set('sort', sort);
    if (offset) p.set('page', String(offset / pageSize + 1));
    if (view === 'table') p.set('view', 'table');
    const qs = p.toString();
    window.history.replaceState(null, '', qs ? `?${qs}` : window.location.pathname);

    const controller = new AbortController();
    // Same view as the cards on screen (the snapshot, or a retry): refresh them quietly.
    // A different view dims the old cards, or shows placeholders when there are none.
    if (shown.current !== qs) {
      setState((s) => (s.status === 'ready' ? s : { status: 'loading' }));
      setPending(true);
    }
    searchItems({ kit: true, q: search || undefined, kind: kind || undefined, tag: tag || undefined, contains: has || undefined, sort, offset: kit ? 0 : offset, limit: kit ? CANDIDATES : pageSize }, controller.signal)
      .then((body) => {
        if (controller.signal.aborted) return;
        setKitAvailable(body.kitMetadata === true);
        if (kit && !body.kitMetadata) {
          setKit(false);
          setOffset(0);
          return;
        }
        const items = kit ? readySkills(body.items) : body.items;
        if (kit && offset && offset >= items.length) {
          setOffset(0);
          return;
        }
        shown.current = qs;
        setState({ status: 'ready', items: kit ? items.slice(offset, offset + pageSize) : items, total: kit ? items.length : body.total });
        setPending(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        // A failed refresh of the cards already on screen (the snapshot) keeps them.
        if (shown.current === qs) {
          setPending(false);
          return;
        }
        shown.current = null;
        setState({ status: 'error' });
        setPending(false);
      });
    return () => controller.abort();
  }, [search, kit, kind, tag, has, sort, offset, pageSize, view, attempt, ready]);

  const chooseView = (next: View) => {
    if (next === view) return;
    try {
      window.localStorage.setItem(VIEW_KEY, next);
    } catch {}
    // Keep the first item on screen within the new page size.
    setOffset(Math.floor(offset / pageSizeFor(next)) * pageSizeFor(next));
    setView(next);
  };

  // Rendered after mount only: the static HTML would carry the build's "ago".
  const ago = ready ? timeAgo(updatedAt) : null;
  const pageButton = `cursor-pointer rounded-xl px-5 py-2.5 text-sm text-fd-foreground transition-colors disabled:cursor-default disabled:opacity-40 ${focusRing}`;
  const filtered = Boolean(search || tag || has || kit);

  return (
    <div>
      <header className="mb-5 flex flex-wrap items-end justify-between gap-4 sm:mb-10 sm:gap-8">
        <div className="min-w-0 flex-[1_1_420px]">
          <h1 className="font-display mb-3 text-4xl font-bold tracking-tight text-fd-foreground sm:text-5xl">Marketplace</h1>
          <p className="text-lg text-fd-muted-foreground">
            Plugins, skills and MCP servers from across the ecosystem.
            {ago && (
              <span title={new Date(updatedAt!).toLocaleString()}> Updated {ago}.</span>
            )}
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
            placeholder="Search plugins, skills, MCP servers…"
            aria-label="Search the marketplace"
            className="min-w-0 flex-1 bg-transparent py-2 text-base text-fd-foreground outline-none placeholder:text-fd-muted-foreground"
          />
          <kbd className="hidden rounded-lg px-2 py-1 font-mono text-xs text-fd-muted-foreground sm:block" style={{ background: 'var(--bg-elevated)' }}>
            ⌘K
          </kbd>
        </div>
      </header>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-8 gap-y-3 sm:mb-6 sm:gap-y-4">
        <div role="tablist" aria-label="Kind" data-phone-row className={`flex gap-x-5 gap-y-3 sm:gap-x-8 ${PHONE_ROW}`}>
          {KINDS.map((k) => {
            const active = !kit && kind === k.value;
            const n = counts[k.value];
            return (
              <button
                key={k.value}
                type="button"
                role="tab"
                aria-selected={active}
                title={!active && typeof n === 'number' ? `${n.toLocaleString()} ${n === 1 ? 'item' : 'items'}` : undefined}
                className={`shrink-0 cursor-pointer whitespace-nowrap pb-2 text-base sm:text-lg transition-colors ${focusRing} ${
                  active ? 'font-semibold text-fd-foreground shadow-[inset_0_-2px_0_var(--accent-text)]' : 'text-fd-muted-foreground hover:text-fd-foreground'
                }`}
                onClick={() => {
                  setKit(false);
                  setKind(k.value);
                  setHas('');
                  setOffset(0);
                }}
              >
                {k.label}
                {/* Like the topic chips: the count shows only on the selected tab. */}
                {active && typeof n === 'number' && (
                  <span className="ml-2 text-[13px] font-normal text-fd-muted-foreground opacity-75">{n.toLocaleString()}</span>
                )}
              </button>
            );
          })}
          {(kitAvailable || kit) && (
            <button type="button" role="tab" aria-selected={kit}
              onClick={() => { setKit(true); setKind('skill'); setHas(''); setOffset(0); }}
              className={`shrink-0 cursor-pointer whitespace-nowrap pb-2 text-base sm:text-lg ${focusRing} ${kit ? 'font-semibold text-fd-foreground shadow-[inset_0_-2px_0_var(--accent-text)]' : 'text-fd-muted-foreground hover:text-fd-foreground'}`}>
              Ready to add
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-1 gap-y-3 max-sm:w-full max-sm:justify-between sm:gap-x-6">
        <div role="group" aria-label="Sort" className="flex flex-wrap gap-x-2.5 gap-y-2 text-[13px] sm:gap-x-5 sm:text-[15px]">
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
        <ViewToggle view={view} onChange={chooseView} />
        </div>
      </div>

      {kit && (
        <p className="mb-5 text-sm text-fd-muted-foreground">
          Skills with a signed version the kit command can use. We check the first {CANDIDATES} matches and show one per repository before repeats. Review each skill before installing.{' '}
          <button type="button" onClick={() => { setKit(false); setOffset(0); }} className={`cursor-pointer underline ${focusRing}`}>Browse all matching skills</button>
        </p>
      )}
      {kind === 'plugin' && contents && (
        <div role="group" aria-label="Contains" className="mb-4 flex flex-wrap items-center gap-2">
          <span className="mr-1 text-sm text-fd-muted-foreground">Contains</span>
          {CONTENT_FILTERS.map((f) => {
            const active = has === f;
            return (
              <button
                key={f}
                type="button"
                aria-pressed={active}
                className={`inline-flex h-9 cursor-pointer items-center gap-2 rounded-xl px-4 text-sm transition-colors ${focusRing} ${
                  active ? 'bg-[var(--bg-elevated)] font-semibold text-fd-foreground' : 'bg-[var(--bg-surface)] text-fd-muted-foreground hover:text-fd-foreground'
                }`}
                onClick={() => {
                  setHas(active ? '' : f);
                  setOffset(0);
                }}
              >
                {CONTENT_LABEL[f]}
                <span className="text-[13px] font-normal opacity-75">{contents.counts[f].toLocaleString()}</span>
              </button>
            );
          })}
          {has && contents.unchecked > 0 && (
            <span className="w-full text-[13px] text-fd-muted-foreground">
              {contents.unchecked.toLocaleString()} {contents.unchecked === 1 ? 'plugin has' : 'plugins have'} not been checked yet and {contents.unchecked === 1 ? 'is' : 'are'} not included.
            </span>
          )}
        </div>
      )}

      {topics.length > 0 ? (
        <div role="group" aria-label="Topic" data-phone-row className={`flex gap-2 max-sm:mb-4 sm:mb-10 ${PHONE_ROW}`}>
          {byFamily(topics).map((t) => {
            const active = tag === t.tag;
            const count = t.count.toLocaleString();
            const hue = topicColor(t.tag);
            return (
              <button
                key={t.tag}
                type="button"
                aria-pressed={active}
                title={active ? undefined : `${count} ${t.count === 1 ? 'item' : 'items'}`}
                className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-full px-4 text-sm transition-[background-color] ${focusRing} ${
                  active ? 'font-medium' : 'bg-[color-mix(in_oklch,var(--chip)_10%,transparent)] hover:bg-[color-mix(in_oklch,var(--chip)_18%,transparent)]'
                }`}
                style={
                  {
                    '--chip': hue,
                    color: hue,
                    ...(active ? { background: `color-mix(in oklch, ${hue} 26%, transparent)` } : {}),
                  } as React.CSSProperties
                }
                onClick={() => {
                  setTag(active ? '' : t.tag);
                  setOffset(0);
                }}
              >
                {topicLabel(t.tag)}
                {active && <span className="text-[13px] font-normal opacity-75">{count}</span>}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="mb-4" />
      )}

      <div className="min-h-[24rem]" aria-live="polite" aria-busy={pending || state.status === 'loading'}>
        {state.status === 'loading' && view === 'table' && (
          <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--bg-surface)' }} aria-label="Loading">
            {Array.from({ length: 10 }, (_, i) => (
              <div key={i} className="flex h-[68px] items-center gap-4 px-5">
                <div className="size-9 animate-pulse rounded-[24%]" style={{ background: 'var(--bg-elevated)' }} />
                <div className="h-3 w-1/3 animate-pulse rounded" style={{ background: 'var(--bg-elevated)' }} />
              </div>
            ))}
          </div>
        )}

        {state.status === 'loading' && view === 'cards' && (
          <ul className="grid list-none grid-cols-1 gap-5 p-0 sm:grid-cols-2 lg:grid-cols-3" aria-label="Loading">
            {Array.from({ length: 6 }, (_, i) => (
              <li key={i} className="overflow-hidden rounded-2xl" style={{ background: 'var(--bg-surface)' }}>
                <div className="aspect-[40/21] animate-pulse" style={{ background: 'var(--bg-elevated)' }} />
                <div className="h-[232px]" />
              </li>
            ))}
          </ul>
        )}

        {state.status === 'error' && (
          <div className="rounded-2xl px-6 py-16 text-center" style={{ background: 'var(--bg-surface)' }}>
            <p className="mb-4 text-fd-muted-foreground">The index is not responding.</p>
            <button type="button" className={pageButton} style={{ background: 'var(--bg-elevated)' }} onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          </div>
        )}

        {state.status === 'ready' && (
          <div className={`transition-opacity ${pending ? 'opacity-50' : ''}`}>
            {state.items.length === 0 ? (
              <div className="rounded-2xl px-6 py-16 text-center" style={{ background: 'var(--bg-surface)' }}>
                <p className="mb-4 text-fd-muted-foreground">
                  {kit ? `No skills in the first ${CANDIDATES} matches are ready to add.` : search ? `Nothing matches “${search}”${tag ? ` in ${topicLabel(tag)}` : ''}.` : 'Nothing matches.'}
                </p>
                {filtered && (
                  <button
                    type="button"
                    className={pageButton}
                    style={{ background: 'var(--bg-elevated)' }}
                    onClick={() => {
                      setKit(false);
                      setQuery('');
                      setSearch('');
                      setTag('');
                      setHas('');
                      setOffset(0);
                    }}
                  >
                    Clear search and filters
                  </button>
                )}
              </div>
            ) : view === 'table' ? (
              <IndexTable items={state.items} />
            ) : (
              <ul className="grid list-none grid-cols-1 gap-5 p-0 sm:grid-cols-2 lg:grid-cols-3">
                {state.items.map((item) => (
                  <li key={item.id}>
                    <IndexCard item={item} />
                  </li>
                ))}
              </ul>
            )}
            {state.total > pageSize && (
              <div className="mt-10 flex items-center justify-center gap-3">
                <button
                  type="button"
                  className={pageButton}
                  style={{ background: 'var(--bg-surface)' }}
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - pageSize))}
                >
                  Previous
                </button>
                <span className="text-sm text-fd-muted-foreground">
                  Page {offset / pageSize + 1} of {Math.min(Math.ceil(state.total / pageSize), Math.floor(MAX_OFFSET / pageSize) + 1).toLocaleString()}
                </span>
                <button
                  type="button"
                  className={pageButton}
                  style={{ background: 'var(--bg-surface)' }}
                  disabled={offset + pageSize >= state.total || offset + pageSize > MAX_OFFSET}
                  onClick={() => setOffset(offset + pageSize)}
                >
                  Next
                </button>
              </div>
            )}
          </div>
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

/** The colour an item's cover and labels are tinted with: its first topic's, else its kind's. */
export const itemHue = (item: IndexItem) => (item.tags?.[0] ? topicColor(item.tags[0]) : (KIND_COLOR[item.kind] ?? 'var(--accent-text)'));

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

// Detail links skip prefetch: the item page is one static shell that loads its data in the
// browser, so prefetching 24 of them per page fetched nothing useful.
function KitStatus({ item }: { item: IndexItem }) {
  // The add command takes skills. Plugins and MCP servers install from their own page, so a card
  // that only says the command cannot take them reads as if they could not be installed.
  if (item.kind !== 'skill') return null;
  const reason = kitReason(item);
  if (reason === undefined) return null;
  return <span className={reason ? 'text-xs text-fd-muted-foreground' : 'text-xs font-medium text-fd-foreground'}>{reason ?? 'Ready to add'}</span>;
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
            <SelectButton item={item} className="hover:text-fd-foreground" />
            <Link href={detailHref(item.id)} prefetch={false} className={`no-underline text-fd-muted-foreground hover:text-fd-foreground ${focusRing}`}>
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
      <Link href={detailHref(item.id)} prefetch={false} className={`group flex flex-1 flex-col no-underline hover:bg-white/[0.02] ${focusRing}`}>
        <ItemCover seed={item.id} hue={itemHue(item)} image={item.imageCredit ? coverImageUrl(item.image) : null}>
          <Avatar src={avatarUrl(item.repo)} label={initials(item.name)} className="size-20 text-2xl shadow-[var(--shadow-md)]" />
        </ItemCover>
        <div className="flex flex-1 flex-col gap-3 p-6">
        <div className="flex items-start justify-between gap-3">
          <span className="pt-1 text-[15px]">
            <span className="font-medium" style={{ color: KIND_COLOR[item.kind] }}>{KIND_LABEL[item.kind] ?? item.kind}</span>
            {item.tags?.[0] && (
              <>
                <span className="mx-1.5 text-fd-muted-foreground/50">/</span>
                <span style={{ color: topicColor(item.tags[0]) }}>{topicLabel(item.tags[0])}</span>
              </>
            )}
          </span>
          {stars && (
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-[10px] px-2.5 py-1.5 text-sm font-medium text-fd-foreground" style={{ background: 'var(--bg-elevated)' }}>
              <Star />
              {stars}
              {sharesRepoStars(item.id) && <span className="font-normal text-fd-muted-foreground">repo</span>}
            </span>
          )}
        </div>
        <h2 className="break-words text-xl font-semibold text-fd-foreground">{item.name}</h2>
        <p className="line-clamp-3 flex-1 break-words text-[15px] leading-relaxed text-fd-muted-foreground">
          {item.description || 'No description.'}
        </p>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-fd-muted-foreground">
          <KitStatus item={item} />
          {item.scanStatus === 'not-scanned' && <span>Not scanned</span>}
          {item.license && <span>{item.license}</span>}
          {marketplaces > 0 && <span>In {marketplaces} {marketplaces === 1 ? 'marketplace' : 'marketplaces'}</span>}
          {item.scanStatus === 'critical' && (
            <span className="inline-flex items-center gap-1 font-medium" style={{ color: 'var(--warning-text)' }}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z" />
                <path d="M12 8v5M12 16.5v.01" />
              </svg>
              Flagged by automated checks
            </span>
          )}
        </div>
        </div>
      </Link>
    </CardShell>
  );
}

function ViewToggle({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  const options: Array<{ value: View; label: string; icon: React.ReactNode }> = [
    {
      value: 'cards',
      label: 'Cards',
      icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
          <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
          <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
          <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
          <rect x="13.5" y="13.5" width="7" height="7" rx="2" />
        </svg>
      ),
    },
    {
      value: 'table',
      label: 'Table',
      icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      ),
    },
  ];
  return (
    <div role="group" aria-label="View" className="flex rounded-xl p-1" style={{ background: 'var(--bg-surface)' }}>
      {options.map((o) => {
        const active = view === o.value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            aria-label={`${o.label} view`}
            title={`${o.label} view`}
            className={`grid size-8 cursor-pointer place-items-center rounded-lg transition-colors ${focusRing} ${
              active ? 'bg-[var(--bg-elevated)] text-fd-foreground' : 'text-fd-muted-foreground hover:text-fd-foreground'
            }`}
            onClick={() => onChange(o.value)}
          >
            {o.icon}
          </button>
        );
      })}
    </div>
  );
}

// One row per item on a shared grid, for scanning many at once. The name links to the
// detail page, which has the install command; the description stays to one line.
function IndexTable({ items }: { items: IndexItem[] }) {
  const head = 'px-4 py-3 text-xs font-medium uppercase tracking-wide text-fd-muted-foreground';
  return (
    <div className="overflow-x-auto rounded-2xl" style={{ background: 'var(--bg-surface)' }}>
      <table className="w-full min-w-[760px] table-fixed border-collapse text-[15px]">
        <thead style={{ background: 'color-mix(in srgb, var(--bg-surface) 70%, var(--bg-base))' }}>
          <tr>
            <th scope="col" className={`${head} pl-5 text-left`}>Name</th>
            <th scope="col" className={`${head} w-[160px] text-left`}>Type</th>
            <th scope="col" className={`${head} w-[110px] text-left`}>Stars</th>
            <th scope="col" className={`${head} w-[120px] text-left max-lg:hidden`}>Updated</th>
            <th scope="col" className={`${head} w-[140px] text-left max-md:hidden`}>Author</th>
            <th scope="col" className={`${head} w-[180px] pr-5`}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <IndexRow key={item.id} item={item} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function IndexRow({ item }: { item: IndexItem }) {
  const gh = repoUrl(item.repo);
  const stars = formatStars(item.stars);
  const owner = item.repo?.split('/')[0];
  const updated = timeAgo(item.lastActivity);
  // The divider sits on the cells: a row's own shadow does not paint in a collapsed table.
  const cell = 'px-4 py-3 align-middle shadow-[inset_0_1px_0_color-mix(in_srgb,var(--color-fd-foreground)_6%,transparent)]';
  return (
    <tr className="transition-colors hover:bg-[color-mix(in_srgb,var(--color-fd-foreground)_3%,transparent)]">
      <td className={`${cell} pl-5`}>
        <Link href={detailHref(item.id)} prefetch={false} className={`flex min-w-0 items-center gap-3.5 no-underline ${focusRing} rounded-lg`}>
          <Avatar src={avatarUrl(item.repo)} label={initials(item.name)} className="size-9 text-xs" />
          <span className="min-w-0">
            <span className="flex items-center gap-2">
              <span className="truncate font-semibold text-fd-foreground">{item.name}</span>
              {item.scanStatus === 'critical' && (
                <span className="shrink-0 text-xs font-medium" style={{ color: 'var(--warning-text)' }} title="Flagged by automated checks">
                  Flagged
                </span>
              )}
            </span>
            <span className="block truncate text-sm text-fd-muted-foreground">{item.description || 'No description.'}</span>
            {item.scanStatus === 'not-scanned' && <span className="mr-3 text-xs text-fd-muted-foreground">Not scanned</span>}
            <KitStatus item={item} />
          </span>
        </Link>
      </td>
      <td className={`${cell} whitespace-nowrap text-sm`}>
        <span className="font-medium" style={{ color: KIND_COLOR[item.kind] }}>{KIND_LABEL[item.kind] ?? item.kind}</span>
        {item.tags?.[0] && (
          <>
            <span className="mx-1.5 text-fd-muted-foreground/50">/</span>
            <span style={{ color: topicColor(item.tags[0]) }}>{topicLabel(item.tags[0])}</span>
          </>
        )}
      </td>
      <td className={`${cell} whitespace-nowrap tabular-nums text-fd-foreground`}>
        {stars ? (
          <span className="inline-flex items-center gap-1.5" title={sharesRepoStars(item.id) ? 'Stars of the repository it lives in' : undefined}>
            <Star />
            {stars}
            {sharesRepoStars(item.id) && <span className="text-xs text-fd-muted-foreground">repo</span>}
          </span>
        ) : (
          <span className="text-fd-muted-foreground">–</span>
        )}
      </td>
      <td className={`${cell} whitespace-nowrap text-sm text-fd-muted-foreground max-lg:hidden`}>{updated ?? '–'}</td>
      <td className={`${cell} truncate text-sm text-fd-muted-foreground max-md:hidden`}>{owner ?? 'MCP Registry'}</td>
      <td className={`${cell} whitespace-nowrap pr-5 text-sm text-fd-muted-foreground`}>
        <span className="flex justify-end gap-4">
          <SelectButton item={item} className="hover:text-fd-foreground" />
          {gh && (
            <a href={gh} target="_blank" rel="noreferrer nofollow" className={`no-underline text-fd-muted-foreground hover:text-fd-foreground ${focusRing}`} aria-label={`${item.name} on GitHub`}>
              GitHub ↗
            </a>
          )}
        </span>
      </td>
    </tr>
  );
}
