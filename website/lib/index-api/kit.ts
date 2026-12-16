// The add command for a selection (specs/marketplace-kit/spec.md, K-1 to K-6). Everything here
// comes from a third party and ends up in a command someone pastes into a shell, so a value that
// is not plainly safe leaves its item out. Only type imports: node and vitest load this directly.
import type { IndexDetail, IndexItem } from './client';

export const CLI_COMMAND = 'npx @harnessprotocol/cli add';

/** Where each tool reads a project's skills. Pinned to core by packages/core/__tests__/kit/website.test.ts. */
export const SKILL_FOLDERS: Array<{ folder: string; tools: Array<[id: string, label: string]> }> = [
  { folder: '.claude/skills', tools: [['claude-code', 'Claude Code']] },
  {
    folder: '.agents/skills',
    tools: [
      ['codex', 'OpenAI Codex'], ['grok-cli', 'Grok Build CLI'], ['antigravity', 'Antigravity'], ['zed', 'Zed'],
      ['cline', 'Cline'], ['goose', 'Goose'], ['kilo', 'Kilo Code'], ['kiro', 'Kiro'], ['qwen', 'Qwen Code'], ['amp', 'Amp'],
    ],
  },
  { folder: '.github/skills', tools: [['copilot-vscode', 'GitHub Copilot']] },
  { folder: '.cursor/skills', tools: [['grok-build', 'Grok Build']] },
  { folder: '.opencode/skills', tools: [['opencode', 'OpenCode']] },
  { folder: '.windsurf/skills', tools: [['devin', 'Devin']] },
  { folder: '.gemini/skills', tools: [['gemini', 'Gemini CLI']] },
  { folder: '.junie/skills', tools: [['junie', 'Junie']] },
];

// No spaces, quotes or anything a shell acts on, so the command needs no quoting.
const SAFE_ID = /^gh:[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}(\/[A-Za-z0-9._-]+)*$/;
const DIGEST = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;

export type KitInput = { id: string } & ({ detail: IndexDetail } | { detail: null; problem: 'gone' | 'error' });

export interface KitItem {
  id: string;
  name: string;
  /** `<id>@<first 32 of the digest>`, as the command takes it. */
  ref: string;
  source: string;
  digest: string;
  detail: IndexDetail;
}

export interface Kit {
  items: KitItem[];
  left: Array<{ id: string; reason: string }>;
  command: string | null;
  yaml: string | null;
}

function reasonOrItem({ id, ...input }: KitInput): { reason: string } | Omit<KitItem, 'name'> {
  if (!input.detail) {
    return { reason: input.problem === 'gone' ? 'No longer in the index.' : 'Could not be loaded from the index.' };
  }
  const { detail } = input;
  const result = candidate(id, detail.item.kind, detail.blocked, detail.latest?.record);
  return 'reason' in result ? result : { ...result, detail };
}

function candidate(id: string, kind: IndexItem['kind'], blocked: boolean, record?: NonNullable<IndexDetail['latest']>['record'] | null): { reason: string } | Omit<KitItem, 'name' | 'detail'> {
  if (blocked) return { reason: 'On the blocklist.' };
  if (kind === 'mcp-server') return { reason: 'MCP servers can’t be added with the command yet.' };
  if (kind !== 'skill') return { reason: 'Only skills can be added with the command so far.' };
  if (!record) return { reason: 'No signed version yet.' };
  if (!SAFE_ID.test(id) || id.slice(3).split('/').some((part) => part === '.' || part === '..')) {
    return { reason: 'Its path has characters that can’t go into a command safely.' };
  }
  const { itemId, repo, commit, digest, path = '' } = record;
  if (
    itemId !== id || record.kind !== 'skill' || !repo || !commit || !digest || !COMMIT.test(commit) || !DIGEST.test(digest) ||
    id !== (path ? `gh:${repo}/${path}` : `gh:${repo}`)
  ) {
    return { reason: 'The index does not say where to download it.' };
  }
  if (!entryName(id.slice(3) + '@' + commit)) return { reason: 'No entry name can be made from its folder name.' };
  return { id, ref: `${id}@${digest.slice(0, 32)}`, source: `${id.slice(3)}@${commit}`, digest };
}

