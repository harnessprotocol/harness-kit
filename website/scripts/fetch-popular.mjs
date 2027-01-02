// Writes lib/index-api/popular.generated.json, the items that get a static page. Runs before
// `next build`, so every page, the list and the sitemap are built from one answer.
//   node scripts/fetch-popular.mjs          when there is no file yet: a sample, or an empty file if
//                                           the index does not answer. For CI, previews and dev.
//   node scripts/fetch-popular.mjs --full   every page's item. No answer fails, so that a
//                                           production deploy cannot drop the pages.
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pickPopular } from './popular.mjs';

const API = process.env.NEXT_PUBLIC_INDEX_API_URL ?? 'https://index-api-4w223y4jzq-uc.a.run.app';
const out = fileURLToPath(new URL('../lib/index-api/popular.generated.json', import.meta.url));
// Each page is about 5 files, and Cloudflare Pages takes 20,000 a site.
const LIMIT = 1000;
const PAGE = 100;
const full = process.argv.includes('--full');
// How many items to read of each kind, one request at a time. Long listings are slow queries on the
// small database that also serves visitors, so stay near the top: the index's order is close to star
// order, and some starred repositories further down are missed.
const READ = full ? { plugin: 2500, skill: 1000 } : { plugin: 100, skill: 100 };

async function getJson(path) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${API}${path}`, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
      return await res.json();
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
}

async function readKind(kind, max) {
  const page = (offset) => getJson(`/api/v1/items?kind=${kind}&limit=${PAGE}&offset=${offset}`);
  const { items, total } = await page(0);
  for (let offset = PAGE; offset < total && offset < max; offset += PAGE) items.push(...(await page(offset)).items);
  return items;
}

async function fetchPopular() {
  const blocklist = await getJson('/api/v1/blocklist');
  const blocked = new Set(blocklist.record.entries.map((e) => e.itemId));
  return pickPopular([...(await readKind('plugin', READ.plugin)), ...(await readKind('skill', READ.skill))], blocked, LIMIT);
}

if (full || !existsSync(out)) {
  try {
    const popular = await fetchPopular();
    if (popular.length === 0) throw new Error('the index returned no usable items');
    writeFileSync(out, JSON.stringify(popular));
    console.log(`popular items: ${popular.length}`);
  } catch (error) {
    if (full) throw error;
    console.warn(`popular items: ${error.message}. Building without their pages.`);
    writeFileSync(out, '[]');
  }
}
