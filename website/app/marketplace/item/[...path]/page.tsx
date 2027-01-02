import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SiteNav } from '@/components/site/SiteNav';
import { SiteFooter } from '@/components/site/SiteFooter';
import { IndexItemDetail } from '@/components/marketplace/IndexItemDetail';
import { KIND_LABEL } from '@/lib/index-api/client';
import { popularItem, popularItems } from '@/lib/index-api/popular';
import { idFromPath } from '@/lib/index-api/popular-path';

type Props = { params: Promise<{ path: string[] }> };

// A static export needs at least one path. This one is not a page: it renders as not found.
const NONE = { path: ['none'] };

export const dynamicParams = false;

export function generateStaticParams() {
  return popularItems.length > 0 ? popularItems.map((i) => ({ path: i.id.slice('gh:'.length).split('/') })) : [NONE];
}

async function findItem({ params }: Props) {
  const id = idFromPath(`/marketplace/item/${(await params).path.join('/')}`);
  return id ? popularItem(id) : undefined;
}

/** One line, cut at a word: search results show about 160 characters. */
function summary(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= 160 ? line : `${line.slice(0, 159).replace(/\s+\S*$/, '')}…`;
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const item = await findItem(props);
  if (!item) return { title: 'Not found', robots: { index: false } };
  return {
    title: `${item.name} by ${item.repo?.split('/')[0]}: ${KIND_LABEL[item.kind].toLowerCase()} for AI coding tools`,
    description: summary(item.description),
  };
}

export default async function PopularItemPage(props: Props) {
  const item = await findItem(props);
  if (!item) notFound();
  return (
    <main className="min-h-screen">
      <SiteNav />
      <section className="mx-auto max-w-[1240px] px-6 pb-24 pt-8 sm:px-10">
        <IndexItemDetail id={item.id} initial={item} />
        <p className="mt-16 text-sm text-fd-muted-foreground">
          <Link href="/marketplace/popular">All popular plugins and skills</Link>
        </p>
      </section>
      <SiteFooter />
    </main>
  );
}
