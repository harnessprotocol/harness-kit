'use client';

import { useState } from 'react';

/** An owner's avatar, with initials behind it until it loads or when there is none. */
export function Avatar({ src, label, className }: { src: string | null; label: string; className: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  return (
    <span
      className={`relative inline-grid shrink-0 place-items-center overflow-hidden rounded-[24%] font-bold text-fd-foreground ${className}`}
      style={{ background: 'var(--bg-surface)' }}
      aria-hidden="true"
    >
      {(!src || loaded !== src) && label}
      {src && failed !== src && (
        // eslint-disable-next-line @next/next/no-img-element -- static export: no image optimizer
        <img
          src={src}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          // An image can finish loading before React attaches its handlers.
          ref={(img) => {
            if (!img?.complete) return;
            if (img.naturalWidth === 0) setFailed(src);
            else setLoaded(src);
          }}
          onLoad={() => setLoaded(src)}
          onError={() => setFailed(src)}
          // A transparent avatar needs a ground, but only once it has arrived.
          className="absolute inset-0 size-full object-cover"
          style={loaded === src ? { background: 'var(--bg-surface)' } : undefined}
        />
      )}
    </span>
  );
}
