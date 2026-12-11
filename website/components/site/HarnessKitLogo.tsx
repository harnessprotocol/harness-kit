/**
 * Brand marks for harnesskit.ai ("Field" identity, chosen 2026-12-08).
 *
 * - Wordmark: "harness-kit" in Schibsted Grotesk 800, the hyphen drawn as a rounded
 *   bar in the accent colour. The bar is a terminal cursor: it blinks a few times on
 *   load (never with reduced motion), then rests.
 * - HarnessKitLogo: the standalone mark, "Rail" (chosen 2026-12-11). Two columns of
 *   tool tiles, one per surface, with a lime rail running through every row: one
 *   config reaching every tool. The bottom-right tile is hollow, a gap the rail can fill.
 *   Used beside the wordmark in the nav, and alone in the favicon and app icon.
 *
 * The mark is duplicated by hand in app/icon.svg, apps/desktop/src-tauri/icons/icon.svg
 * (master for the desktop icon set; see DESIGN.md) and the desktop sidebar
 * (apps/desktop/src/layouts/AppLayout.tsx). Update all four together.
 */

interface HarnessKitLogoProps {
  className?: string;
  /** Draw the mark on its pine tile, as in the favicon and app icon. */
  tile?: boolean;
}

export function HarnessKitLogo({ className = 'size-6', tile = false }: HarnessKitLogoProps) {
  const tileFill = tile ? '#eaf3e6' : 'currentColor';
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" className={className} aria-hidden="true">
      {tile && <rect width="40" height="40" rx="9" fill="#0f1f15" />}
      <g fill={tileFill}>
        <rect x="8" y="8" width="6" height="6" rx="2" />
        <rect x="8" y="17" width="6" height="6" rx="2" />
        <rect x="8" y="26" width="6" height="6" rx="2" />
        <rect x="26" y="8" width="6" height="6" rx="2" />
        <rect x="26" y="17" width="6" height="6" rx="2" />
      </g>
      <rect x="27" y="27" width="4" height="4" rx="1.3" fill="none" stroke={tileFill} strokeWidth="2" />
      <rect x="17" y="5" width="6" height="30" rx="3" fill={tile ? '#c6f06a' : 'var(--site-accent)'} />
    </svg>
  );
}

interface WordmarkProps {
  className?: string;
}

/** "harness-kit" with the cursor hyphen. Size it with font-size on className. */
export function Wordmark({ className = '' }: WordmarkProps) {
  return (
    <span className={`hk-wordmark ${className}`}>
      harness
      <span className="hk-cursor" aria-hidden="true" />
      <span className="sr-only">-</span>
      kit
    </span>
  );
}
