'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { detailHref } from '@/lib/index-api/client';
import { idFromPath } from '@/lib/index-api/popular-path';

// An item that is no longer popular loses its static page. Its old address moves on to the
// shared page, which reads any item from the index.
export default function NotFound() {
  useEffect(() => {
    const id = idFromPath(window.location.pathname);
    if (id) window.location.replace(detailHref(id));
  }, []);
  return (
    <main className="grid min-h-screen place-items-center px-6 text-center">
      <div>
        <h1 className="mb-3 text-3xl font-bold text-fd-foreground">Page not found</h1>
        <p className="text-fd-muted-foreground">
          <Link href="/">Home</Link>
          <span className="mx-2 opacity-40">·</span>
          <Link href="/marketplace">Marketplace</Link>
        </p>
      </div>
    </main>
  );
}
