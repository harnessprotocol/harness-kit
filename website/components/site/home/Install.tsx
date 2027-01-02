import Link from 'next/link';
import { CopyButton } from '@/components/site/CopyButton';
import { RELEASES_URL } from './Hero';
import { SETUP_PROMPT } from './prompt';

const COMMANDS = [
  ['Try the CLI', 'Any OS with Node.js 24. Nothing to install, and it asks before it writes.', 'npx @harnessprotocol/cli'],
  ['Install the CLI', 'macOS and Linux. No Node.js needed.', 'curl -fsSL https://raw.githubusercontent.com/harnessprotocol/harness-kit/main/install-cli.sh | sh'],
] as const;

const STEPS = [
  'Installs the CLI and checks the version',
  'Finds the AI coding tools in your project',
  'Shows you what a harness.yaml would hold',
  'Previews every file change before it writes',
];

export function Install() {
  return (
    <section className="home-sec" id="install">
      <h2>
        Install it yourself, <span>or let your agent do it.</span>
      </h2>
      <div className="home-inst">
        <div className="home-agent">
          <h3>Set up with your coding agent</h3>
          <p>Paste one prompt. Your agent does the setup and asks before it writes.</p>
          <ol>
            {STEPS.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <CopyButton className="home-btn" text={SETUP_PROMPT} label="Copy setup prompt" />
          <details>
            <summary>Read the prompt first</summary>
            <pre>{SETUP_PROMPT}</pre>
          </details>
        </div>
        <div className="home-ways">
          <div className="home-way">
            <h3>Desktop app</h3>
            <p>
              Macs with Apple silicon, signed and notarized. Linux as an AppImage or .deb.{' '}
              <Link href="/docs/getting-started/installation">All options</Link>
            </p>
            <a className="home-btn is-quiet is-small" href={RELEASES_URL}>Download the app</a>
          </div>
          {COMMANDS.map(([name, blurb, cmd]) => (
            <div className="home-way" key={name}>
              <h3>{name}</h3>
              <p>{blurb}</p>
              <div className="home-cmdline">
                <code>{cmd}</code>
                <CopyButton className="home-copy" text={cmd} label="Copy" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
