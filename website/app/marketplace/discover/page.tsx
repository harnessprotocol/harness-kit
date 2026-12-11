import type { Metadata } from 'next';
import { SiteNav } from '@/components/site/SiteNav';
import { SiteFooter } from '@/components/site/SiteFooter';
import { IndexBrowser } from '@/components/marketplace/IndexBrowser';

export const metadata: Metadata = {
  title: 'Discover',
  description: 'Plugins, skills, workflows and MCP servers indexed from public GitHub repositories.',
};

export default function DiscoverPage() {
  return (
    <main className="min-h-screen">
      <SiteNav />
      <section className="mx-auto max-w-6xl px-6 pb-20 pt-16">
        <h1 className="font-display mb-3 text-4xl tracking-tight text-fd-foreground">Discover</h1>
        <p className="mb-8 max-w-xl text-base leading-relaxed text-fd-muted-foreground">
          Indexed from public GitHub repositories. A listing is not an endorsement.{' '}
          <a href="https://github.com/harnessprotocol/harness-kit/issues/new?title=Remove%20a%20listing" className="underline hover:text-fd-foreground" target="_blank" rel="noreferrer">
            Request removal
          </a>
        </p>
        <IndexBrowser />
      </section>
      <SiteFooter />
    </main>
  );
}
