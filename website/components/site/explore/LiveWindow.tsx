'use client';

import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import Link from 'next/link';
import captured from './screens.json';

// The desktop app as a page: real screens, with hotspots where the app's own
// controls sit. screens.json and the images come from `pnpm demo:stills` in
// apps/desktop. A narrow window scrolls sideways; `pan` is where each screen
// starts, in percent of the screen's width.

type Name = keyof typeof captured;

const SCREENS: Record<Name, { tab: Name; alt: string; pan: number }> = {
  machine: { tab: 'machine', alt: 'Grid of resources by tool, with gaps and differences marked', pan: 49 },
  compare: { tab: 'compare', alt: 'The github server: where each copy lives and how they differ', pan: 50 },
  copy: { tab: 'copy', alt: 'Copying the postgres server from Claude Code to Grok Build', pan: 50 },
  copied: { tab: 'copy', alt: 'The grid after postgres was copied to Grok Build', pan: 50 },
  drift: { tab: 'drift', alt: 'Files that no longer match harness.yaml, each with its diff', pan: 50 },
  preview: { tab: 'drift', alt: 'Preview of every file the fix will write', pan: 25 },
  fixed: { tab: 'drift', alt: 'No drift detected', pan: 34 },
  profile: { tab: 'profile', alt: 'The harness.yaml editor', pan: 17 },
  marketplace: { tab: 'marketplace', alt: 'A plugin with its security scan and install command', pan: 40 },
};

const TABS: { name: Name; label: string; docs: string }[] = [
  { name: 'machine', label: 'Machine', docs: '/docs/apps/machine' },
  { name: 'compare', label: 'Compare', docs: '/docs/apps/machine' },
  { name: 'copy', label: 'Copy', docs: '/docs/apps/machine' },
  { name: 'drift', label: 'Drift', docs: '/docs/apps/machine' },
  { name: 'profile', label: 'Profile', docs: '/docs/concepts/harness-protocol' },
  { name: 'marketplace', label: 'Plugins', docs: '/docs/plugins/overview' },
];

/** The sidebar links are on most screens; they need no marker to be found. */
const SIDEBAR = new Set(['machine', 'profile', 'marketplace']);

export function LiveWindow() {
  const [current, setCurrent] = useState<Name>('machine');
  const screen = SCREENS[current];
  const docs = TABS.find((t) => t.name === screen.tab)!.docs;
  const view = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const images = useRef<Partial<Record<Name, HTMLImageElement | null>>>({});
  const wanted = useRef<Name>('machine');
  const keepFocus = useRef(false);

  // Swap only once the next image can paint, so a slow one never shows black.
  function go(name: Name) {
    wanted.current = name;
    const show = () => {
      if (wanted.current === name) setCurrent(name);
    };
    const image = images.current[name];
    if (image) image.decode().then(show, show);
    else show();
  }

  function press(name: Name, event: MouseEvent) {
    // A keyboard press has no click count. Its hotspot is about to unmount.
    keepFocus.current = event.detail === 0;
    go(name);
  }

  useLayoutEffect(() => {
    if (view.current && pane.current) view.current.scrollLeft = (pane.current.offsetWidth * SCREENS[current].pan) / 100;
    if (!keepFocus.current) return;
    keepFocus.current = false;
    const next = pane.current?.querySelector<HTMLButtonElement>('.live-spot.is-marked')
      ?? pane.current?.querySelector<HTMLButtonElement>('.live-spot');
    next?.focus();
  }, [current]);

  return (
    <div className="live">
      <div className="live-window" ref={view}>
        <div className="live-pane" ref={pane}>
          {(Object.keys(SCREENS) as Name[]).map((name) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={name}
              ref={(node) => { images.current[name] = node; }}
              fetchPriority={name === 'machine' ? 'high' : 'low'}
              src={`/media/explore/${name}.webp`}
              alt={name === current ? SCREENS[name].alt : ''}
              width={2560}
              height={1600}
              className={name === current ? 'is-on' : undefined}
            />
          ))}
          {captured[current].spots.filter((spot) => spot.to !== current).map((spot) => {
            const [left, top, width, height] = spot.rect;
            return (
              <button
                key={`${current}-${spot.to}`}
                type="button"
                className={[
                  'live-spot',
                  !SIDEBAR.has(spot.to) && 'is-marked',
                  // A grid cell is much wider than what it shows: mark the value, not the edge.
                  (spot.to === 'compare' || (spot.to === 'copy' && current !== 'copied')) && 'is-cell',
                ].filter(Boolean).join(' ')}
                aria-label={spot.label}
                title={spot.label}
                style={{ left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` }}
                onClick={(event) => press(spot.to as Name, event)}
              />
            );
          })}
        </div>
      </div>

      <div className="live-bar">
        <div className="live-tabs" role="group" aria-label="Screens">
          {TABS.map((t) => (
            <button key={t.name} type="button" aria-pressed={screen.tab === t.name} onClick={() => go(t.name)}>
              {t.label}
            </button>
          ))}
        </div>
        <p>
          Sample data. <Link href={docs}>Docs</Link>
        </p>
      </div>
      <p className="sr-only" aria-live="polite">{screen.alt}</p>
    </div>
  );
}
