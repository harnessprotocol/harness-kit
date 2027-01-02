// Draws plugins/<name>/.claude-plugin/icon.png, the icon that Anthropic's plugin directory shows.
// The directory takes it once, from the first version submitted, so settle an icon before then.
//
// Run: node scripts/plugin-icons.mjs [name ...]
// Needs the Playwright Chromium that apps/desktop's e2e tests use.
import { createRequire } from "node:module";
import { readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SIZE = 512;
// brandMark* in packages/design-tokens/src/tokens.ts.
const PINE = "#0f1f15";
const PAPER = "#eaf3e6";
const LIME = "#c6f06a";

// 24 x 24 grid, 1.75 strokes, round ends. class="a" is the lime accent, "f" a fill.
const GLYPHS = {
  capture: '<path d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5"/><circle class="a f" cx="12" cy="12" r="3"/>',
  "dependabot-sweep": '<path d="M12 3.2 19 6v5.2c0 4.4-2.9 7.7-7 9.6-4.1-1.9-7-5.2-7-9.6V6z"/><path class="a" d="M12 15.5v-6.5M9.2 11.6 12 8.8l2.8 2.8"/>',
  docgen: '<path d="M13.5 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9zM13.5 3.5V9H19"/><path class="a" d="M8.7 13h6.6M8.7 16.5h4"/>',
  explain: '<path class="a f" d="M12 3.5 20.5 8 12 12.5 3.5 8z"/><path d="m3.5 12 8.5 4.5 8.5-4.5M3.5 16l8.5 4.5 8.5-4.5"/>',
  "frontend-design": '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9h17"/><rect class="a f" x="7" y="12.3" width="4.2" height="4" rx=".6"/><path d="M14 12.8h3.2M14 15.9h3.2"/>',
  "harness-share": '<path d="M7 12h10M10 12c3.5 0 3-7.5 7-7.5M10 12c3.5 0 3 7.5 7 7.5"/><rect class="a f" x="3.7" y="9.7" width="4.6" height="4.6" rx="1"/><rect class="p f" x="17.5" y="3.4" width="2.2" height="2.2" rx=".4"/><rect class="p f" x="17.5" y="10.9" width="2.2" height="2.2" rx=".4"/><rect class="p f" x="17.5" y="18.4" width="2.2" height="2.2" rx=".4"/>',
  "iterm-notify": '<path d="M6.5 10.5a5.5 5.5 0 0 1 11 0c0 4.7 2 5.7 2 6.5h-15c0-.8 2-1.8 2-6.5zM10 20a2.2 2.2 0 0 0 4 0"/><circle class="a f ring" cx="17" cy="6.5" r="3"/>',
  lineage: '<rect x="3.5" y="3.5" width="5" height="17" rx="1.2"/><rect x="15.5" y="3.5" width="5" height="17" rx="1.2"/><path d="M3.5 9.2h5M3.5 14.8h5M15.5 9.2h5M15.5 14.8h5"/><path class="a" d="M6 17.6h3c4 0 2-11.2 6-11.2h3"/><circle class="a f" cx="6" cy="17.6" r="1.3"/><circle class="a f" cx="18" cy="6.4" r="1.3"/>',
  membrain: '<path d="M12 12 5.5 6.5M12 12l6.5-4.5M12 12l5 6.5M12 12l-6.5 5"/><circle class="p f" cx="5.5" cy="6.5" r="1.6"/><circle class="p f" cx="18.5" cy="7.5" r="1.6"/><circle class="p f" cx="17" cy="18.5" r="1.6"/><circle class="p f" cx="5.5" cy="17" r="1.6"/><circle class="a f" cx="12" cy="12" r="2.8"/>',
  "merge-pr": '<circle cx="6.5" cy="6" r="2.5"/><circle cx="6.5" cy="18" r="2.5"/><path d="M6.5 8.5v7M6.5 8.5c.5 3.5 3.5 5.5 8 5.5"/><circle class="a f" cx="17.3" cy="14" r="2.8"/>',
  "open-pr": '<circle cx="6.5" cy="6" r="2.5"/><circle cx="6.5" cy="18" r="2.5"/><path d="M6.5 8.5v7"/><circle class="a f" cx="17.5" cy="18" r="2.8"/><path d="M17.5 15V8.5a2.5 2.5 0 0 0-2.5-2.5h-3M14.3 3.5 11.8 6l2.5 2.5"/>',
  orient: '<circle cx="12" cy="12" r="8.5"/><path class="a f" d="m16 8-2.4 5.6L8 16l2.4-5.6z"/>',
  "pr-sweep": '<path d="M11.5 6H20M11.5 12H20M11.5 18H20"/><path class="a" d="m4 6 1.5 1.5L8.3 4.7M4 12l1.5 1.5 2.8-2.8"/><circle cx="6" cy="18" r="1.7"/>',
  research: '<path d="M12 6.5C10 5 7 4.5 3.5 4.8V18c3.5-.3 6.5.2 8.5 1.8 2-1.6 5-2.1 8.5-1.8V4.8C17 4.5 14 5 12 6.5z"/><path class="a" d="M12 6.5v13.3M6.6 9c1 0 1.9.1 2.7.4M6.6 12.5c1 0 1.9.1 2.7.4"/>',
  review: '<path d="M8 6.5 2.8 12 8 17.5M16 6.5l5.2 5.5-5.2 5.5"/><path class="a" d="m8.9 12.2 2.2 2.2 4.2-4.6"/>',
  "rubber-ducky": '<path d="M4 12.5c1.8 1.4 4 1.3 5.6.1A4.8 4.8 0 1 1 16.8 11c2 1 3.2 2.6 3.2 4.4 0 2.8-2.4 4.6-5.6 4.6H9.7C6.2 20 4 17.3 4 12.5z"/><path class="a f" d="M17.6 6.7h3.2c.3 1.8-1 2.9-3 2.7z"/><circle class="p f" cx="14" cy="7.3" r=".5"/>',
  stats: '<path d="M4 20h16"/><path d="M6.8 16.3v-3.3M17.2 16.3V9.5" stroke-width="3.2"/><path class="a" d="M12 16.3V5.7" stroke-width="3.2"/>',
};

const page = (glyph) => `<!doctype html><style>
html,body{margin:0;background:${PINE}}
svg{display:block;width:${SIZE}px;height:${SIZE}px;fill:none;stroke:${PAPER};stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.a{stroke:${LIME}}.a.f{fill:${LIME}}.p.f{fill:${PAPER}}.ring{stroke:${PINE}}
</style><svg viewBox="-5 -5 34 34">${glyph}</svg>`;

const plugins = readdirSync(join(root, "plugins"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
const missing = plugins.filter((name) => !GLYPHS[name]);
if (missing.length > 0) throw new Error(`No glyph for ${missing.join(", ")}. Add one to GLYPHS.`);
const names = process.argv.length > 2 ? process.argv.slice(2) : plugins;

const require = createRequire(join(root, "apps/desktop/package.json"));
const { chromium } = require("@playwright/test");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const tab = await browser.newPage({ viewport: { width: SIZE, height: SIZE } });
  for (const name of names) {
    await tab.setContent(page(GLYPHS[name]));
    writeFileSync(join(root, "plugins", name, ".claude-plugin/icon.png"), await tab.screenshot());
  }
} finally {
  await browser.close();
}
console.log(`Drew ${names.length} icon(s).`);
