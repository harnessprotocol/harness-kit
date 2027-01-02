import generated from './popular.generated.json';
import type { IndexItem } from './client';

/** The items with a static page, most stars first: one per repository. Written by scripts/fetch-popular.mjs. */
export const popularItems = generated as IndexItem[];

export const popularItem = (id: string) => popularItems.find((i) => i.id === id);
