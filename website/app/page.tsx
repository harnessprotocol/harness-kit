import { SiteNav } from '@/components/site/SiteNav';
import { SiteFooter } from '@/components/site/SiteFooter';
import { DemoVideo } from '@/components/site/DemoVideo';
import { Hero } from '@/components/site/home/Hero';
import { ToolStrip } from '@/components/site/home/ToolStrip';
import { YamlTransform } from '@/components/site/home/YamlTransform';
import { Install } from '@/components/site/home/Install';

export default function HomePage() {
  return (
    <div className="home">
      <SiteNav />
      <main className="home-wrap">
        <Hero />
        <section className="home-stage" aria-label="Demo">
          <DemoVideo />
          <p className="home-cap">The desktop app on a demo machine. Sample data.</p>
        </section>
        <ToolStrip />
        <YamlTransform />
        <Install />
      </main>
      <SiteFooter />
    </div>
  );
}
