/**
 * A link from an item's README, as GitHub would open it: a relative one points into the
 * repository, next to the README. `repoUrl` is the repository on GitHub and `folder` the item's
 * folder in it, or null when unknown. Null for a link that is not http(s) or cannot be placed.
 */
export function readmeLink(href: string, repoUrl: string | null, folder: string | null): string | null {
  const root = repoUrl !== null && folder !== null ? `${repoUrl}/blob/HEAD/` : undefined;
  try {
    // GitHub reads a leading slash as the repository's root. '//host' stays another host.
    const url = root && /^\/(?!\/)/.test(href) ? new URL(`.${href}`, root) : new URL(href, root && (folder ? `${root}${folder}/` : root));
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}
