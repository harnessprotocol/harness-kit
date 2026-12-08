// Fails if fumadocs colour variables are bare HSL triplets (fumadocs 16 ignores them),
// if any rule still wraps them in hsl(var(...)), or if the --site-* variables are
// not defined for both the light (:root) and dark (.dark) themes.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..', 'app');
const read = (f) => (existsSync(join(app, f)) ? readFileSync(join(app, f), 'utf8') : '');
const globalCss = read('global.css');
const siteCss = read('site-theme.css');
const problems = [];

for (const m of globalCss.matchAll(/--color-fd-[a-z-]+:\s*\d+ \d+% \d+%/g)) problems.push(`bare triplet: ${m[0]}`);
for (const m of globalCss.matchAll(/hsl\(var\(--color-fd-[a-z-]+\)/g)) problems.push(`hsl() wrapper: ${m[0]}`);

const NAMES = ['bg', 'surface', 'surface-2', 'ink', 'ink-2', 'accent', 'ok', 'warn'];
const block = (sel) => {
  const i = siteCss.indexOf(`${sel} {`);
  return i < 0 ? '' : siteCss.slice(i, siteCss.indexOf('}', i));
};
for (const sel of [':root', '.dark']) {
  const b = block(sel);
  for (const n of NAMES) if (!b.includes(`--site-${n}:`)) problems.push(`${sel} is missing --site-${n}`);
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('theme ok');
