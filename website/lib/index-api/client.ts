// Read-only client for the crawled index (packages/index-service). Everything it returns is
// third-party text: render it as text, never as HTML, and link only to GitHub.
import { isCommit, isRepo, marketplaceNameFor, mcpSpec, pathFromId, pluginSpec, skillSpec, specFromIndex } from './install';
import type { InstallSpec } from './install';
import { buildKit } from './kit';
import { readContentCounts } from './contents';
import type { ContentCounts } from './contents';

export const API_URL = process.env.NEXT_PUBLIC_INDEX_API_URL ?? 'https://index-api-4w223y4jzq-uc.a.run.app';
const REGISTRY_URL = 'https://registry.modelcontextprotocol.io';
export const PAGE_SIZE = 24;
/** Rows per page in the table view: a multiple of PAGE_SIZE, so an offset fits either view. */
export const TABLE_PAGE_SIZE = 48;
export const MAX_OFFSET = 10_000;

export type ItemKind = 'plugin' | 'skill' | 'workflow' | 'mcp-server';

export interface IndexItem {
  id: string;
  kind: ItemKind;
  name: string;
  description: string;
  repo?: string;
  sources: string[];
  sourcesTotal?: number;
  stars?: number;
  firstSeen: string;
  lastActivity?: string;
  license?: string;
  excerpt?: string;
  /** Our copy of a picture from the repo's README, and who it is from. Absent from API versions before covers. */
  image?: string;
  imageCredit?: { repo: string; license: string; licenseUrl: string };
  /** Topic tags. Absent from API versions before the tags migration. */
  tags?: string[];
  scanStatus?: ScanStatus;
  kit?: { blocked: boolean; record: NonNullable<IndexDetail['latest']>['record'] | null };
}

export type ScanStatus = 'no-findings' | 'warnings' | 'critical' | 'not-scanned';

export interface ScanFinding {
  severity: string;
  category: string;
  message: string;
  file_path?: string;
  line_number?: number;
  recommendation?: string;
}

export interface ScanView {
  label: string;
  status: ScanStatus;
  criticalCount: number;
  warningCount: number;
  scannedFiles: number;
  totalFiles: number;
  findings: ScanFinding[];
  findingsTruncated?: true;
}

export type SortKey = 'popular' | 'new' | 'recent';

type Access = 'found' | 'none-found' | 'unknown';

export interface ItemFacts {
  context: { startTokens: number | null; useTokens: number | null; mcp: boolean };
  access: { shell: Access; network: Access; files: Access; env: Access; envNames: string[] };
  /** Absent or null for a version scanned before contents were recorded. Read with `inside`. */
  contents?: unknown;
}

export interface IndexDetail {
  item: IndexItem;
  /** Validated install facts, or null. Absent from API versions before the tags migration. */
  install?: unknown;
  current: { digest: string; commit?: string; files: number; installedDigest: string } | null;
  blocked: boolean;
  signed: boolean;
  latest: {
    record: { signedAt?: string; itemId?: string; kind?: string; repo?: string; path?: string; commit?: string; digest?: string };
    signature: string;
    keyId: string;
  } | null;
  scan: ScanView | null;
  /** Why the item has no version to scan. Absent from older API versions. */
  skipped?: 'too-large' | 'link' | 'no-package' | null;
  /** Context cost and access. Null or absent for a version scanned before they were recorded. */
  facts?: ItemFacts | null;
}

export interface IndexVersion {
  digest: string;
  commit?: string;
  files: number;
  indexedAt: string;
  current: boolean;
  blocked: boolean;
}

export const KIND_LABEL: Record<ItemKind, string> = {
  plugin: 'Plugin',
  skill: 'Skill',
  workflow: 'Workflow',
  'mcp-server': 'MCP server',
};

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}

export function searchItems(
  params: { kit?: boolean; q?: string; kind?: string; tag?: string; contains?: string; sort?: SortKey; offset: number; limit?: number },
  signal?: AbortSignal,
) {
  const qs = new URLSearchParams({ limit: String(params.limit ?? PAGE_SIZE), offset: String(params.offset) });
  if (params.kit) qs.set('kit', '1');
  if (params.q) qs.set('q', params.q);
  if (params.kind) qs.set('kind', params.kind);
  if (params.tag) qs.set('tag', params.tag);
  if (params.contains) qs.set('contains', params.contains);
  if (params.sort && params.sort !== 'popular') qs.set('sort', params.sort);
  return getJson<{ items: IndexItem[]; total: number; kitMetadata?: boolean }>(`${API_URL}/api/v1/items?${qs}`, signal);
}

