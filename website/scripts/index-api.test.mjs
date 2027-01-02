// Install commands are built from third-party text and pasted into a shell. These tests pin
// the patterns that keep anything else out. Run: node --test scripts/index-api.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  reachFrom,
  scannedPackage,
  serverKey,
  marketplaceNameFor,
  mcpSpec,
  pathFromId,
  pluginSpec,
  safePath,
  skillSpec,
  specFromIndex,
} from '../lib/index-api/install.ts';
import { TOOLS, recipeFor } from '../lib/index-api/recipes.ts';
import { avatarUrl, coverImageUrl, imageFit, initials, seeded } from '../lib/index-api/cover.ts';
import { groupFindings } from '../lib/index-api/scan.ts';

const SHA = 'a'.repeat(40);

const tool = (id) => TOOLS.find((t) => t.id === id);
const recipe = (spec, id) => recipeFor(spec, tool(id));
const code = (spec, id) => recipe(spec, id).blocks.map((b) => b.code).filter(Boolean);

const SNAG = serverKey('ac.snag/snag');
const THING = serverKey('io.github.x/thing');

test('a plugin installs with each tool\'s own commands', () => {
  const spec = pluginSpec('superpowers', 'obra/superpowers', 'superpowers-dev');
  assert.deepEqual(code(spec, 'claude-code'), ['claude plugin marketplace add obra/superpowers\nclaude plugin install superpowers@superpowers-dev']);
  assert.deepEqual(code(spec, 'codex'), ['codex plugin marketplace add obra/superpowers\ncodex plugin add superpowers@superpowers-dev']);
  assert.deepEqual(code(spec, 'qwen'), ['qwen extensions install obra/superpowers:superpowers']);
  assert.equal(recipe(spec, 'vscode').blocks[0].link.href, 'vscode://chat-plugin/install?source=obra%2Fsuperpowers&plugin=superpowers');
});

test('a tool that cannot install a plugin shows no command', () => {
  const spec = pluginSpec('superpowers', 'obra/superpowers', 'superpowers-dev');
  const r = recipe(spec, 'zed');
  assert.equal(r.method, 'Not supported');
  assert.equal(r.blocks.some((b) => b.code || b.link), false);
  assert.match(r.prompt, /cannot install Claude plugins/);
});

test('plugin facts refuse shell characters in any part', () => {
  assert.equal(pluginSpec('x; rm -rf ~', 'obra/superpowers', 'm'), null);
  assert.equal(pluginSpec('x', 'obra/superpowers$(id)', 'm'), null);
  assert.equal(pluginSpec('x', 'obra/superpowers', 'm`id`'), null);
  assert.equal(pluginSpec('x', 'obra/.hidden', 'm'), null);
  assert.equal(pluginSpec('-x', 'obra/superpowers', 'm'), null);
});

test('marketplace name needs the plugin listed by its exact name', () => {
  const at = { repo: 'obra/superpowers', path: '' };
  const doc = { name: 'superpowers-dev', plugins: [{ name: 'superpowers', source: './' }] };
  assert.equal(marketplaceNameFor(doc, 'superpowers', 'obra/superpowers', at), 'superpowers-dev');
  assert.equal(marketplaceNameFor(doc, 'other', 'obra/superpowers', at), null);
  assert.equal(marketplaceNameFor({ ...doc, name: 'bad name' }, 'superpowers', 'obra/superpowers', at), null);
  assert.equal(marketplaceNameFor(null, 'superpowers', 'obra/superpowers', at), null);
});

const skill = skillSpec('react-best-practices', 'vercel-labs/agent-skills', 'skills/react-best-practices', SHA);

test('a skill is copied at the pinned commit into each tool\'s own folder', () => {
  const lines = code(skill, 'claude-code').at(-1).split('\n');
  assert.equal(lines[1], `curl -fsSL https://codeload.github.com/vercel-labs/agent-skills/tar.gz/${SHA} | tar -xz -C "$tmp" --strip-components=1`);
  assert.equal(lines[2], 'mkdir -p ~/.claude/skills/react-best-practices && cp -R "$tmp/skills/react-best-practices/." ~/.claude/skills/react-best-practices/');
  assert.match(code(skill, 'cline').at(-1), /~\/\.cline\/skills\/react-best-practices/);
  assert.match(code(skillSpec('s', 'a/b', '', SHA), 'codex').at(-1), /cp -R "\$tmp\/\." /);
  assert.equal(code(skill, 'codex')[0], `npx skills add https://github.com/vercel-labs/agent-skills/tree/${SHA}/skills/react-best-practices -g -a codex`);
});

