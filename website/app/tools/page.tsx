import type { Metadata } from 'next';
import { SiteNav } from '@/components/site/SiteNav';
import { SiteFooter } from '@/components/site/SiteFooter';
import { ToolSupport } from '@/components/site/home/ToolSupport';

export const metadata: Metadata = {
  title: 'Tool support',
  description: 'What harness-kit writes for each AI coding tool.',
};

export default function ToolsPage() {
  return (
    <div className="home">
      <SiteNav />
      <main className="home-wrap">
        <ToolSupport />
      </main>
      <SiteFooter />
    </div>
  );
}