export type TopicCount = { tag: string; count: number };

/** Per-tag counts, or null when the API does not answer. */
export async function getTags(kind: string | undefined, signal?: AbortSignal): Promise<TopicCount[] | null> {
  const qs = kind ? `?kind=${encodeURIComponent(kind)}` : '';
  try {
    const body = await getJson<{ tags?: unknown }>(`${API_URL}/api/v1/tags${qs}`, signal);
    if (!Array.isArray(body.tags)) return null;
    return body.tags.filter(
      (t): t is TopicCount => typeof t?.tag === 'string' && /^[a-z][a-z-]{0,30}$/.test(t.tag) && typeof t?.count === 'number',
    );
  } catch {
    return null;
  }
}

/**
 * Plugin counts per content filter. 'unsupported' from an API that predates them (which would
 * also ignore the filter); null when it does not answer.
 */
export async function getContentCounts(signal?: AbortSignal): Promise<ContentCounts | 'unsupported' | null> {
  try {
    return readContentCounts(await getJson<unknown>(`${API_URL}/api/v1/contents`, signal));
  } catch (error) {
    return error instanceof Error && error.message === '404' ? 'unsupported' : null;
  }
}

export interface IndexStats {
  /** Active items per kind; '' is all of them. */
  counts: Record<string, number>;
  /** When the index last changed (newest crawl event), or null. */
  updatedAt: string | null;
}

/** Kind totals and the last update in one call, or null when the API does not answer. */
export async function getStats(signal?: AbortSignal): Promise<IndexStats | null> {
  try {
    const body = await getJson<{ total?: unknown; kinds?: unknown; updatedAt?: unknown }>(`${API_URL}/api/v1/stats`, signal);
    const counts: Record<string, number> = {};
    if (typeof body.total === 'number') counts[''] = body.total;
    if (body.kinds && typeof body.kinds === 'object') {
      for (const [k, n] of Object.entries(body.kinds as Record<string, unknown>)) {
        if (k in KIND_LABEL && typeof n === 'number') counts[k] = n;
      }
    }
    const at = typeof body.updatedAt === 'string' && !Number.isNaN(Date.parse(body.updatedAt)) ? body.updatedAt : null;
    return { counts, updatedAt: at };
  } catch {
    return null;
  }
}

/** The unfiltered first page, as the build saw it. Painted before the API answers. */
export interface IndexSnapshot {
  items: IndexItem[];
  total: number;
  topics: TopicCount[];
  stats: IndexStats | null;
}

/**
 * Fetches the snapshot at build time. Null on any failure or after `timeoutMs`: the page then
 * loads everything in the browser, as before.
 */
export async function loadSnapshot(timeoutMs = 15_000): Promise<IndexSnapshot | null> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const [page, topics, stats] = await Promise.all([searchItems({ offset: 0 }, signal), getTags(undefined, signal), getStats(signal)]);
    if (!Array.isArray(page.items) || typeof page.total !== 'number') return null;
    return { items: page.items, total: page.total, topics: topics ?? [], stats };
  } catch {
    return null;
  }
}

/** "3 hours ago" style, or null for a missing or future-skewed time beyond a minute. */
export function timeAgo(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const ms = now - Date.parse(iso);
  if (Number.isNaN(ms) || ms < -60_000) return null;
  const min = Math.floor(Math.max(ms, 0) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} ${min === 1 ? 'minute' : 'minutes'} ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
  const d = Math.floor(h / 24);
  return `${d} ${d === 1 ? 'day' : 'days'} ago`;
}

const TOPIC_LABELS: Record<string, string> = {
  'code-review': 'Code review',
  devops: 'DevOps',
  docs: 'Docs',
};

/** Topic families, in display order. Each has a hue (--topic-<family> in site-overrides.css). */
export const TOPIC_FAMILIES = ['interface', 'code', 'infra', 'data', 'trust', 'work'] as const;
export type TopicFamily = (typeof TOPIC_FAMILIES)[number];

const TOPIC_FAMILY: Record<string, TopicFamily> = {
  frontend: 'interface',
  design: 'interface',
  mobile: 'interface',
  git: 'code',
  'code-review': 'code',
  testing: 'code',
  devops: 'infra',
  browser: 'infra',
  data: 'data',
  databases: 'data',
  memory: 'data',
  security: 'trust',
  payments: 'trust',
  productivity: 'work',
  docs: 'work',
};

