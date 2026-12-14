// The selection and comparison logic (specs/marketplace-kit/spec.md). Each test names its
// criterion. Run: node --test scripts/compare.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_TRAY, addToTray, compareHref, idsFromSearch, isItemId, parseTray, removeFromTray } from '../lib/index-api/tray.ts';
import { compareRows, copyGroups } from '../lib/index-api/compare.ts';

const entry = (n) => ({ id: `gh:a/b/s${n}`, name: `s${n}`, kind: 'skill' });

const detail = (over = {}) => ({
  item: { id: 'gh:a/b', kind: 'skill', name: 'b', description: '', sources: [], firstSeen: '2026-01-01T00:00:00Z', ...over.item },
  current: { digest: 'd', files: 2, installedDigest: over.installed ?? 'i' },
  blocked: false,
  scan: 'scan' in over ? over.scan : { status: 'no-findings', criticalCount: 0, warningCount: 0, scannedFiles: 2, totalFiles: 2, findings: [] },
  facts: 'facts' in over ? over.facts : {
    context: { startTokens: 10, useTokens: 900, mcp: false },
    access: { shell: 'none-found', network: 'found', files: 'none-found', env: 'found', envNames: ['API_TOKEN'] },
  },
});

const row = (rows, label) => rows.find((r) => r.label === label);

test('C-2: a stored selection is restored, and damaged storage is ignored', () => {
  assert.deepEqual(parseTray(JSON.stringify([entry(1)])), [entry(1)]);
  for (const raw of [null, '', 'nonsense', '{}', '[null,1,"x",{"id":"../etc"}]']) assert.deepEqual(parseTray(raw), []);
});

test('C-3: the selection stops at 20 and says so', () => {
  const full = addToTray([], Array.from({ length: MAX_TRAY }, (_, i) => entry(i)));
  assert.equal(full.full, false);
  const over = addToTray(full.tray, [entry(99)]);
  assert.equal(over.tray.length, MAX_TRAY);
  assert.equal(over.full, true);
  assert.equal(addToTray(full.tray, [entry(1)]).full, false);
  assert.equal(removeFromTray(full.tray, entry(1).id).length, MAX_TRAY - 1);
});

test('C-4: a shared link round-trips ids, including spaces and slashes, and drops bad ones', () => {
  const ids = ['gh:a/b/skills/pdf tools', 'mcp:io.github.x/server'];
  assert.deepEqual(idsFromSearch(compareHref(ids).split('?')[1]), ids);
  assert.deepEqual(idsFromSearch('id=javascript:alert(1)&id=gh:a&id=gh:a/../b&id=gh:a/b&id=gh:a/b'), ['gh:a/b']);
  assert.equal(isItemId('gh:a/b‮'), false);
  assert.equal(isItemId(`gh:a/${'b'.repeat(500)}`), false);
});

test('C-8: context cost and access come before every other row', () => {
  const groups = compareRows([detail()]).map((r) => r.group);
  assert.deepEqual([...new Set(groups)], ['Context cost', 'Access', 'About']);
});

test('C-9: both costs are labelled estimates', () => {
  const rows = compareRows([detail()]);
  for (const label of ['At session start', 'On use']) {
    assert.match(row(rows, label).cells[0].text, /^about .* tokens$/);
    assert.match(row(rows, label).cells[0].note, /estimate/);
  }
});

test('C-10: access reads found or none found, never no or safe', () => {
  const rows = compareRows([detail()]);
  assert.equal(row(rows, 'Shell commands').cells[0].text, 'none found');
  assert.equal(row(rows, 'Network calls').cells[0].text, 'found');
  assert.deepEqual(row(rows, 'Environment variables').cells[0].list, ['API_TOKEN']);
  assert.doesNotMatch(JSON.stringify(rows), /\bsafe\b|"no"/i);
});

test('C-11: what cannot be worked out is unknown, never zero or none found', () => {
  const rows = compareRows([detail({ facts: null, scan: null })]);
  for (const label of ['At session start', 'On use', 'Shell commands', 'Network calls', 'File access', 'Environment variables', 'Scan findings', 'Last update']) {
    assert.equal(row(rows, label).cells[0].text, 'unknown', label);
  }
  const notScanned = detail({ scan: { status: 'not-scanned', criticalCount: 0, warningCount: 0, scannedFiles: 0, totalFiles: 1, findings: [] } });
  assert.equal(row(compareRows([notScanned]), 'Scan findings').cells[0].text, 'unknown');
});

test('C-12: kind, license, update, files, findings and every marketplace are shown', () => {
  const sources = ['topic', ...Array.from({ length: 30 }, (_, i) => `listed-by:gh:o/r${i}`), 'listed-by:gh:bad repo'];
  const scan = { status: 'warnings', criticalCount: 0, warningCount: 1, scannedFiles: 1, totalFiles: 2, findings: [{ category: 'x', severity: 'warning', message: 'Pipes to a shell' }] };
  const rows = compareRows([detail({ item: { license: 'MIT', lastActivity: '2026-12-01T00:00:00Z', sources }, scan })]);
  assert.equal(row(rows, 'Kind').cells[0].text, 'Skill');
  assert.equal(row(rows, 'License').cells[0].text, 'MIT');
  assert.equal(row(rows, 'Last update').cells[0].text, 'Dec 1, 2026');
  assert.equal(row(rows, 'Files').cells[0].text, '2');
  assert.deepEqual(row(rows, 'Scan findings').cells[0], { text: '1 warning', tone: 'found', list: ['Pipes to a shell'], note: '1 of 2 files read' });
  assert.equal(row(rows, 'Listed in').cells[0].list.length, 30);
});

test('C-13: a row differs only when items show different things, and unknown is never hidden', () => {
  const rows = compareRows([detail(), detail({ item: { kind: 'plugin' } })]);
  assert.equal(row(rows, 'Kind').differs, true);
  assert.equal(row(rows, 'Files').differs, false);
  assert.equal(row(rows, 'Last update').differs, true);
});

test('C-14: identical installed files are reported as copies', () => {
  assert.deepEqual(copyGroups([detail({ installed: 'x' }), detail({ installed: 'y' }), detail({ installed: 'x' })]), [[0, 2]]);
  assert.deepEqual(copyGroups([detail({ installed: 'x' }), detail({ installed: 'y' })]), []);
});

test('C-15: rows keep the items in the order given', () => {
  const a = detail({ item: { license: 'MIT' } });
  const b = detail({ item: { license: 'GPL-3.0' } });
  assert.deepEqual(row(compareRows([a, b]), 'License').cells.map((c) => c.text), ['MIT', 'GPL-3.0']);
  assert.deepEqual(row(compareRows([b, a]), 'License').cells.map((c) => c.text), ['GPL-3.0', 'MIT']);
});
