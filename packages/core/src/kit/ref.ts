// One item of a kit command, `gh:<owner>/<repo>[/<path>]@<digest>`. Pure and strict: a
// reference that fails here never reaches a URL, a path or a shell (spec K-6).

export interface KitRef {
  itemId: string;
  /** The first 32 to 64 characters of the folder digest. */
  digest: string;
}

/** Most items one command may name, matching the website's tray. */
export const MAX_KIT_ITEMS = 20;

// 128 bits at least: a short prefix can be matched by two versions a publisher prepares.
const DIGEST = /^[0-9a-f]{32,64}$/;
const REPO = /^gh:[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}(\/|$)/;
// Control, bidi and invisible characters: they can make an id read as another one.
const UNSAFE = /[\u0000-\u001F\u007F-\u009F؜​‎‏‪-‮⁠-⁤⁦-⁩﻿]/;

export function parseKitRef(text: string): KitRef | null {
  const at = text.lastIndexOf("@");
  if (at < 0) return null;
  const itemId = text.slice(0, at);
  const digest = text.slice(at + 1);
  if (!DIGEST.test(digest) || itemId.length > 500 || UNSAFE.test(itemId) || !REPO.test(itemId)) return null;
  if (itemId.slice(3).split("/").some((part) => part === "" || part === "." || part === "..")) return null;
  return { itemId, digest };
}
