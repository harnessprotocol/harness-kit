import type { MetadataRoute } from 'next';
import { getAllPlugins, getAllProfiles } from '@/lib/marketplace/data';
import { source } from '@/lib/source';

export const dynamic = 'force-static';
export const baseUrl = 'https://harnesskit.ai';

// Addresses only: search engines ignore a lastmod that changes on every build.
// Left out on purpose: /marketplace/item, /compare and /kit, which are empty without ?id=.
export default function sitemap(): MetadataRoute.Sitemap {
  const paths = [
    '',
    '/explore',
    '/tools',
    '/marketplace',
    '/marketplace/harness-kit',
    '/marketplace/security',
    ...getAllPlugins().map((p) => `/marketplace/${p.slug}`),
    ...getAllProfiles().map((p) => `/marketplace/profiles/${p.slug}`),
    '/docs/changelog',
    ...source.getPages().map((page) => page.url),
  ];
  return paths.map((path) => ({ url: `${baseUrl}${path}` }));
}
