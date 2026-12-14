// The visitor's selection of items to compare. It lives in their browser only. Ids arrive from
// storage and from shared links, so both are validated. No relative imports: node tests load this.

export const MAX_TRAY = 20;
export const MAX_COMPARE = 4;

export interface TrayItem {
  id: string;
  name: string;
  kind: string;
}

// Control, bidi and invisible characters: the index never stores them in an id.
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/;

/** `gh:<owner>/<repo>[/<path>]` or `mcp:<name>`, as the index API accepts them. */
export function isItemId(id: unknown): id is string {
  if (typeof id !== 'string' || id.length > 500 || HIDDEN.test(id)) return false;
  const segments = id.startsWith('gh:') ? id.slice(3).split('/') : id.startsWith('mcp:') ? id.slice(4).split('/') : [];
  if (segments.length < (id.startsWith('gh:') ? 2 : 1)) return false;
  return segments.every((s) => s !== '' && s !== '.' && s !== '..');
}

export function parseTray(raw: string | null): TrayItem[] {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const out = new Map<string, TrayItem>();
  for (const entry of value) {
    if (out.size === MAX_TRAY) break;
    const { id, name, kind } = (entry ?? {}) as Record<string, unknown>;
    if (!isItemId(id) || out.has(id)) continue;
    out.set(id, { id, name: typeof name === 'string' && name ? name.slice(0, 200) : id, kind: typeof kind === 'string' ? kind.slice(0, 20) : '' });
  }
  return [...out.values()];
}

/** Adds each item not already there, up to MAX_TRAY. `full` says at least one did not fit. */
export function addToTray(tray: TrayItem[], items: TrayItem[]): { tray: TrayItem[]; full: boolean } {
  const next = [...tray];
  let full = false;
  for (const item of items) {
    if (!isItemId(item.id) || next.some((t) => t.id === item.id)) continue;
    if (next.length >= MAX_TRAY) full = true;
    else next.push({ id: item.id, name: item.name, kind: item.kind });
  }
  return { tray: next, full };
}

export const removeFromTray = (tray: TrayItem[], id: string): TrayItem[] => tray.filter((t) => t.id !== id);

/** The ids of a shared selection link. */
export function idsFromSearch(search: string): string[] {
  const ids = new URLSearchParams(search).getAll('id').filter(isItemId);
  return [...new Set(ids)].slice(0, MAX_TRAY);
}

export function compareHref(ids: string[]): string {
  const qs = new URLSearchParams(ids.filter(isItemId).map((id) => ['id', id])).toString();
  return qs ? `/marketplace/compare?${qs}` : '/marketplace/compare';
}
