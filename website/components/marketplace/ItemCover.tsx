'use client';

import { useState } from 'react';
import { imageFit, seeded } from '@/lib/index-api/cover';

// The picture at the top of a marketplace card or item page: the repo's own image when there
// is one that fits the frame, otherwise a cover drawn from the item's name and colour.

interface ItemCoverProps {
  /** Draws the same tile pattern for the same item every time. */
  seed: string;
  /** A CSS color: the topic's or the kind's. */
  hue: string;
  /** Already checked with coverImageUrl. */
  image?: string | null;
  /** What sits in the middle of a drawn cover. */
  children: React.ReactNode;
  className?: string;
}

export function ItemCover({ seed, hue, image, children, className = 'aspect-[40/21]' }: ItemCoverProps) {
  return (
    <div
      className={`relative w-full overflow-hidden ${className}`}
      style={{ background: `color-mix(in oklch, ${hue} 8%, var(--bg-elevated))` }}
    >
      <Drawn seed={seed} hue={hue}>
        {children}
      </Drawn>
      {image && <Photo key={image} src={image} hue={hue} />}
    </div>
  );
}

// Laid over the drawn cover, and shown only once it has loaded and its shape is known, so a
// missing or odd image leaves the drawn one in place.
function Photo({ src, hue }: { src: string; hue: string }) {
  const [fit, setFit] = useState<'fill' | 'fit' | 'skip' | null>(null);
  const judge = (img: HTMLImageElement) => setFit(imageFit(img.naturalWidth, img.naturalHeight));
  if (fit === 'skip') return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- static export: no image optimizer
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      // An image can finish loading before React attaches its handlers.
      ref={(img) => {
        if (img?.complete && fit === null) judge(img);
      }}
      onLoad={(e) => judge(e.currentTarget)}
      onError={() => setFit('skip')}
      className={`absolute inset-0 size-full ${fit === 'fill' ? 'object-cover' : 'object-contain p-5'} ${fit === null ? 'opacity-0' : ''}`}
      style={{ background: `color-mix(in oklch, ${hue} 8%, var(--bg-elevated))` }}
    />
  );
}

const COLUMNS = 9;
const ROWS = 6;

// Kept quiet on purpose: the tiles only hint at the item's colour, so the avatar reads first
// and a page of drawn covers does not turn into noise.
function Drawn({ seed, hue, children }: { seed: string; hue: string; children: React.ReactNode }) {
  const next = seeded(seed);
  return (
    <div
      className="absolute inset-0 grid place-items-center"
      style={{ background: `radial-gradient(120% 100% at 20% 0%, color-mix(in oklch, ${hue} 14%, var(--bg-elevated)), var(--bg-elevated) 70%)` }}
    >
      <svg viewBox="0 0 360 189" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full" aria-hidden="true">
        <g transform="rotate(-6 180 94)">
          {Array.from({ length: COLUMNS * ROWS }, (_, i) => (
            <rect
              key={i}
              x={(i % COLUMNS) * 44 - 18}
              y={Math.floor(i / COLUMNS) * 40 - 24}
              width="36"
              height="32"
              rx="8"
              fill={hue}
              opacity={(0.03 + next() * 0.07).toFixed(3)}
            />
          ))}
        </g>
      </svg>
      <div className="relative">{children}</div>
    </div>
  );
}
