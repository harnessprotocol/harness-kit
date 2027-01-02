import assert from 'node:assert/strict';
import { test } from 'node:test';
import { idFromPath, itemPath } from '../lib/index-api/popular-path.ts';
import { readmeLink } from '../lib/index-api/readme-link.ts';
import { pickPopular } from './popular.mjs';

test('an item path and its id convert both ways', () => {
  for (const id of ['gh:obra/superpowers', 'gh:CherryHQ/cherry-studio/a/.claude', 'gh:kawre/mochi.nvim']) {
    assert.equal(idFromPath(itemPath(id)), id);
  }
});

test('ids that are not a plain GitHub path have no page', () => {
  for (const id of ['mcp:io.github/x', 'gh:owner', 'gh:owner/', 'gh:a/../b', 'gh:a/b c', 'gh:a/b?x', 'gh:a//b', 'gh:a/b%2f']) {
    assert.equal(itemPath(id), null, id);
  }
  for (const path of ['/marketplace/item', '/marketplace/item/', '/marketplace/review', '/marketplace/item/a/../b']) {
    assert.equal(idFromPath(path), null, path);
  }
});

const item = (id, stars, extra) => ({ id, repo: id.slice(3).split('/').slice(0, 2).join('/'), stars, description: 'Does a thing.', ...extra });

test('one item per repository, most stars first, up to the limit', () => {
  const items = [item('gh:a/one/x', 5), item('gh:A/One/y', 5), item('gh:b/two', 9), item('gh:c/three', 1)];
  assert.deepEqual(pickPopular(items, new Set(), 2).map((i) => i.id), ['gh:b/two', 'gh:a/one/x']);
});

test('blocked items, critical scans and items with no description are left out', () => {
  const items = [item('gh:d/four', 7, { scanStatus: 'critical' }), item('gh:a/one', 5), item('gh:b/two', 9, { description: ' ' }), item('gh:c/three', 1)];
  assert.deepEqual(pickPopular(items, new Set(['gh:a/one']), 10).map((i) => i.id), ['gh:c/three']);
});

test('README links open on GitHub, beside the README', () => {
  const link = (href, id = 'gh:a/b/plugins/x') => readmeLink(href, id, 'https://github.com/a/b');
  assert.equal(link('README.ko.md', 'gh:a/b'), 'https://github.com/a/b/blob/HEAD/README.ko.md');
  assert.equal(link('docs/a.md', 'gh:a/b/x/.claude'), 'https://github.com/a/b/blob/HEAD/x/.claude/docs/a.md');
  assert.equal(link('./skills/y/SKILL.md'), 'https://github.com/a/b/blob/HEAD/plugins/x/skills/y/SKILL.md');
  assert.equal(link('../../README.md#top'), 'https://github.com/a/b/blob/HEAD/README.md#top');
  assert.equal(link('/docs/a.md'), 'https://github.com/a/b/blob/HEAD/docs/a.md');
  assert.equal(link('#install', 'gh:a/b'), 'https://github.com/a/b#install');
  assert.equal(link('#install'), 'https://github.com/a/b/tree/HEAD/plugins/x#install');
  assert.equal(link('https://example.com/a'), 'https://example.com/a');
  assert.equal(link('mailto:a@b.c'), 'mailto:a@b.c');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x']) assert.equal(link(bad), null, bad);
  for (const href of ['a.md', '#install', '/a']) assert.equal(readmeLink(href, 'gh:a/b', null), null, href);
});
