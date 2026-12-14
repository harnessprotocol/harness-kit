// Run: node --test scripts/contents.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentFilter, inside, readContentCounts, runsNothing } from '../lib/index-api/contents.ts';

test('F-8: only the four filters come from an address', () => {
  assert.equal(contentFilter('mods'), 'mods');
  assert.equal(contentFilter('skills'), '');
  assert.equal(contentFilter('<x>'), '');
  assert.equal(contentFilter(null), '');
});

test('F-6, F-9: counts are all whole numbers or the answer is refused', () => {
  const counts = { mods: 1, commands: 2, agents: 3, hooks: 4 };
  assert.deepEqual(readContentCounts({ counts, unchecked: 5 }), { counts, unchecked: 5 });
  assert.equal(readContentCounts({ counts: { ...counts, hooks: '4' }, unchecked: 5 }), null);
  assert.equal(readContentCounts({ counts }), null);
  assert.equal(readContentCounts({ error: 'not-found' }), null);
});

test('F-11, F-13: lists what was found and marks a mod', () => {
  const held = inside({ skills: 2, commands: 0, agents: 0, hooks: null, mods: 1, mcpServers: 0 });
  assert.deepEqual(held.found.map((f) => [f.label, f.count]), [['Mods', 1], ['Skills', 2]]);
  assert.deepEqual(held.unread, ['Hooks']);
  assert.equal(held.mod, true);
});

test('F-12: nothing recorded is not "none"', () => {
  assert.equal(inside(null), null);
  assert.equal(inside(undefined), null);
});

test('text only is claimed only when hooks, mods and servers are all counted as zero', () => {
  assert.equal(runsNothing({ hooks: 0, mods: 0, mcpServers: 0 }), true);
  for (const contents of [null, undefined, { hooks: null, mods: 0, mcpServers: 0 }, { hooks: 0, mods: 0, mcpServers: 1 }]) {
    assert.equal(runsNothing(contents), false);
  }
});
