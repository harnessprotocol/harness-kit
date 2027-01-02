// Run after `next build`. Every exported page must name its own harnesskit.ai address as
// canonical, and the sitemap must list exactly the indexable pages.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'out');
const base = 'https://harnesskit.ai';
// Empty without ?id=, so they stay out of the sitemap.
const unlisted = new Set(['/marketplace/item', '/marketplace/compare', '/marketplace/kit']);

const problems = [];
const listed = new Set([...readFileSync(join(out, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]));
const pages = readdirSync(out, { recursive: true })
  .filter((f) => f.endsWith('.html') && !/^(404|_not-found)/.test(f))
  .map((f) => ({ file: f, path: f === 'index.html' ? '' : `/${f.replace(/\.html$/, '')}` }));

for (const { file, path } of pages) {
  const url = base + path;
  const canonicals = [...readFileSync(join(out, file), 'utf8').matchAll(/<link rel="canonical" href="([^"]*)"/g)].map((m) => m[1]);
  // An item's canonical link depends on ?id=, so the page sets it in the browser.
  const expected = path === '/marketplace/item' ? [] : [url];
  if (canonicals.join() !== expected.join()) problems.push(`${file}: canonical is ${canonicals.join() || 'missing'}, expected ${expected.join() || 'none'}`);
  if (unlisted.has(path) === listed.has(url)) problems.push(`${url}: ${listed.has(url) ? 'should not be' : 'missing'} in the sitemap`);
  listed.delete(url);
}
for (const url of listed) problems.push(`${url}: in the sitemap but not built`);

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`seo ok (${pages.length} pages)`);
