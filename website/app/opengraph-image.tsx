import { ImageResponse } from 'next/og';

export const dynamic = 'force-static';
export const alt = 'Harness Kit — One configuration for all your AI coding tools';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function Image() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#171412',
          fontFamily: 'system-ui, sans-serif',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        {/* Logo mark */}
        <div
          style={{
            width: 72,
            height: 72,
            borderRadius: 16,
            background: '#131215',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 28,
          }}
        >
          {/* PROVISIONAL mark — mirrors HarnessKitLogo.tsx; redesign planned */}
          <svg width="72" height="72" viewBox="0 0 32 32" fill="none">
            <g stroke="#2E9BE6" strokeWidth="2.8" strokeLinecap="round">
              <path d="M9 9.5 C 15 11, 17.5 13.5, 19.4 14.9" />
              <path d="M9 22.5 C 15 21, 17.5 18.5, 19.4 17.1" />
            </g>
            <circle cx="9" cy="9.5" r="1.9" fill="#2E9BE6" />
            <circle cx="9" cy="22.5" r="1.9" fill="#2E9BE6" />
            <circle cx="22" cy="16" r="3.3" fill="#2E9BE6" />
          </svg>
        </div>

        {/* Headline */}
        <div
          style={{
            fontSize: 64,
            fontWeight: 600,
            color: '#efeae3',
            letterSpacing: -2,
            marginBottom: 20,
            textAlign: 'center',
            maxWidth: 900,
            lineHeight: 1.08,
          }}
        >
          One configuration for all your AI coding tools
        </div>

        {/* Sub-headline */}
        <div
          style={{
            fontSize: 22,
            color: '#a8a095',
            textAlign: 'center',
            maxWidth: 600,
            lineHeight: 1.4,
          }}
        >
          harness-kit
        </div>

        {/* Tool pills */}
        <div style={{ display: 'flex', gap: 10, marginTop: 40 }}>
          {['Claude Code', 'Cursor', 'Codex', 'Copilot', 'Gemini CLI'].map((tool) => (
            <div
              key={tool}
              style={{
                padding: '6px 14px',
                borderRadius: 9999,
                background: '#26221f',
                color: '#8cc4f2',
                fontSize: 14,
                fontWeight: 500,
                display: 'flex',
              }}
            >
              {tool}
            </div>
          ))}
        </div>

        {/* Domain */}
        <div style={{ position: 'absolute', bottom: 28, color: '#4b5563', fontSize: 14 }}>
          harnesskit.ai
        </div>
      </div>
    ),
    { ...size },
  );
}
