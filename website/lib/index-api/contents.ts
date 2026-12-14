// What a plugin holds (specs/marketplace-contents/spec.md). The API's numbers are read as
// untrusted: anything that is not a whole count is unknown.

export const CONTENT_FILTERS = ['mods', 'commands', 'agents', 'hooks'] as const;
export type ContentFilter = (typeof CONTENT_FILTERS)[number];

export const CONTENT_LABEL = {
  mods: 'Mods',
  commands: 'Commands',
  agents: 'Agents',
  hooks: 'Hooks',
  skills: 'Skills',
  mcpServers: 'MCP servers',
} as const;
type ContentType = keyof typeof CONTENT_LABEL;

export interface ContentCounts {
  counts: Record<ContentFilter, number>;
  unchecked: number;
}

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);

export const contentFilter = (v: string | null): ContentFilter | '' => CONTENT_FILTERS.find((f) => f === v) ?? '';

export function readContentCounts(body: unknown): ContentCounts | null {
  const b = body as { counts?: Record<string, unknown>; unchecked?: unknown } | null;
  const unchecked = count(b?.unchecked);
  if (!b?.counts || unchecked === null) return null;
  const counts = {} as Record<ContentFilter, number>;
  for (const f of CONTENT_FILTERS) {
    const n = count(b.counts[f]);
    if (n === null) return null;
    counts[f] = n;
  }
  return { counts, unchecked };
}

export interface Inside {
  found: Array<{ type: ContentType; label: string; count: number }>;
  /** Types whose declaration could not be read. */
  unread: string[];
  mod: boolean;
}

/** Whether the record shows nothing that runs on its own: every one of these counted, and zero. */
export function runsNothing(contents: unknown): boolean {
  const stored = contents as Record<string, unknown> | null | undefined;
  return ['hooks', 'mods', 'mcpServers'].every((t) => stored?.[t] === 0);
}

/** Null when nothing was recorded for this version: "not checked yet", never "none". */
export function inside(contents: unknown): Inside | null {
  if (!contents || typeof contents !== 'object') return null;
  const stored = contents as Record<string, unknown>;
  const found: Inside['found'] = [];
  const unread: string[] = [];
  for (const type of Object.keys(CONTENT_LABEL) as ContentType[]) {
    const n = count(stored[type]);
    if (n === null) unread.push(CONTENT_LABEL[type]);
    else if (n > 0) found.push({ type, label: CONTENT_LABEL[type], count: n });
  }
  return { found, unread, mod: found.some((f) => f.type === 'mods') };
}
