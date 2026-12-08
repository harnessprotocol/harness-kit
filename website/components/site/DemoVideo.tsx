'use client';
import { useState } from 'react';

/**
 * Poster first. The MP4 is not requested until the visitor presses play.
 * Without JavaScript the <noscript> link opens the file directly.
 */
export function DemoVideo({ className = '' }: { className?: string }) {
  const [playing, setPlaying] = useState(false);
  return (
    <div className={`site-video ${className}`}>
      {playing ? (
        <video src="/media/demo.mp4" poster="/media/demo-poster.jpg" autoPlay muted loop playsInline controls />
      ) : (
        <button type="button" onClick={() => setPlaying(true)} aria-label="Play the demo, 25 seconds">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/media/demo-poster.jpg"
            alt="harness-kit's Machine screen: the tools in a grid, with the cells that differ highlighted (sample data)"
            width={1280}
            height={800}
          />
          <span className="site-video-play">
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor" /></svg>
            Watch the 25-second demo
          </span>
        </button>
      )}
      <noscript>
        <a href="/media/demo.mp4">Watch the 25-second demo (MP4)</a>
      </noscript>
    </div>
  );
}
