// The add command built from a selection (specs/marketplace-kit/spec.md). Each test names its
// criterion. Run: node --test scripts/kit.test.mjs
import { test } from 'node:test';
import { byRepository, measure } from './kit-discovery.mjs';
import assert from 'node:assert/strict';
import { CLI_COMMAND, buildKit, kitHref, kitSummary } from '../lib/index-api/kit.ts';

const DIGEST = 'b'.repeat(64);
const COMMIT = 'a'.repeat(40);

function input(path, over = {}) {
  const id = over.id ?? `gh:acme/skills/${path}`;
  const record = { itemId: id, kind: 'skill', repo: 'acme/skills', path, commit: COMMIT, digest: DIGEST, ...over.record };
  return {
    id,
    detail: {
      blocked: over.blocked ?? false,
      item: { kind: over.kind ?? 'skill' },
      latest: 'latest' in over ? over.latest : { record },
      facts: 'facts' in over ? over.facts : {
        context: { startTokens: 10, useTokens: 100, mcp: false },
        access: { shell: 'none-found', network: 'found', files: 'none-found', env: 'found', envNames: ['API_TOKEN'] },
      },
    },
  };
}

test('K-1, K-2: one command and matching entries, each item pinned to its version', () => {
  const kit = buildKit([input('one/review'), input('two/review')]);
  assert.equal(kit.command, [CLI_COMMAND, `gh:acme/skills/one/review@${'b'.repeat(32)}`, `gh:acme/skills/two/review@${'b'.repeat(32)}`].join(' \\\n  '));
  assert.match(kit.yaml, /name: "review"\n[\s\S]*name: "review-2"/);
  assert.match(kit.yaml, new RegExp(`source: "acme/skills/one/review@${COMMIT}"`));
  assert.match(kit.yaml, new RegExp(`sha256: "${DIGEST}"`));
});

test('K-5: what cannot be installed is named with its reason, and the rest go in', () => {
  const kit = buildKit([
    input('ok'),
    input('bad', { blocked: true }),
    input('plug', { kind: 'plugin' }),
    input('server', { kind: 'mcp-server' }),
    input('unsigned', { latest: null }),
    { id: 'gh:acme/skills/gone', detail: null, problem: 'gone' },
  ]);
  assert.deepEqual(kit.items.map((i) => i.name), ['ok']);
  assert.deepEqual(kit.left.map((l) => l.id.split('/').pop()), ['bad', 'plug', 'server', 'unsigned', 'gone']);
  assert.ok(kit.left.every((l) => l.reason.length > 0));
  assert.equal(buildKit([input('bad', { blocked: true })]).command, null);
});

test('K-6: an id or version that is not plainly safe never reaches the command', () => {
  for (const path of ['a b', 'x;rm', '$(id)', "a'b", 'a"b', 'a`b', 'a|b', 'a&b', 'a*b', 'a\nb', '../x', 'a/./b', 'é']) {
    assert.equal(buildKit([input(path)]).command, null, path);
  }
  for (const record of [{ digest: 'zz' }, { commit: 'main' }, { itemId: 'gh:acme/other' }, { repo: 'acme/other' }, { kind: 'plugin' }]) {
    assert.equal(buildKit([input('x', { record })]).command, null, JSON.stringify(record));
  }
});

test('K-4: access and cost are combined, with unknowns counted', () => {
  const { items } = buildKit([input('a'), input('b', { facts: null })]);
  const summary = kitSummary(items);
  const network = summary.access.find((r) => r.label === 'Network calls');
  assert.deepEqual([network.found, network.unknown], [1, 1]);
  assert.deepEqual(summary.access.find((r) => r.label === 'Environment variables').names, ['API_TOKEN']);
  assert.deepEqual(summary.context.map((r) => [r.tokens, r.unknown]), [[10, 1], [100, 1]]);
});

test('the panel address carries the ids', () => {
  const ids = ['gh:a/b/c d', 'gh:a/b'];
  assert.deepEqual(new URLSearchParams(kitHref(ids).split('?')[1]).getAll('id'), ids);
});

test('discovery uses the command rules and shows each repository before repeats', () => {
  const other = input('review', { id: 'gh:example/tools/review', record: { repo: 'example/tools' } });
  const rows = [input('one'), input('blocked', { blocked: true }), input('two'), other, input('unsigned', { latest: null })];
  const eligible = buildKit(rows).items;
  assert.deepEqual(byRepository(eligible).map(i => i.name), ['one', 'review', 'two']);
  assert.deepEqual(eligible.map(i => i.name), ['one', 'two', 'review']);
  assert.deepEqual(measure(rows), {
    results: 5, eligible: 3, eligibleRepos: 2, mostFromOneRepo: 2,
    excluded: { 'On the blocklist.': 1, 'No signed version yet.': 1 },
  });
  assert.deepEqual(byRepository([]), []);
  assert.equal(measure([]).mostFromOneRepo, 0);
});
