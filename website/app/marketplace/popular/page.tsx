import type { Metadata } from 'next';
import Link from 'next/link';
import { SiteNav } from '@/components/site/SiteNav';
import { SiteFooter } from '@/components/site/SiteFooter';
import { popularItems } from '@/lib/index-api/popular';
import { itemPath } from '@/lib/index-api/popular-path';

export const metadata: Metadata = {
  title: 'Popular plugins and skills',
  description: 'The plugins and skills for AI coding tools from highly starred GitHub repositories, one per repository.',
};

// Plain links, so that a crawler can reach every static item page.
export default function PopularPage() {
  return (
    <main className="min-h-screen">
      <SiteNav />
      <section className="mx-auto max-w-[1240px] px-6 pb-24 pt-14 sm:px-10">
        <h1 className="mb-4 text-3xl font-bold text-fd-foreground">Popular plugins and skills</h1>
        <p className="mb-10 max-w-[720px] text-[16px] leading-relaxed text-fd-muted-foreground">
          One item from each of {popularItems.length.toLocaleString('en-US')} highly starred repositories in the index, most GitHub stars first. Stars belong to
          the repository and are not a safety check: each page shows the scan result. <Link href="/marketplace">Search the full marketplace</Link>.
        </p>
        <ul className="m-0 grid list-none gap-x-8 gap-y-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
          {popularItems.map((item) => (
            <li key={item.id} className="min-w-0">
              <Link href={itemPath(item.id)!} prefetch={false} className="block truncate font-medium text-fd-foreground">
                {item.name}
              </Link>
              <span className="block truncate text-[13px] text-fd-muted-foreground">{item.repo}</span>
            </li>
          ))}
        </ul>
      </section>
      <SiteFooter />
    </main>
  );
}
