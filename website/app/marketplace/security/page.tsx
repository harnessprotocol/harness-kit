import type { Metadata } from 'next';
import Link from 'next/link';
import { SiteNav } from '@/components/site/SiteNav';
import { SiteFooter } from '@/components/site/SiteFooter';
import { SecurityNotices } from '@/components/marketplace/SecurityNotices';
import { API_URL } from '@/lib/index-api/client';

export const metadata: Metadata = {
  title: 'Security notices',
  description: 'Items blocked from the harness-kit marketplace index, with the date and reason for each.',
};

const link = 'text-fd-foreground underline-offset-4 hover:underline';

export default function SecurityNoticesPage() {
  return (
    <main className="min-h-screen">
      <SiteNav />
      <section className="mx-auto max-w-[820px] px-6 pb-24 pt-14 sm:px-10">
        <h1 className="mb-6 text-3xl font-bold text-fd-foreground">Security notices</h1>
        <div className="mb-10 flex flex-col gap-4 text-[16px] leading-relaxed text-fd-muted-foreground">
          <p>Items on this list are blocked. harness-kit will not install them. Each entry gives the date and the reason.</p>
          <p>
            Automated checks scan every item for known risky patterns. A card marked &ldquo;Flagged by automated checks&rdquo; has not been
            reviewed yet, and a flag alone is not a finding of harm. A person reviews flagged items and blocks the harmful ones. An item the
            MCP Registry removes, or that an advisory database lists as malware, is blocked without waiting for a review.
          </p>
          <p>Automated checks find known patterns. They do not certify an item.</p>
          <p>
            To report an item,{' '}
            <a href="https://github.com/harnessprotocol/harness-kit/issues/new?title=Security%20report" className={link} target="_blank" rel="noreferrer">
              open an issue
            </a>
            . The list below is also published{' '}
            <a href={`${API_URL}/api/v1/blocklist`} className={link} target="_blank" rel="noreferrer">
              signed
            </a>
            , for tools that check it.
          </p>
        </div>
        <h2 className="mb-4 text-xl font-bold text-fd-foreground">Blocked items</h2>
        <SecurityNotices />
        <p className="mt-12 text-sm text-fd-muted-foreground">
          <Link href="/marketplace" className={link}>
            Back to the marketplace
          </Link>
        </p>
      </section>
      <SiteFooter />
    </main>
  );
}
