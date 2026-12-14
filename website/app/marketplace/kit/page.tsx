import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SiteNav } from '@/components/site/SiteNav';
import { SiteFooter } from '@/components/site/SiteFooter';
import { KitView } from '@/components/marketplace/KitView';

export const metadata: Metadata = {
  title: 'Get command',
  description: 'One command that adds the selected skills to your harness.yaml, pinned to the versions shown.',
};

// Reads ?id= in the browser, so the address is the shared link.
export default function KitPage() {
  return (
    <main className="min-h-screen">
      <SiteNav />
      <section className="mx-auto max-w-[900px] px-6 pb-24 pt-8 sm:px-10">
        <Suspense fallback={<p className="text-sm text-fd-muted-foreground">Loading…</p>}>
          <KitView />
        </Suspense>
      </section>
      <SiteFooter />
    </main>
  );
}
