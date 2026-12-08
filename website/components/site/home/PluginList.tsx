import Link from 'next/link';
import market from '@/lib/marketplace/marketplace.generated.json';

export function PluginList() {
  const plugins = market.plugins as { slug: string; name: string; description: string }[];
  return (
    <section className="home-sec home-plugins">
      <h2>{plugins.length} plugins, installed from the marketplace</h2>
      <p>
        For Claude Code today. Each one is a set of skills you can read before you install it.{' '}
        <Link href="/marketplace">Browse the marketplace</Link>
      </p>
      <ul>
        {plugins.map((p) => (
          <li key={p.slug}>
            <b>{p.name}</b>
            <span>{p.description}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
