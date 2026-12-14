// Install commands are built from third-party text and pasted into a shell. These tests pin
// the patterns that keep anything else out. Run: node --test scripts/index-api.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  capabilitiesFrom,
  marketplaceNameFor,
  mcpInstall,
  pathFromId,
  planFromIndex,
  pluginInstall,
  safePath,
  skillInstall,
} from '../lib/index-api/install.ts';
import { avatarUrl, coverImageUrl, imageFit, initials, seeded } from '../lib/index-api/cover.ts';
import { groupFindings } from '../lib/index-api/scan.ts';

const SHA = 'a'.repeat(40);

test('plugin install uses the marketplace repo and name', () => {
  const plan = pluginInstall('superpowers', 'obra/superpowers', 'superpowers-dev');
  assert.deepEqual(plan.lines, [
    'claude plugin marketplace add obra/superpowers',
    'claude plugin install superpowers@superpowers-dev',
  ]);
});

test('plugin install refuses shell characters in any part', () => {
  assert.equal(pluginInstall('x; rm -rf ~', 'obra/superpowers', 'm'), null);
  assert.equal(pluginInstall('x', 'obra/superpowers$(id)', 'm'), null);
  assert.equal(pluginInstall('x', 'obra/superpowers', 'm`id`'), null);
  assert.equal(pluginInstall('x', 'obra/.hidden', 'm'), null);
  assert.equal(pluginInstall('-x', 'obra/superpowers', 'm'), null);
});

test('marketplace name needs the plugin listed by its exact name', () => {
  const at = { repo: 'obra/superpowers', path: '' };
  const doc = { name: 'superpowers-dev', plugins: [{ name: 'superpowers', source: './' }] };
  assert.equal(marketplaceNameFor(doc, 'superpowers', 'obra/superpowers', at), 'superpowers-dev');
  assert.equal(marketplaceNameFor(doc, 'other', 'obra/superpowers', at), null);
  assert.equal(marketplaceNameFor({ ...doc, name: 'bad name' }, 'superpowers', 'obra/superpowers', at), null);
  assert.equal(marketplaceNameFor(null, 'superpowers', 'obra/superpowers', at), null);
});

test('skill install copies the folder at the pinned commit', () => {
  const plan = skillInstall('react-best-practices', 'vercel-labs/agent-skills', 'skills/react-best-practices', SHA);
  assert.equal(plan.lines[1], `curl -fsSL https://codeload.github.com/vercel-labs/agent-skills/tar.gz/${SHA} | tar -xz -C "$tmp" --strip-components=1`);
  assert.equal(plan.lines[2], 'mkdir -p ~/.claude/skills/react-best-practices && cp -R "$tmp/skills/react-best-practices/." ~/.claude/skills/react-best-practices/');
});

test('skill install at the repo root copies the whole tree', () => {
  assert.match(skillInstall('s', 'a/b', '', SHA).lines[2], /cp -R "\$tmp\/\." /);
});

test('skill install refuses unsafe paths, names and refs', () => {
  assert.equal(skillInstall('s', 'a/b', '../etc', SHA), null);
  assert.equal(skillInstall('s', 'a/b', 'x/"$(id)"', SHA), null);
  assert.equal(skillInstall('s', 'a/b', 'x', 'main'), null);
  assert.equal(skillInstall('../s', 'a/b', 'x', SHA), null);
  assert.equal(safePath('a//b'), null);
  assert.equal(safePath('a/./b'), null);
});

test('pathFromId strips the repo prefix only', () => {
  assert.equal(pathFromId('gh:a/b/skills/x', 'a/b'), 'skills/x');
  assert.equal(pathFromId('gh:a/b', 'a/b'), '');
  assert.equal(pathFromId('gh:a/bc/x', 'a/b'), null);
});

test('mcp install prefers a remote', () => {
  const plan = mcpInstall({ name: 'ac.snag/snag', remotes: [{ type: 'streamable-http', url: 'https://mcp.snag.ac/mcp' }] });
  assert.deepEqual(plan.lines, ['claude mcp add --transport http snag https://mcp.snag.ac/mcp']);
});

test('mcp install falls back to an npm package with required env names', () => {
  const plan = mcpInstall({
    name: 'io.github.x/thing',
    packages: [{ registryType: 'npm', identifier: '@x/thing', version: '1.2.3', transport: { type: 'stdio' }, environmentVariables: [{ name: 'X_TOKEN', isRequired: true }, { name: 'X_OPT' }] }],
  });
  assert.deepEqual(plan.lines, ['claude mcp add -e X_TOKEN=... thing -- npx -y @x/thing@1.2.3']);
});

test('mcp install refuses unsafe registry values', () => {
  assert.equal(mcpInstall({ name: 'a/b', remotes: [{ type: 'sse', url: 'https://x.y/$(id)' }] }), null);
  assert.equal(mcpInstall({ name: 'a/b', remotes: [{ type: 'sse', url: 'http://x.y/' }] }), null);
  assert.equal(mcpInstall({ name: 'a/b;id', remotes: [{ type: 'sse', url: 'https://x.y/' }] }), null);
  assert.equal(mcpInstall({ name: 'a/b', packages: [{ registryType: 'npm', identifier: 'x && id' }] }), null);
  assert.equal(mcpInstall({ name: 'a/b', packages: [{ registryType: 'npm', identifier: 'x', environmentVariables: [{ name: 'A;B' }] }] }), null);
  assert.equal(mcpInstall({ name: 'a/b', packages: [{ registryType: 'oci', identifier: 'ghcr.io/x/y:1' }] }), null);
});

