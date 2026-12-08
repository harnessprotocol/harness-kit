// Reads the built home page (out/index.html) and checks the decided copy and structure.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'out', 'index.html'), 'utf8');
// Visible text only: cut script/style blocks, then drop tags with a scanner (a text check, not sanitization).
function cut(src, open, close) {
  let out = '', i = 0;
  const low = src.toLowerCase();
  for (;;) {
    const a = low.indexOf(open, i);
    if (a < 0) return out + src.slice(i);
    out += src.slice(i, a);
    const b = low.indexOf(close, a);
    if (b < 0) return out;
    i = b + close.length;
  }
}
function visibleText(src) {
  const body = cut(cut(src, '<script', '</script>'), '<style', '</style>');
  let out = '', inTag = false;
  for (const ch of body) {
    if (ch === '<') { inTag = true; out += ' '; } else if (ch === '>' && inTag) inTag = false; else if (!inTag) out += ch;
  }
  return out.split(/\s+/).filter(Boolean).join(' ');
}
const text = visibleText(html);
const market = JSON.parse(readFileSync(join(root, 'lib/marketplace/marketplace.generated.json'), 'utf8'));
const problems = [];
const need = (cond, msg) => { if (!cond) problems.push(msg); };

need(/One configuration for\s+all your AI coding tools\./.test(text), 'h1 text missing');
need(text.includes('brew install --cask harnessprotocol/tap/harness-kit'), 'install command missing');
need(html.includes('src="/media/demo-poster.jpg"'), 'demo poster missing');
need(!/<video[\s>]/.test(html), 'a <video> element is rendered before play');
need(html.includes('href="/media/demo.mp4"'), 'no-JS MP4 link missing');
need(text.includes(`${market.plugins.length} plugins`), `plugin count (${market.plugins.length}) missing`);
for (const w of ['Observatory', 'Comparator', 'Agents app', 'control plane']) need(!text.includes(w), `retired string present: ${w}`);
for (const l of ['Native', 'Translated', 'harness.yaml only']) need(text.includes(l), `matrix label missing: ${l}`);

if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('home ok');
