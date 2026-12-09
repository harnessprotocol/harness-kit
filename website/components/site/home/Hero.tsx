import { CopyButton } from '@/components/site/CopyButton';
import { SETUP_PROMPT } from './prompt';

export const RELEASES_URL = 'https://github.com/harnessprotocol/harness-kit/releases/latest';

export function Hero() {
  return (
    <section className="home-hero">
      <h1>
        One configuration for <em>all your AI coding tools.</em>
      </h1>
      <div className="home-hero-row">
        <p>Write your MCP servers, skills and rules once. harness-kit writes each tool&apos;s own files.</p>
        <div className="home-acts">
          <a className="home-btn" href="#install">Download for Mac</a>
          <CopyButton className="home-btn is-quiet" text={SETUP_PROMPT} label="Copy setup prompt" />
        </div>
      </div>
    </section>
  );
}
