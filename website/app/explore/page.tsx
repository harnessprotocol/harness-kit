import Link from 'next/link';
import { SiteNav } from '@/components/site/SiteNav';
import { SiteFooter } from '@/components/site/SiteFooter';
import { LiveWindow } from '@/components/site/explore/LiveWindow';

export const metadata = { title: 'Explore' };

export default function ExplorePage() {
  return (
    <div className="home explore">
      <SiteNav />
      <main className="explore-wrap">
        <header className="explore-head">
          <h1>Click around the app.</h1>
          <Link href="/#install" className="home-btn">Install</Link>
        </header>
        <LiveWindow />
      </main>
      <SiteFooter />
    </div>
  );
}
