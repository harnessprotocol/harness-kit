import Link from 'next/link';
import { Wordmark } from '@/components/site/HarnessKitLogo';

export function SiteFooter() {
  return (
    <footer className="relative bg-fd-card/60">
      <div className="mx-auto grid max-w-6xl gap-12 px-6 py-12 text-sm sm:grid-cols-5">
        {/* Brand */}
        <div className="sm:col-span-2">
          <div className="mb-3 text-fd-foreground">
            <Wordmark className="text-[19px]" />
          </div>
          <p className="text-fd-muted-foreground leading-relaxed max-w-xs">
            One configuration for all your AI coding tools. Open source under Apache-2.0, built on an open spec.
          </p>
        </div>
        {/* Product */}
        <div>
          <h5 className="mb-3 font-semibold text-fd-foreground text-xs uppercase tracking-widest">Product</h5>
          <ul className="space-y-2 text-fd-muted-foreground">
            <li><Link href="/docs/getting-started/installation" className="transition-colors hover:text-fd-foreground no-underline">Get started</Link></li>
            <li><Link href="/explore" className="transition-colors hover:text-fd-foreground no-underline">Explore</Link></li>
            <li><Link href="/marketplace" className="transition-colors hover:text-fd-foreground no-underline">Marketplace</Link></li>
            <li><Link href="/tools" className="transition-colors hover:text-fd-foreground no-underline">Supported tools</Link></li>
          </ul>
        </div>
        {/* Community */}
        <div>
          <h5 className="mb-3 font-semibold text-fd-foreground text-xs uppercase tracking-widest">Community</h5>
          <ul className="space-y-2 text-fd-muted-foreground">
            <li>
              <a href="https://github.com/harnessprotocol/harness-kit" className="transition-colors hover:text-fd-foreground no-underline" target="_blank" rel="noreferrer">GitHub</a>
            </li>
            <li><a href="https://github.com/harnessprotocol/harness-kit/issues/new/choose" className="transition-colors hover:text-fd-foreground no-underline" target="_blank" rel="noreferrer">Report a bug</a></li>
            <li><a href="https://github.com/harnessprotocol/harness-kit/blob/main/CONTRIBUTING.md" className="transition-colors hover:text-fd-foreground no-underline" target="_blank" rel="noreferrer">Contribute</a></li>
          </ul>
        </div>
        {/* Contact */}
        <div>
          <h5 className="mb-3 font-semibold text-fd-foreground text-xs uppercase tracking-widest">Contact</h5>
          <ul className="space-y-2 text-fd-muted-foreground">
            <li><a href="mailto:contact@harnesskit.ai" className="transition-colors hover:text-fd-foreground no-underline">contact@harnesskit.ai</a></li>
            <li><a href="https://github.com/harnessprotocol/harness-kit/security/policy" className="transition-colors hover:text-fd-foreground no-underline" target="_blank" rel="noreferrer">Security Policy</a></li>
          </ul>
        </div>
      </div>
      <div className="px-6 py-5 text-center text-xs text-fd-muted-foreground">
        © {new Date().getFullYear()} Harness Kit Contributors · Apache-2.0 License
      </div>
    </footer>
  );
}
