// Read-only client for the crawled index (packages/index-service). Everything it returns is
// third-party text: render it as text, never as HTML, and link only to GitHub.
import { isCommit, isRepo, marketplaceNameFor, mcpInstall, pathFromId, pluginInstall, skillInstall } from './install';
import type { InstallPlan } from './install';

export const API_URL = process.env.NEXT_PUBLIC_INDEX_API_URL ?? 'https://index-api-4w223y4jzq-uc.a.run.app';
const REGISTRY_URL = 'https://registry.modelcontextprotocol.io';
export const PAGE_SIZE = 24;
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
  license?: string;
  excerpt?: string;
}

export interface IndexDetail {
  item: IndexItem;
  current: { digest: string; commit?: string; files: number; installedDigest: string } | null;
  blocked: boolean;
  signed: boolean;
  latest: { record: { signedAt?: string }; signature: string; keyId: string } | null;
  scan: { findings: Array<{ category: string }> } | null;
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

export function searchItems(params: { q?: string; kind?: string; offset: number }, signal?: AbortSignal) {
  const qs = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(params.offset) });
  if (params.q) qs.set('q', params.q);
  if (params.kind) qs.set('kind', params.kind);
  return getJson<{ items: IndexItem[]; total: number }>(`${API_URL}/api/v1/items?${qs}`, signal);
}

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
 * Works out the install command for an item, or null when it cannot be built safely.
 * Plugins: the item's own repo marketplace at the indexed commit, then up to three
 * marketplaces that list it. Skills: a copy at the indexed commit. MCP servers: the
 * MCP Registry entry.
 */
export async function installPlan(detail: IndexDetail, signal?: AbortSignal): Promise<InstallPlan | null> {
  const { item, current } = detail;
  const commit = current?.commit;
  if (item.kind === 'plugin' && isRepo(item.repo)) {
    const candidates: Array<[string, string]> = [[item.repo, isCommit(commit) ? commit : 'HEAD']];
    for (const repo of listedBy(item).slice(0, 3)) candidates.push([repo, 'HEAD']);
    for (const [repo, ref] of candidates) {
      const name = marketplaceNameFor(await readMarketplace(repo, ref, signal), item.name);
      if (name) return pluginInstall(item.name, repo, name);
    }
    return null;
  }
  if (item.kind === 'skill' && isRepo(item.repo) && isCommit(commit)) {
    const path = pathFromId(item.id, item.repo);
    if (path === null) return null;
    const folder = path.split('/').pop() || item.repo.split('/')[1]!;
    return skillInstall(folder, item.repo, path, commit);
  }
  if (item.kind === 'mcp-server' && item.id.startsWith('mcp:')) {
    try {
      const body = await getJson<{ server?: unknown }>(
        `${REGISTRY_URL}/v0/servers/${encodeURIComponent(item.id.slice(4))}/versions/latest`,
        signal,
      );
      return mcpInstall(body.server);
    } catch {
      return null;
    }
  }
  return null;
}
