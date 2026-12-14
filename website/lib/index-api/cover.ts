// What a marketplace cover is drawn from. Repo and item names are third-party text: an avatar
// address is built only for GitHub, and a picture is loaded only from our own image host.
// No relative imports: scripts/index-api.test.mjs loads this file directly with Node.

const OWNER_REPO = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/[A-Za-z0-9._-]{1,100}$/;

/** The repo owner's GitHub avatar, or null when the repo name is not one. */
export function avatarUrl(repo: unknown): string | null {
  const owner = typeof repo === 'string' ? OWNER_REPO.exec(repo)?.[1] : undefined;
  return owner ? `https://github.com/${owner}.png?size=160` : null;
}

/** Where the index keeps its copies of listing pictures (packages/index-service, IMAGE_PUBLIC_URL). */
const IMAGE_URL = process.env.NEXT_PUBLIC_IMAGE_URL ?? 'https://images.harnesskit.ai';

/** A picture or license file of our own copies, or null for any other address. */
export function coverImageUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 1000) return null;
  try {
    const url = new URL(value);
    return !url.username && !url.password && url.href.startsWith(`${IMAGE_URL}/covers/`) ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * How a loaded image sits in a cover: `fill` crops it to the frame, `fit` shows it whole on a
 * tinted ground, `skip` falls back to the drawn cover (icons, badges, very tall or wide strips).
 */
export function imageFit(width: number, height: number): 'fill' | 'fit' | 'skip' {
  if (width < 320 || height < 120) return 'skip';
  const ratio = width / height;
  if (ratio < 1 || ratio > 4) return 'skip';
  return ratio >= 1.6 && ratio <= 2.3 ? 'fill' : 'fit';
}

/**
 * Two letters for an item with no avatar. An MCP Registry name is `reverse.domain/server`, and
 * many servers are just `mcp`, so the letters come from the domain's last label.
 */
export function initials(name: string): string {
  const head = name.split('/')[0] ?? '';
  const label = head.split('.').filter(Boolean).pop() ?? '';
  return label.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase() || '?';
}

/** A stable stream of numbers from 0 to 1 for a string: the same item always draws the same cover. */
export function seeded(key: string): () => number {
  let state = 2166136261;
  for (let i = 0; i < key.length; i++) state = Math.imul(state ^ key.charCodeAt(i), 16777619);
  return () => {
    state = Math.imul(state ^ (state >>> 15), 2246822519) + 0x6d2b79f5;
    return ((state >>> 0) % 1000) / 1000;
  };
}
