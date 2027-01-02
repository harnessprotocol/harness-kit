// Internal link check. `next build` does not validate links in a static export, so this does.
// Valid targets: every docs page, the app routes, marketplace slugs, files in public/.
// A link to a removed page is broken even if _redirects would catch it: fix the link.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === 'out' || name === 'mock') continue;
    const p = join(dir, name);
    statSync(p).isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
};

const valid = new Set(['/docs']);
// App routes come from the files. Skip routes with parameters: their pages are added below.
const appDir = join(root, 'app');
for (const f of walk(appDir)) {
  const route = '/' + relative(appDir, f);
  if (route.endsWith('/page.tsx') && !route.includes('[')) valid.add(route.slice(0, -'/page.tsx'.length) || '/');
}
const docsDir = join(root, 'content', 'docs');
for (const f of walk(docsDir)) {
  if (!/\.mdx?$/.test(f)) continue;
  let slug = relative(docsDir, f).replace(/\.mdx?$/, '');
  slug = slug.replace(/(^|\/)index$/, '');
  valid.add(slug ? `/docs/${slug}` : '/docs');
}
const market = JSON.parse(readFileSync(join(root, 'lib/marketplace/marketplace.generated.json'), 'utf8'));
for (const p of market.plugins) valid.add(`/marketplace/${p.slug}`);
for (const p of market.profiles) valid.add(`/marketplace/profiles/${p.slug}`);
const pub = join(root, 'public');
if (existsSync(pub)) for (const f of walk(pub)) valid.add('/' + relative(pub, f));

const problems = [];
const targets = [...walk(docsDir), ...walk(join(root, 'app')), ...walk(join(root, 'components'))].filter((f) => /\.(mdx?|tsx?)$/.test(f));
const patterns = [/\]\((\/[^)\s]*)\)/g, /href=["'{`]+(\/[^"'`}\s]*)/g, /href:\s*["'`](\/[^"'`]*)/g];
for (const f of targets) {
  const text = readFileSync(f, 'utf8');
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const raw = m[1];
      if (raw.startsWith('//') || raw.includes('${')) continue;
      const path = raw.split('#')[0].split('?')[0].replace(/(.)\/$/, '$1');
      if (!path || /\.(svg|png|jpg|ico|xml|txt)$/.test(path) && valid.has(path)) continue;
      if (!valid.has(path)) problems.push(`${relative(root, f)}: ${raw}`);
    }
  }
}
if (problems.length) {
  console.error([...new Set(problems)].join('\n'));
  process.exit(1);
}
console.log(`links ok (${valid.size} targets)`);
