import { getSurface } from "@harness-kit/core";
import type { ConfigStore, HarnessResourceKind, SurfaceId } from "@harness-kit/core";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-07" → "Dec 7, 2026". Calendar arithmetic only, so no timezone shifts the day. */
export function formatVerifiedDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${month} ${Number(match[3])}, ${match[1]}` : iso;
}

/** The host of a vendor URL, for a short link label. */
export function docHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * The deprecated-format month (YYYY-MM) of the store that holds `file`, or
 * undefined. The store with the longest path that ends the file's path wins,
 * so `profile/mcp.json` is not mistaken for `.vscode/mcp.json`.
 */
export function deprecatedAfterFor(
  surfaceId: SurfaceId,
  scope: "user" | "project",
  file: string,
): string | undefined {
  let best: ConfigStore | undefined;
  for (const store of getSurface(surfaceId).stores) {
    if (store.scope !== scope) continue;
    const paths = [store.path, ...Object.values(store.pathByPlatform ?? {})].filter(
      (p): p is string => typeof p === "string",
    );
    for (const path of paths) {
      if (!file.endsWith(`/${path}`) && file !== path) continue;
      if (!best || path.length > best.path.length) best = { ...store, path };
    }
  }
  return best?.deprecatedAfter;
}

/**
 * Whether a write of `kind` at `scope` to `surfaceId` went to a trust-gated
 * store. The store is the one whose path ends the planned change's path (the
 * planner already picked it); the longest matching path wins. No match means
 * no note: a note for a store the write did not touch would be wrong.
 */
export function writesToTrustGatedStore(
  surfaceId: SurfaceId,
  kind: HarnessResourceKind,
  scope: "user" | "project",
  changedPaths: readonly string[],
): boolean {
  let best: { length: number; gated: boolean } | undefined;
  for (const store of getSurface(surfaceId).stores) {
    if (store.kind !== kind || store.scope !== scope) continue;
    const paths = [store.path, ...Object.values(store.pathByPlatform ?? {})].filter(
      (p): p is string => typeof p === "string",
    );
    for (const path of paths) {
      if (!changedPaths.some((changed) => changed === path || changed.endsWith(`/${path}`))) continue;
      if (!best || path.length > best.length) best = { length: path.length, gated: store.trustGated === true };
    }
  }
  return best?.gated ?? false;
}

/** Link labels for a surface's docs: the host, plus the last path segment where two links share a host. */
export function docLabels(urls: readonly string[]): string[] {
  const hosts = urls.map(docHost);
  return urls.map((url, i) => {
    if (hosts.filter((h) => h === hosts[i]).length < 2) return hosts[i];
    try {
      const last = new URL(url).pathname.split("/").filter(Boolean).pop();
      return last ? `${hosts[i]}/${last}` : hosts[i];
    } catch {
      return url;
    }
  });
}
