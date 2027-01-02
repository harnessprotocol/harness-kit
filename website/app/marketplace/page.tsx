import type { Metadata } from 'next';
import Link from 'next/link';
import { SiteNav } from '@/components/site/SiteNav';
import { SiteFooter } from '@/components/site/SiteFooter';
import { IndexBrowser } from '@/components/marketplace/IndexBrowser';
import { getAllPlugins, getAllProfiles } from '@/lib/marketplace/data';
import { loadSnapshot } from '@/lib/index-api/client';

export const metadata: Metadata = {
  title: 'Marketplace',
  description: 'Plugins, skills and MCP servers from across the ecosystem, indexed from GitHub and the MCP Registry.',
};

export default async function MarketplacePage() {
  // The first page, fetched once at build so the static HTML shows cards before the API answers.
  const snapshot = await loadSnapshot();
  const plugins = getAllPlugins();
  const profiles = getAllProfiles();

  return (
    <main className="min-h-screen">
      <SiteNav />
      <section className="mx-auto max-w-[1360px] px-6 pb-20 pt-14 sm:px-10">
        <IndexBrowser snapshot={snapshot} />
        <p className="mt-12 text-sm text-fd-muted-foreground">
          <Link href="/marketplace/harness-kit" className="text-fd-foreground no-underline hover:underline">
            All {plugins.length} harness-kit plugins and {profiles.length} profiles
          </Link>
          <span className="mx-2 opacity-40">·</span>
          Listings come from public repositories and are not endorsements.{' '}
          <a
            href="https://github.com/harnessprotocol/harness-kit/issues/new?title=Remove%20a%20listing"
            className="text-fd-foreground no-underline hover:underline"
            target="_blank"
            rel="noreferrer"
          >
            Request removal
          </a>
          <span className="mx-2 opacity-40">·</span>
          <Link href="/marketplace/popular" className="text-fd-foreground no-underline hover:underline">
            Popular plugins and skills
          </Link>
          <span className="mx-2 opacity-40">·</span>
          <Link href="/marketplace/security" className="text-fd-foreground no-underline hover:underline">
            Security notices
          </Link>
        </p>
      </section>
      <SiteFooter />
    </main>
  );
}
