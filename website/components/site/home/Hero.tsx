import Link from 'next/link';
import { CommandBox } from '@/components/site/CommandBox';

export function Hero() {
  return (
    <section className="home-hero">
      <h1>
        One configuration for <em>all your AI coding tools.</em>
      </h1>
      <p>
        Claude Code, Cursor, Codex and the rest each keep their own harness: MCP servers, skills, instructions and
        permissions in their own files. harness-kit keeps one <code>harness.yaml</code> and writes each tool&apos;s files
        from it.
      </p>
      <div className="home-cta">
        <CommandBox command="brew install --cask harnessprotocol/tap/harness-kit" />
        <Link href="/docs/getting-started/installation">Read the docs</Link>
      </div>
      <details className="home-more">
        <summary>Other ways to install</summary>
        <div>
          <span>CLI: <code>brew install harnessprotocol/tap/harness-kit</code></span>
          <span>Claude Code plugins: <code>/plugin marketplace add harnessprotocol/harness-kit</code></span>
        </div>
      </details>
    </section>
  );
}
