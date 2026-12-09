import './global.css';
import { RootProvider } from 'fumadocs-ui/provider/next';
import { JetBrains_Mono, Schibsted_Grotesk } from 'next/font/google';
import type { ReactNode } from 'react';

// One family for text and display; site-theme.css points --font-display at it.
const sans = Schibsted_Grotesk({ subsets: ['latin'], variable: '--font-sans' });
const code = JetBrains_Mono({ subsets: ['latin'], variable: '--font-code' });

export const metadata = {
  metadataBase: new URL('https://harnesskit.ai'),
  title: {
    template: '%s | Harness Kit',
    default: 'Harness Kit: One configuration for all your AI coding tools',
  },
  description: 'One harness.yaml for Claude Code, Cursor, Codex and the rest. Open source.',
  openGraph: {
    title: 'Harness Kit: One configuration for all your AI coding tools',
    description: 'One harness.yaml for Claude Code, Cursor, Codex and the rest. Open source.',
    url: 'https://harnesskit.ai',
    siteName: 'Harness Kit',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Harness Kit: One configuration for all your AI coding tools',
    description: 'One harness.yaml for Claude Code, Cursor, Codex and the rest. Open source.',
  },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
};

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${sans.variable} ${code.variable}`}
      suppressHydrationWarning
    >
      <body className="font-sans antialiased">
        <RootProvider
          theme={{
            defaultTheme: 'light',
            attribute: 'class',
          }}
          search={{
            options: { type: 'static' },
          }}
        >
          {children}
        </RootProvider>
      </body>
    </html>
  );
}
