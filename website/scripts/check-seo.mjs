// Run after `next build`. Every exported page must name its own harnesskit.ai address as
// canonical, except the ?id= pages, and the sitemap must list exactly the other pages.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'out');
const base = 'https://harnesskit.ai';
// Empty without ?id=: out of the sitemap, and no address that would drop the id when shared.
const byId = new Set(['/marketplace/item', '/marketplace/compare', '/marketplace/kit']);

const problems = [];
const listed = new Set([...readFileSync(join(out, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]));
const pages = readdirSync(out, { recursive: true })
  // item/none stands in for the item pages when the index did not answer (see item/[...path]).
  .filter((f) => f.endsWith('.html') && !/^(404|_not-found|marketplace\/item\/none)\b/.test(f))
  .map((f) => ({ file: f, path: f === 'index.html' ? '' : `/${f.replace(/\.html$/, '')}` }));

for (const { file, path } of pages) {
  const url = base + path;
  const html = readFileSync(join(out, file), 'utf8');
  const canonicals = [...html.matchAll(/<link rel="canonical" href="([^"]*)"/g)].map((m) => m[1]);
  const expected = byId.has(path) ? [] : [url];
  if (canonicals.join() !== expected.join()) problems.push(`${file}: canonical is ${canonicals.join() || 'missing'}, expected ${expected.join() || 'none'}`);
  if (byId.has(path) && html.includes('<meta property="og:url"')) problems.push(`${file}: og:url would drop the id`);
  if (byId.has(path) === listed.has(url)) problems.push(`${url}: ${listed.has(url) ? 'should not be' : 'missing'} in the sitemap`);
  listed.delete(url);
}
for (const url of listed) problems.push(`${url}: in the sitemap but not built`);

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`seo ok (${pages.length} pages)`);
