'use client';

import { useEffect, useState } from 'react';

// The crawled, scanned and signed index (packages/index-service). This page only lists it:
// every field is third-party text, so it renders as text and links only to GitHub.
// Scan labels stay off this page: the scanner marks ordinary code (a test reading TOKEN) as
// critical, and printing that beside a named repository would be a false claim about it.
const API_URL = process.env.NEXT_PUBLIC_INDEX_API_URL ?? 'https://index-api-4w223y4jzq-uc.a.run.app';
const PAGE_SIZE = 24;
const MAX_OFFSET = 10_000;

interface IndexItem {
  id: string;
  kind: string;
  name: string;
  description?: string;
  repo?: string;
  stars?: number;
  license?: string;
}

const KINDS = [
  { value: '', label: 'All' },
  { value: 'plugin', label: 'Plugins' },
  { value: 'skill', label: 'Skills' },
  { value: 'workflow', label: 'Workflows' },
  { value: 'mcp-server', label: 'MCP servers' },
];

type State =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; items: IndexItem[]; total: number };

const repoUrl = (repo?: string) =>
  repo && /^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}` : null;

const focusRing = 'outline-none focus-visible:ring-2 focus-visible:ring-fd-primary/40';

export function IndexBrowser() {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('');
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
    if (search) params.set('q', search);
    if (kind) params.set('kind', kind);
    setState({ status: 'loading' });
    fetch(`${API_URL}/api/v1/items?${params}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { items: IndexItem[]; total: number };
        setState({ status: 'ready', items: body.items, total: body.total });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: 'error' });
      });
    return () => controller.abort();
  }, [search, kind, offset, attempt]);

  const chip = (active: boolean) =>
    `cursor-pointer rounded-full px-3 py-1 text-sm transition-colors ${focusRing} ${
      active
        ? 'bg-fd-primary/15 text-fd-foreground'
        : 'bg-fd-card/60 text-fd-muted-foreground hover:bg-fd-card hover:text-fd-foreground'
    }`;
  const pageButton = `cursor-pointer rounded-full bg-fd-card/60 px-4 py-2 text-sm text-fd-foreground transition-colors hover:bg-fd-card disabled:cursor-default disabled:opacity-40 ${focusRing}`;

  return (
    <div>
      <input
        type="search"
        value={query}
        maxLength={200}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search by name or description"
        aria-label="Search the index"
        className="mb-4 w-full rounded-xl bg-fd-card/60 px-4 py-2.5 text-base text-fd-foreground outline-none transition-shadow placeholder:text-fd-muted-foreground focus:ring-2 focus:ring-fd-primary/40"
      />
      <div className="mb-6 flex flex-wrap gap-2">
        {KINDS.map((k) => (
          <button
            key={k.value}
            type="button"
            aria-pressed={kind === k.value}
            className={chip(kind === k.value)}
            onClick={() => {
              setKind(k.value);
              setOffset(0);
            }}
          >
            {k.label}
          </button>
        ))}
      </div>

      <div className="min-h-[24rem]" aria-live="polite">
        {state.status === 'loading' && <p className="text-sm text-fd-muted-foreground">Loading…</p>}

        {state.status === 'error' && (
          <div className="rounded-xl bg-fd-card/50 px-6 py-16 text-center">
            <p className="mb-4 text-fd-muted-foreground">The index is not responding.</p>
            <button type="button" className={pageButton} onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          </div>
        )}

        {state.status === 'ready' && (
          <>
            <p className="mb-4 text-sm text-fd-muted-foreground">
              {state.total.toLocaleString()} {state.total === 1 ? 'item' : 'items'}
            </p>
            {state.items.length === 0 ? (
              <div className="rounded-xl bg-fd-card/50 px-6 py-16 text-center">
                <p className="text-fd-muted-foreground">Nothing matches.</p>
              </div>
            ) : (
              <ul className="grid list-none gap-4 p-0 sm:grid-cols-2 lg:grid-cols-3">
                {state.items.map((item) => (
                  <li key={item.id}>
                    <IndexCard item={item} />
                  </li>
                ))}
              </ul>
            )}
            {state.total > PAGE_SIZE && (
              <div className="mt-8 flex items-center justify-center gap-3">
                <button
                  type="button"
                  className={pageButton}
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                >
                  Previous
                </button>
                <span className="text-sm text-fd-muted-foreground">
                  Page {offset / PAGE_SIZE + 1} of {Math.ceil(state.total / PAGE_SIZE).toLocaleString()}
                </span>
                <button
                  type="button"
                  className={pageButton}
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

function IndexCard({ item }: { item: IndexItem }) {
  const href = repoUrl(item.repo);
  const body = (
    <>
      <span className="mb-2.5 self-start rounded-full bg-fd-primary/10 px-2 py-0.5 text-[11px] font-medium text-fd-muted-foreground">
        {item.kind}
      </span>
      <h3 className="mb-1 break-words font-semibold text-fd-foreground">{item.name}</h3>
      <p className="mb-3 line-clamp-3 break-words text-sm leading-relaxed text-fd-muted-foreground">
        {item.description}
      </p>
      <div className="mt-auto flex flex-wrap gap-x-2 text-[11px] text-fd-muted-foreground">
        {item.repo && <span className="break-all font-mono">{item.repo}</span>}
        {typeof item.stars === 'number' && <span>{item.stars.toLocaleString()} stars</span>}
        {item.license && <span>{item.license}</span>}
      </div>
    </>
  );
  const className = 'surface-card flex h-full flex-col rounded-xl p-5 no-underline';
  return href ? (
    <a href={href} target="_blank" rel="noreferrer nofollow" className={`${className} cursor-pointer ${focusRing}`}>
      {body}
    </a>
  ) : (
    <div className={className}>{body}</div>
  );
}
