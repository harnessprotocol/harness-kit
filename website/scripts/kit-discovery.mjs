// Read-only first-page experiment. Usage from website: node scripts/kit-discovery.mjs [query]
// Fetch metadata only. Keep the extra lookups out of the public page's request path.
import { buildKit } from '../lib/index-api/kit.ts';
import { DEFAULT_INDEX_URL, REPORT_USER_AGENT } from '../../scripts/marketplace-report.mjs';

const size = 24;

// One result per repository before the next from any of them, preserving
// rank within each round. No catalog entries are removed.
export function byRepository(items) {
  const seen = new Map();
  const rounds = [];
  for (const item of items) {
    const key = item.detail.latest.record.repo.toLowerCase();
    const round = seen.get(key) ?? 0;
    (rounds[round] ??= []).push(item);
    seen.set(key, round + 1);
  }
  return rounds.flat();
}

export function measure(inputs) {
  const { items, left } = buildKit(inputs);
  const counts = new Map();
  const reasons = {};
  for (const { detail } of items) {
    const repo = detail.latest.record.repo.toLowerCase();
    counts.set(repo, (counts.get(repo) ?? 0) + 1);
  }
  for (const { reason } of left) reasons[reason] = (reasons[reason] ?? 0) + 1;
  return { results: inputs.length, eligible: items.length, eligibleRepos: counts.size,
    mostFromOneRepo: Math.max(0, ...counts.values()), excluded: reasons };
}

async function sample(query) {
  const index = process.env.HARNESS_KIT_INDEX_URL || DEFAULT_INDEX_URL;
  async function fetchJson(path) {
    const res = await fetch(index + '/api/v1/items' + path, {
      signal: AbortSignal.timeout(15000), headers: { 'user-agent': REPORT_USER_AGENT },
    });
    if (!res.ok) throw new Error('Index lookup failed (' + res.status + ')');
    return res.json();
  }
  const search = async params => (await fetchJson('?' + new URLSearchParams({ q: query, ...params }))).items;
  const popular = await search({ limit: size });
  const skills = await search({ kind: 'skill', limit: size * 4 });
  const inputs = new Map();
  const rows = [...new Map([...popular, ...skills].map(row => [row.id, row])).values()];
  for (let i = 0; i < rows.length; i += 4) {
    await Promise.all(rows.slice(i, i + 4).map(async ({ id, kind }) => {
      const detail = kind === 'skill' ? await fetchJson('/' + encodeURIComponent(id)) : { item: { kind } };
      inputs.set(id, { id, detail });
    }));
  }
  const lookup = row => inputs.get(row.id);
  const pool = skills.map(lookup);
  const ranked = buildKit(pool).items;
  const grouped = byRepository(ranked).slice(0, size);
  return {
    observedAt: new Date().toISOString(), query, popular: measure(popular.map(lookup)),
    skills: measure(pool.slice(0, size)), pool: measure(pool),
    eligibleOnly: measure(ranked.slice(0, size)), grouped: measure(grouped),
    groupedIds: grouped.map(row => row.id),
  };
}

if (import.meta.main) console.log(JSON.stringify(await sample(process.argv[2] ?? ''), null, 2));