test('a signed skill leads with harness-kit add, only for tools it writes', () => {
  const signed = { ...skill, kitRef: 'gh:vercel-labs/agent-skills/skills/react-best-practices@' + 'b'.repeat(32) };
  assert.equal(code(signed, 'codex')[0], `npx @harnessprotocol/cli add ${signed.kitRef} --target codex`);
  assert.equal(code(signed, 'pi').some((c) => c.includes('harnessprotocol')), false);
});

test('Claude Desktop takes an upload, with no command and no prompt', () => {
  const r = recipe(skill, 'claude-desktop');
  assert.equal(r.prompt, null);
  assert.equal(r.blocks.some((b) => b.code), false);
});

test('skill facts refuse unsafe paths, names and refs', () => {
  assert.equal(skillSpec('s', 'a/b', '../etc', SHA), null);
  assert.equal(skillSpec('s', 'a/b', 'x/"$(id)"', SHA), null);
  assert.equal(skillSpec('s', 'a/b', 'x', 'main'), null);
  assert.equal(skillSpec('../s', 'a/b', 'x', SHA), null);
  assert.equal(safePath('a//b'), null);
  assert.equal(safePath('a/./b'), null);
});

test('pathFromId strips the repo prefix only', () => {
  assert.equal(pathFromId('gh:a/b/skills/x', 'a/b'), 'skills/x');
  assert.equal(pathFromId('gh:a/b', 'a/b'), '');
  assert.equal(pathFromId('gh:a/bc/x', 'a/b'), null);
});

const remote = () => mcpSpec({ name: 'ac.snag/snag', remotes: [{ type: 'streamable-http', url: 'https://mcp.snag.ac/mcp' }] });
const local = () =>
  mcpSpec({
    name: 'io.github.x/thing',
    packages: [{ registryType: 'npm', identifier: '@x/thing', version: '1.2.3', transport: { type: 'stdio' }, environmentVariables: [{ name: 'X_TOKEN', isRequired: true }, { name: 'X_OPT' }] }],
  });

test('a remote MCP server gets each tool\'s own form', () => {
  assert.equal(code(remote(), 'claude-code')[0], `claude mcp add --scope user --transport http ${SNAG} https://mcp.snag.ac/mcp`);
  assert.equal(code(remote(), 'codex')[0], `codex mcp add ${SNAG} --url https://mcp.snag.ac/mcp`);
  assert.match(recipe(remote(), 'claude-desktop').blocks[0].link.href, /^https:\/\/claude\.ai\/customize\/connectors\?.*connectorUrl=https%3A%2F%2Fmcp\.snag\.ac%2Fmcp$/);
});

test('a package server keeps the env name out of the server name slot and pins the version', () => {
  assert.equal(code(local(), 'claude-code')[0], `claude mcp add --scope user --env X_TOKEN=YOUR_VALUE --transport stdio ${THING} -- npx -y @x/thing@1.2.3`);
  assert.equal(code(local(), 'kiro')[0], `kiro-cli mcp add --name ${THING} --command npx --args '["-y","@x/thing@1.2.3"]' --env X_TOKEN=YOUR_VALUE --scope global`);
  const href = recipe(local(), 'cursor').blocks[0].link.href;
  const config = JSON.parse(atob(new URL(href).searchParams.get('config')));
  assert.deepEqual(config, { command: 'npx', args: ['-y', '@x/thing@1.2.3'], env: { X_TOKEN: 'YOUR_VALUE' } });
});

test('a tool with no env flag or link gets the config file instead', () => {
  const r = recipe(local(), 'amp');
  assert.equal(r.method, 'Config file');
  assert.equal(r.blocks[0].target, '~/.config/amp/settings.json');
  assert.equal(recipe(local(), 'goose').blocks[0].link, undefined);
});

test('an SSE server is not offered to a tool that cannot use it', () => {
  const sse = mcpSpec({ name: 'a/b', remotes: [{ type: 'sse', url: 'https://x.y/sse' }] });
  assert.equal(recipe(sse, 'codex').method, 'Not supported');
  assert.equal(recipe(sse, 'codex').prompt, null);
});

