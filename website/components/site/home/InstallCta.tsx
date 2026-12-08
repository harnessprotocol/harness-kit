import Link from 'next/link';
import { CommandBox } from '@/components/site/CommandBox';

export function InstallCta() {
  return (
    <section className="home-sec home-end">
      <h2>Try it on your own machine.</h2>
      <CommandBox command="brew install --cask harnessprotocol/tap/harness-kit" />
      <p>
        Free and open source. The app is not yet notarized, so macOS asks you to confirm the first launch.{' '}
        <Link href="/docs/getting-started/installation">How</Link>
      </p>
    </section>
  );
}