test('capabilities are plain words, deduplicated, never severities', () => {
  assert.deepEqual(capabilitiesFrom(['filesystem_access', 'external_url', 'filesystem_access', 'network_access']), [
    'Reads or writes files',
    'Makes network calls',
  ]);
});

test('install facts from the index build the same commands', () => {
  assert.deepEqual(
    planFromIndex({ kind: 'plugin', marketplaceRepo: 'obra/superpowers', marketplaceName: 'superpowers-dev', plugin: 'superpowers' }, 'gh:obra/superpowers').lines,
    ['claude plugin marketplace add obra/superpowers', 'claude plugin install superpowers@superpowers-dev'],
  );
  assert.deepEqual(
    planFromIndex({ kind: 'mcp', remotes: [{ type: 'streamable-http', url: 'https://mcp.snag.ac/mcp', headers: false }], packages: [] }, 'mcp:ac.snag/snag').lines,
    ['claude mcp add --transport http snag https://mcp.snag.ac/mcp'],
  );
  assert.deepEqual(
    planFromIndex({ kind: 'mcp', remotes: [], packages: [{ registryType: 'npm', identifier: '@x/t', version: '1.0.0', env: [{ name: 'X_KEY', required: true }] }] }, 'mcp:io.github.x/t').lines,
    ['claude mcp add -e X_KEY=... t -- npx -y @x/t@1.0.0'],
  );
});

test('install facts from the index still pass every pattern', () => {
  assert.equal(planFromIndex({ kind: 'plugin', marketplaceRepo: 'a/b', marketplaceName: 'm', plugin: 'p;id' }, 'gh:a/b'), null);
  assert.equal(planFromIndex({ kind: 'mcp', remotes: [{ type: 'sse', url: 'https://a.io/$(id)' }], packages: [] }, 'mcp:a/b'), null);
  assert.equal(planFromIndex({ kind: 'mcp', remotes: [], packages: [] }, 'gh:a/b'), null);
  assert.equal(planFromIndex(null, 'gh:a/b'), null);
});

test('avatars come from GitHub and pictures only from our own host', () => {
  assert.equal(avatarUrl('obra/superpowers'), 'https://github.com/obra.png?size=160');
  for (const bad of [undefined, '', 'obra', '../etc/passwd', 'a.evil.com/x', 'o/r/extra']) assert.equal(avatarUrl(bad), null);
  const ours = 'https://images.harnesskit.ai/covers/abc/def.webp';
  assert.equal(coverImageUrl(ours), ours);
  for (const bad of [
    'http://images.harnesskit.ai/covers/a.webp',
    'https://images.harnesskit.ai.evil.example/covers/a.webp',
    'https://user@images.harnesskit.ai/covers/a.webp',
    'https://images.harnesskit.ai/covers/../x.webp',
    'https://raw.githubusercontent.com/o/r/main/x.png',
    'javascript:alert(1)',
    42,
  ])
    assert.equal(coverImageUrl(bad), null, String(bad));
});

test('a cover image fills, fits or is skipped by its shape', () => {
  assert.equal(imageFit(1280, 640), 'fill');
  assert.equal(imageFit(600, 600), 'fit');
  assert.equal(imageFit(1600, 500), 'fit');
  assert.equal(imageFit(128, 128), 'skip');
  assert.equal(imageFit(1600, 200), 'skip');
  assert.equal(imageFit(400, 900), 'skip');
});

test('cover initials and pattern are stable', () => {
  assert.equal(initials('ai.aard/mcp'), 'AA');
  assert.equal(initials('superpowers'), 'SU');
  assert.equal(initials('///'), '?');
  const a = seeded('gh:o/r');
  const b = seeded('gh:o/r');
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
});

test('findings group by message, critical first, without informational notes', () => {
  const f = (severity, message, line_number) => ({ severity, message, category: 'x', file_path: 'a.sh', line_number });
  const groups = groupFindings([f('warning', 'a', 1), f('info', 'url', 2), f('warning', 'b', 3), f('warning', 'b', 4), f('critical', 'c', 5)]);
  assert.deepEqual(groups.map((g) => [g.severity, g.message, g.places.length]), [['critical', 'c', 1], ['warning', 'b', 2], ['warning', 'a', 1]]);
});

test('another marketplace counts only when its entry installs this very folder', () => {
  const at = { repo: 'me/repo', path: 'plugins/bar' };
  const listing = (source) => marketplaceNameFor({ name: 'm', plugins: [{ name: 'bar', source }] }, 'bar', 'them/market', at);
  assert.equal(listing({ source: 'git-subdir', url: 'https://github.com/Me/Repo.git', path: './plugins/bar' }), 'm');
  // Same name, someone else's code.
  assert.equal(listing({ source: 'github', repo: 'attacker/evil' }), null);
  assert.equal(listing('./plugins/bar'), null);
  // The right repo, another folder.
  assert.equal(listing({ source: 'url', url: 'https://github.com/me/repo' }), null);
  assert.equal(listing({ source: 'git-subdir', url: 'me/repo', path: 'legacy/bar' }), null);
  assert.equal(listing(undefined), null);
});