/** Undefined indicates an older index. Never infer eligibility from a scan. */
export function kitReason(item: IndexItem): string | null | undefined {
  if (item.kind === 'skill' && !item.kit) return undefined;
  const result = candidate(item.id, item.kind, item.kit?.blocked ?? false, item.kit?.record);
  return 'reason' in result ? result.reason : null;
}

/** Stable rounds preserve the current sort within each repo and keep every eligible result. */
export function readySkills(items: IndexItem[]): IndexItem[] {
  const rounds: IndexItem[][] = [];
  const counts = new Map<string, number>();
  for (const item of items) {
    if (kitReason(item) !== null) continue;
    const repo = item.id.split('/').slice(0, 2).join('/').toLowerCase();
    const round = counts.get(repo) ?? 0;
    (rounds[round] ??= []).push(item);
    counts.set(repo, round + 1);
  }
  return rounds.flat();
}

/** The same entry name the command derives, from the item's folder or repo. */
function entryName(source: string): string {
  const folder = source.slice(0, source.lastIndexOf('@')).split('/').pop()!;
  return folder.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-/, '').slice(0, 64).replace(/-$/, '');
}

export function buildKit(inputs: KitInput[]): Kit {
  const items: KitItem[] = [];
  const left: Kit['left'] = [];
  const names = new Set<string>();
  for (const input of inputs) {
    const result = reasonOrItem(input);
    if ('reason' in result) {
      left.push({ id: input.id, reason: result.reason });
      continue;
    }
    const base = entryName(result.source);
    let name = base;
    for (let n = 2; names.has(name); n += 1) name = `${base.slice(0, 61)}-${n}`;
    names.add(name);
    items.push({ ...result, name });
  }
  if (items.length === 0) return { items, left, command: null, yaml: null };
  const command = [CLI_COMMAND, ...items.map((item) => item.ref)].join(' \\\n  ');
  const yaml = [
    'skills:',
    ...items.flatMap((item) => [`  - name: "${item.name}"`, `    source: "${item.source}"`, '    integrity:', `      sha256: "${item.digest}"`]),
  ].join('\n');
  return { items, left, command, yaml };
}

export interface KitSummary {
  access: Array<{ label: string; found: number; unknown: number; names: string[] }>;
  context: Array<{ label: string; tokens: number; unknown: number }>;
}

/** Combined reach and cost. An unknown value is counted, never taken as zero or "none". */
export function kitSummary(items: KitItem[]): KitSummary {
  const access = (
    [['shell', 'Shell commands'], ['network', 'Network calls'], ['files', 'File access'], ['env', 'Environment variables']] as const
  ).map(([field, label]) => {
    const values = items.map((item) => item.detail.facts?.access[field] ?? 'unknown');
    const names = field === 'env' ? [...new Set(items.flatMap((item) => item.detail.facts?.access.envNames ?? []))].sort() : [];
    return { label, found: values.filter((v) => v === 'found').length, unknown: values.filter((v) => v === 'unknown').length, names };
  });
  const context = ([['startTokens', 'At session start'], ['useTokens', 'If every skill is used']] as const).map(([field, label]) => {
    const values = items.map((item) => item.detail.facts?.context[field]);
    const known = values.filter((v): v is number => typeof v === 'number');
    return { label, tokens: known.reduce((sum, v) => sum + v, 0), unknown: values.length - known.length };
  });
  return { access, context };
}

export function kitHref(ids: string[]): string {
  const qs = new URLSearchParams(ids.map((id) => ['id', id])).toString();
  return qs ? `/marketplace/kit?${qs}` : '/marketplace/kit';
}