/** The topic's family hue as a CSS color; a topic with no family is muted. */
export const topicColor = (tag: string) => {
  const family = TOPIC_FAMILY[tag];
  return family ? `var(--topic-${family})` : 'var(--color-fd-muted-foreground)';
};

/** Topics grouped by family in TOPIC_FAMILIES order, keeping the given order within a family. */
export function byFamily<T extends { tag: string }>(topics: T[]): T[] {
  const rank = (tag: string) => {
    const family = TOPIC_FAMILY[tag];
    return family ? TOPIC_FAMILIES.indexOf(family) : TOPIC_FAMILIES.length;
  };
  return topics.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t.tag) - rank(b.t.tag) || a.i - b.i).map((x) => x.t);
}

export const topicLabel = (tag: string) => TOPIC_LABELS[tag] ?? tag.charAt(0).toUpperCase() + tag.slice(1).replace(/-/g, ' ');

export const getItem = (id: string, signal?: AbortSignal) =>
  getJson<IndexDetail>(`${API_URL}/api/v1/items/${encodeURIComponent(id)}`, signal);

export const getVersions = (id: string, signal?: AbortSignal) =>
  getJson<{ versions: IndexVersion[] }>(`${API_URL}/api/v1/items/${encodeURIComponent(id)}/versions`, signal);

export const repoUrl = (repo?: string) => (isRepo(repo) ? `https://github.com/${repo}` : null);

/** `listed-by:gh:<owner>/<repo>` sources, as repos. */
export const listedBy = (item: IndexItem) =>
  item.sources.filter((s) => s.startsWith('listed-by:gh:')).map((s) => s.slice('listed-by:gh:'.length)).filter(isRepo);

export const detailHref = (id: string) => `/marketplace/item?id=${encodeURIComponent(id)}`;

async function readMarketplace(repo: string, ref: string, signal?: AbortSignal): Promise<unknown> {
  try {
    return await getJson<unknown>(`https://raw.githubusercontent.com/${repo}/${ref}/.claude-plugin/marketplace.json`, signal);
  } catch {
    return null;
  }
}

/**
 * Works out the install facts for an item, or null when they cannot be trusted.
 * Plugins: the item's own repo marketplace at the indexed commit, then up to three
 * marketplaces that list it. Skills: a copy at the indexed commit. MCP servers: the
 * MCP Registry entry.
 */
export async function installSpec(detail: IndexDetail, signal?: AbortSignal): Promise<InstallSpec | null> {
  const { item, current } = detail;
  const commit = current?.commit;
  const fromIndex = specFromIndex(detail.install, item.id);
  if (fromIndex) return fromIndex;
  if (item.kind === 'plugin' && isRepo(item.repo)) {
    const candidates: Array<[string, string]> = [[item.repo, isCommit(commit) ? commit : 'HEAD']];
    for (const repo of listedBy(item).slice(0, 3)) candidates.push([repo, 'HEAD']);
    const path = pathFromId(item.id, item.repo);
    if (path === null) return null;
    for (const [repo, ref] of candidates) {
      const name = marketplaceNameFor(await readMarketplace(repo, ref, signal), item.name, repo, { repo: item.repo, path });
      if (name) return pluginSpec(item.name, repo, name);
    }
    return null;
  }
  if (item.kind === 'skill' && isRepo(item.repo) && isCommit(commit)) {
    const path = pathFromId(item.id, item.repo);
    if (path === null) return null;
    const folder = path.split('/').pop() || item.repo.split('/')[1]!;
    const spec = skillSpec(folder, item.repo, path, commit);
    if (spec?.kind !== 'skill') return null;
    // Only a signed version can go to `harness-kit add`; buildKit holds that rule.
    const signed = buildKit([{ id: item.id, detail }]).items[0];
    return signed ? { ...spec, kitRef: signed.ref, kitName: signed.name } : spec;
  }
  if (item.kind === 'mcp-server' && item.id.startsWith('mcp:')) {
    try {
      const body = await getJson<{ server?: unknown }>(
        `${REGISTRY_URL}/v0/servers/${encodeURIComponent(item.id.slice(4))}/versions/latest`,
        signal,
      );
      return mcpSpec(body.server);
    } catch {
      return null;
    }
  }
  return null;
}
