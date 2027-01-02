// Addresses of the static item pages: /marketplace/item/<owner>/<repo>[/<path in the repo>].

const SEGMENT = /^(?!\.{1,2}$)[\w.-]+$/;

/** The static page's path for a GitHub item id, or null for an id that cannot have one. */
export function itemPath(id: string): string | null {
  if (!id.startsWith('gh:')) return null;
  const parts = id.slice(3).split('/');
  return parts.length >= 2 && parts.every((p) => SEGMENT.test(p)) ? `/marketplace/item/${parts.join('/')}` : null;
}

/** The item id behind a static item path, or null for any other path. */
export function idFromPath(path: string): string | null {
  const id = path.startsWith('/marketplace/item/') ? `gh:${path.slice('/marketplace/item/'.length)}` : '';
  return itemPath(id) ? id : null;
}