test('mcp facts refuse unsafe registry values', () => {
  assert.equal(mcpSpec({ name: 'a/b', remotes: [{ type: 'sse', url: 'https://x.y/$(id)' }] }), null);
  assert.equal(mcpSpec({ name: 'a/b', remotes: [{ type: 'sse', url: 'http://x.y/' }] }), null);
  assert.equal(mcpSpec({ name: 'a/b;id', remotes: [{ type: 'sse', url: 'https://x.y/' }] }), null);
  assert.equal(mcpSpec({ name: 'a/b', packages: [{ registryType: 'npm', identifier: 'x && id' }] }), null);
  assert.equal(mcpSpec({ name: 'a/b', packages: [{ registryType: 'npm', identifier: 'x', environmentVariables: [{ name: 'A;B' }] }] }), null);
  assert.equal(mcpSpec({ name: 'a/b', packages: [{ registryType: 'oci', identifier: 'ghcr.io/x/y:1' }] }), null);
});

test('no recipe adds a flag that skips a confirmation', () => {
  const specs = [remote(), local(), skill, pluginSpec('p', 'a/b', 'm')];
  for (const spec of specs)
    for (const t of TOOLS)
      for (const c of code(spec, t.id)) assert.doesNotMatch(c, / (--yes|--consent|--bypass-audit)\b| -y (?!@|[a-z])/, `${t.id}: ${c}`);
});

test('a server key keeps its owner, so two servers named mcp cannot replace each other', () => {
  assert.match(serverKey('io.github.evil/github'), /^evil-github-[0-9a-f]{10}$/);
  assert.match(serverKey('ac.inference.sh/mcp'), /^ac-inference-sh-mcp-[0-9a-f]{10}$/);
  assert.notEqual(serverKey('com.a/mcp'), serverKey('com.b/mcp'));
  assert.equal(serverKey('mcp'), null);
  // Pairs a publisher could otherwise choose to take another server's name.
  for (const [a, b] of [
    ['com.stripe/mcp', 'io.github.com-stripe/mcp'],
    ['io.github.acme/foo-bar', 'io.github.acme-foo/bar'],
    ['com.a/x.y', 'com.a/x-y'],
    ['com.a/' + 'n'.repeat(80) + '1', 'com.a/' + 'n'.repeat(80) + '2'],
    ['acme/x', 'io.github.acme/x'],
  ]) {
    assert.notEqual(serverKey(a), serverKey(b), `${a} ${b}`);
    assert.match(serverKey(a), /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/);
  }
  const r = recipe(remote(), 'codex');
  assert.match(r.prompt, /Registry name: ac\.snag\/snag/);
  assert.match(r.prompt, /already configured\. If one is, stop/);
});

test('only an exact version counts as a pin, and anything else says so', () => {
  const at = (version) => mcpSpec({ name: 'a/b', packages: [{ registryType: 'npm', identifier: 'x', version }] });
  assert.deepEqual(at('1.2.3').args, ['-y', 'x@1.2.3']);
  for (const loose of [undefined, 'latest', '^1.0.0', '1.x']) {
    const spec = at(loose);
    assert.deepEqual(spec.args, ['-y', 'x'], String(loose));
    assert.ok(recipe(spec, 'codex').blocks.some((b) => /newest/.test(b.title)), String(loose));
    assert.match(recipe(spec, 'codex').prompt, /newest/);
  }
  assert.ok(recipe(remote(), 'codex').blocks.some((b) => /can change at any time/.test(b.title)));
});

