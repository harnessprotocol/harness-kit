/**
 * A link from an item's README, as GitHub would open it: a relative one points into the
 * repository, next to the README. Null for a link that is not http(s) or mailto, or that cannot
 * be placed. `repoUrl` is the repository on GitHub, or null when unknown.
 */
export function readmeLink(href: string, id: string, repoUrl: string | null): string | null {
  const prefix = repoUrl && `gh:${repoUrl.slice('https://github.com/'.length)}`;
  const placed = repoUrl && prefix && (id === prefix || id.startsWith(`${prefix}/`));
  const folder = placed ? id.slice(prefix.length).split('/').map(encodeURIComponent).join('/') : '';
  try {
    // A section of the README itself: GitHub shows it on the folder's page.
    if (href.startsWith('#')) return placed ? new URL(href, folder ? `${repoUrl}/tree/HEAD${folder}` : repoUrl).href : null;
    const root = placed ? `${repoUrl}/blob/HEAD/` : undefined;
    // GitHub reads a leading slash as the repository's root. '//host' stays another host.
    const url = root && /^\/(?!\/)/.test(href) ? new URL(`.${href}`, root) : new URL(href, placed ? `${repoUrl}/blob/HEAD${folder}/` : undefined);
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}
