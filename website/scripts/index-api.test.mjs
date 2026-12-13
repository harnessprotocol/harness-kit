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
  const doc = { name: 'superpowers-dev', plugins: [{ name: 'superpowers' }] };
  assert.equal(marketplaceNameFor(doc, 'superpowers'), 'superpowers-dev');
  assert.equal(marketplaceNameFor(doc, 'other'), null);
  assert.equal(marketplaceNameFor({ name: 'bad name', plugins: [{ name: 'superpowers' }] }, 'superpowers'), null);
  assert.equal(marketplaceNameFor(null, 'superpowers'), null);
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
