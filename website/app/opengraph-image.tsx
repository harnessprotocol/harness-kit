import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';

export const dynamic = 'force-static';
export const alt = 'Harness Kit: One configuration for all your AI coding tools';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

// "Field" colours, mirrored from app/site-theme.css (dark variant).
const PINE = '#0f1f15';
const PAPER = '#eaf3e6';
const MUTED = '#a9bcae';
const LIME = '#c6f06a';

// Satori can't read woff2 or variable fonts, so the share image embeds static TTFs
// of the site face (Schibsted Grotesk, OFL; licence in assets/fonts/OFL.txt).
const fontDir = join(process.cwd(), 'assets/fonts');

export default async function Image() {
  const [medium, extraBold] = await Promise.all([
    readFile(join(fontDir, 'SchibstedGrotesk-Medium.ttf')),
    readFile(join(fontDir, 'SchibstedGrotesk-ExtraBold.ttf')),
  ]);

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          background: PINE,
          padding: '72px 80px',
          fontFamily: 'Schibsted Grotesk',
        }}
      >
        {/* Wordmark: the hyphen is the cursor bar. Mirrors HarnessKitLogo.tsx. */}
        <div style={{ display: 'flex', alignItems: 'center', color: PAPER, fontSize: 44, fontWeight: 800 }}>
          harness
          <div style={{ width: 34, height: 15, borderRadius: 8, background: LIME, margin: '6px 4px 0' }} />
          kit
        </div>

        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ fontSize: 80, fontWeight: 800, color: PAPER, lineHeight: 1.02, letterSpacing: -2.5 }}>
            One configuration for
          </div>
          <div style={{ fontSize: 80, fontWeight: 800, color: LIME, lineHeight: 1.02, letterSpacing: -2.5 }}>
            all your AI coding tools.
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            color: MUTED,
            fontSize: 24,
            fontWeight: 500,
          }}
        >
          <div style={{ display: 'flex' }}>One harness.yaml for Claude Code, Cursor, Codex and the rest.</div>
          <div style={{ display: 'flex' }}>harnesskit.ai</div>
        </div>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: 'Schibsted Grotesk', data: medium, weight: 500, style: 'normal' },
        { name: 'Schibsted Grotesk', data: extraBold, weight: 800, style: 'normal' },
      ],
    },
  );
}
