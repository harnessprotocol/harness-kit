import { SiteNav } from '@/components/site/SiteNav';
import { SiteFooter } from '@/components/site/SiteFooter';
import { DemoVideo } from '@/components/site/DemoVideo';
import { Hero } from '@/components/site/home/Hero';
import { YamlTransform } from '@/components/site/home/YamlTransform';
import { ProofPoints } from '@/components/site/home/ProofPoints';
import { ToolSupport } from '@/components/site/home/ToolSupport';
import { PluginList } from '@/components/site/home/PluginList';
import { InstallCta } from '@/components/site/home/InstallCta';

export default function HomePage() {
  return (
    <div className="home">
      <SiteNav />
      <main className="home-wrap">
        <Hero />
        <YamlTransform />
        <section className="home-demo" aria-label="Demo">
          <DemoVideo />
          <p className="home-cap">The desktop app on a demo machine. Sample data.</p>
        </section>
        <ProofPoints />
        <ToolSupport />
        <PluginList />
        <InstallCta />
      </main>
      <SiteFooter />
    </div>
  );
}