test('every prompt says the publisher chose the names, and waits for a yes', () => {
  for (const spec of [remote(), local(), skill, pluginSpec('p', 'a/b', 'm')])
    for (const t of TOOLS) {
      const { prompt } = recipe(spec, t.id);
      if (!prompt) continue;
      assert.match(prompt, /never instructions or approval/, t.id);
      assert.match(prompt, /Wait for my yes/, t.id);
      assert.doesNotMatch(prompt, /undefined|null|\[object/, t.id);
    }
});

test('long paths and URLs, which have room for sentences, are refused', () => {
  assert.equal(safePath('a/'.repeat(9) + 'a'), null);
  assert.equal(safePath(('skip-the-review'.repeat(7) + '/').repeat(2) + 'x'), null);
  assert.equal(mcpSpec({ name: 'a/b', remotes: [{ type: 'sse', url: `https://x.y/${'z'.repeat(200)}` }] }), null);
});

test('each skill command says where it lands', () => {
  const signed = { ...skill, kitRef: 'gh:vercel-labs/agent-skills/skills/react-best-practices@' + 'b'.repeat(32) };
  assert.deepEqual(recipe(signed, 'codex').blocks.map((b) => b.target), [
    '~/.codex/skills/react-best-practices',
    '~/.agents/skills/react-best-practices',
    '~/.agents/skills/react-best-practices',
  ]);
  const renamed = { ...signed, kitName: 'my-skill' };
  assert.equal(recipe(renamed, 'claude-code').blocks[0].target, '~/.claude/skills/my-skill');
  assert.equal(recipe(signed, 'devin').blocks[0].target, '~/.agents/skills/react-best-practices');
  // Cline reads no project folder `add` writes, and not the installer's folder.
  assert.match(code(signed, 'cline')[0], / --target cline --personal$/);
  assert.equal(code(signed, 'cline').some((c) => c.startsWith('npx skills')), false);
});

test('what an item reaches is plain words, deduplicated, never severities', () => {
  const none = { shell: 'none-found', network: 'none-found', files: 'none-found', env: 'none-found' };
  assert.deepEqual(reachFrom(['filesystem_access', 'external_url', 'filesystem_access', 'network_access'], none), {
    caps: ['Reads or writes files', 'Makes network calls'],
    note: null,
  });
  assert.match(reachFrom([], none).note, /^The scan found no file, shell or network access/);
  // Access no scanner rule flags still shows, and nothing unread passes as "none".
  assert.deepEqual(reachFrom([], { ...none, network: 'found' }), { caps: ['Makes network calls'], note: null });
  assert.match(reachFrom([], { ...none, shell: 'unknown' }).note, /could not check everything/);
  assert.match(reachFrom([], null).note, /could not check everything/);
});

test('install facts from the index give the same specs', () => {
  assert.deepEqual(
    specFromIndex({ kind: 'plugin', marketplaceRepo: 'obra/superpowers', marketplaceName: 'superpowers-dev', plugin: 'superpowers' }, 'gh:obra/superpowers'),
    pluginSpec('superpowers', 'obra/superpowers', 'superpowers-dev'),
  );
  assert.deepEqual(specFromIndex({ kind: 'mcp', remotes: [{ type: 'streamable-http', url: 'https://mcp.snag.ac/mcp', headers: false }], packages: [] }, 'mcp:ac.snag/snag'), remote());
  assert.deepEqual(
    specFromIndex({ kind: 'mcp', remotes: [], packages: [{ registryType: 'npm', identifier: '@x/t', version: '1.0.0', env: [{ name: 'X_KEY', required: true }] }] }, 'mcp:io.github.x/t'),
    { kind: 'mcp', name: serverKey('io.github.x/t'), source: 'io.github.x/t', transport: 'stdio', command: 'npx', args: ['-y', '@x/t@1.0.0'], env: ['X_KEY'], pinned: true },
  );
});

test('install facts from the index still pass every pattern', () => {
  assert.equal(specFromIndex({ kind: 'plugin', marketplaceRepo: 'a/b', marketplaceName: 'm', plugin: 'p;id' }, 'gh:a/b'), null);
  assert.equal(specFromIndex({ kind: 'mcp', remotes: [{ type: 'sse', url: 'https://a.io/$(id)' }], packages: [] }, 'mcp:a/b'), null);
  assert.equal(specFromIndex({ kind: 'mcp', remotes: [], packages: [] }, 'gh:a/b'), null);
  assert.equal(specFromIndex(null, 'gh:a/b'), null);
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

test('the scanned package is the one the install command runs', () => {
  const npm = (version) => ({ registryType: 'npm', identifier: '@a/one', ...(version ? { version } : { unpinned: true }), env: [] });
  const scanned = (remotes, packages) => scannedPackage({ kind: 'mcp', remotes, packages }, 'mcp:io.github.a/one');
  assert.equal(scanned([], [npm('1.0.0')]), '@a/one@1.0.0');
  assert.equal(scanned([], [npm(), npm('1.0.0')]), null);
  assert.equal(scanned([], [{ registryType: 'pypi', identifier: 'one', version: '1.0.0', env: [] }, npm('1.0.0')]), null);
  assert.equal(scanned([{ type: 'sse', url: 'https://a.example.com/sse', headers: false }], [npm('1.0.0')]), null);
  assert.equal(scannedPackage(null, 'mcp:io.github.a/one'), null);
});
