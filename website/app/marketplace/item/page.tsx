import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SiteNav } from '@/components/site/SiteNav';
import { SiteFooter } from '@/components/site/SiteFooter';
import { IndexItemFromQuery } from '@/components/marketplace/IndexItemDetail';

export const metadata: Metadata = {
  title: 'Marketplace item',
  description: 'An item from the harness-kit marketplace index.',
  // Every item shares this HTML, so IndexItemFromQuery sets the canonical link and og:url is left out.
  alternates: { canonical: null },
  openGraph: { siteName: 'Harness Kit', type: 'website', images: '/opengraph-image' },
};

// The index holds tens of thousands of items, so the static export cannot render one page each.
// Popular ones have one under item/[...path]. This page shows any item: it reads ?id= in the
// browser and asks the index API.
export default function IndexItemPage() {
  return (
    <main className="min-h-screen">
      <SiteNav />
      <section className="mx-auto max-w-[1240px] px-6 pb-24 pt-8 sm:px-10">
        <Suspense fallback={<p className="text-sm text-fd-muted-foreground">Loading…</p>}>
          <IndexItemFromQuery />
        </Suspense>
      </section>
      <SiteFooter />
    </main>
  );
}
