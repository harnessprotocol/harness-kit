// Rows of the side-by-side comparison. Cost and access come first; a value that cannot be worked
// out reads "unknown", and nothing here ranks one item above another.
// Only type imports: node tests load this file directly.
import type { IndexDetail } from './client';

export interface Cell {
  text: string;
  /** A second line under the value. */
  note?: string;
  /** Every entry is shown; nothing is collapsed. */
  list?: string[];
  tone?: 'found' | 'unknown';
}

export type RowGroup = 'Context cost' | 'Access' | 'About';

export interface Row {
  group: RowGroup;
  label: string;
  cells: Cell[];
  /** False when every compared item shows the same thing. */
  differs: boolean;
}

const KINDS: Record<string, string> = { plugin: 'Plugin', skill: 'Skill', workflow: 'Workflow', 'mcp-server': 'MCP server' };
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;

const UNKNOWN: Cell = { text: 'unknown', tone: 'unknown' };
const count = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const day = (iso: string | undefined): Cell => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  if (Number.isNaN(at)) return UNKNOWN;
  return { text: new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) };
};

function cost(detail: IndexDetail, field: 'startTokens' | 'useTokens'): Cell {
  const context = detail.facts?.context;
  const n = context?.[field];
  if (typeof n !== 'number') return UNKNOWN;
  return {
    text: `about ${n.toLocaleString('en-US')} tokens`,
    note: context!.mcp ? 'estimate, plus MCP tools (unknown)' : 'estimate',
  };
}

function access(detail: IndexDetail, field: 'shell' | 'network' | 'files' | 'env'): Cell {
  const value = detail.facts?.access[field];
  if (value === 'none-found') return { text: 'none found' };
  if (value !== 'found') return UNKNOWN;
  const names = field === 'env' ? detail.facts!.access.envNames : [];
  return { text: 'found', tone: 'found', ...(names.length ? { list: names } : {}) };
}

function findings(detail: IndexDetail): Cell {
  const scan = detail.scan;
  if (!scan || scan.status === 'not-scanned') return { ...UNKNOWN, note: 'not scanned' };
  const notes = scan.findings.filter((f) => f.severity === 'info').length;
  const counts = [
    scan.criticalCount ? `${scan.criticalCount} critical` : '',
    scan.warningCount ? count(scan.warningCount, 'warning') : '',
    notes ? count(notes, 'note') : '',
  ].filter(Boolean);
  const serious = scan.findings.filter((f) => f.severity === 'critical' || f.severity === 'warning');
  const messages = [...new Set(serious.map((f) => f.message).filter(Boolean))];
  return {
    text: counts.join(', ') || 'none found',
    ...(scan.criticalCount || scan.warningCount ? { tone: 'found' as const } : {}),
    ...(messages.length ? { list: messages } : {}),
    ...(scan.scannedFiles < scan.totalFiles ? { note: `${scan.scannedFiles} of ${count(scan.totalFiles, 'file')} read` } : {}),
  };
}

function marketplaces(detail: IndexDetail): Cell {
  const repos = detail.item.sources
    .filter((s) => s.startsWith('listed-by:gh:'))
    .map((s) => s.slice('listed-by:gh:'.length))
    .filter((r) => REPO.test(r));
  return repos.length ? { text: count(repos.length, 'marketplace'), list: repos } : { text: 'none found' };
}

const ROWS: Array<[RowGroup, string, (d: IndexDetail) => Cell]> = [
  ['Context cost', 'At session start', (d) => cost(d, 'startTokens')],
  ['Context cost', 'On use', (d) => cost(d, 'useTokens')],
  ['Access', 'Shell commands', (d) => access(d, 'shell')],
  ['Access', 'Network calls', (d) => access(d, 'network')],
  ['Access', 'File access', (d) => access(d, 'files')],
  ['Access', 'Environment variables', (d) => access(d, 'env')],
  ['About', 'Kind', (d) => ({ text: KINDS[d.item.kind] ?? d.item.kind })],
  ['About', 'License', (d) => (d.item.license ? { text: d.item.license } : { text: 'none found' })],
  ['About', 'Last update', (d) => day(d.item.lastActivity)],
  ['About', 'Files', (d) => (d.current ? { text: d.current.files.toLocaleString('en-US') } : UNKNOWN)],
  ['About', 'Scan findings', findings],
  ['About', 'Listed in', marketplaces],
];

/** One cell per detail, in the given order. */
export function compareRows(details: IndexDetail[]): Row[] {
  return ROWS.map(([group, label, read]) => {
    const cells = details.map(read);
    // Two unknowns are not known to be the same, so an unknown row is never hidden.
    const differs = cells.some((c) => c.tone === 'unknown') || new Set(cells.map((c) => JSON.stringify(c))).size > 1;
    return { group, label, cells, differs };
  });
}

/** Sets of items whose installed files are identical, as their positions. */
export function copyGroups(details: IndexDetail[]): number[][] {
  const groups = new Map<string, number[]>();
  details.forEach((d, i) => {
    const digest = d.current?.installedDigest;
    if (digest) groups.set(digest, [...(groups.get(digest) ?? []), i]);
  });
  return [...groups.values()].filter((g) => g.length > 1);
}
