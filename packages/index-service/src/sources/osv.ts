// OSV.dev malware advisories (https://google.github.io/osv.dev/post-v1-querybatch/). Malicious-package
// reports carry ids starting "MAL-" (the OpenSSF malicious-packages feed). Only package names and
// versions are sent, never item content.
const QUERYBATCH = "https://api.osv.dev/v1/querybatch";
/** OSV accepts at most 1,000 queries per batch. */
export const OSV_BATCH_MAX = 1000;

export interface PackageRef {
  registryType: "npm" | "pypi";
  identifier: string;
  version?: string;
}

const ECOSYSTEM: Record<PackageRef["registryType"], string> = { npm: "npm", pypi: "PyPI" };
const MAL_ID = /^MAL-[0-9]{4}-[0-9A-Za-z-]{1,40}$/;

const ADVISORY_ID = /^[A-Z]{2,12}-[0-9A-Za-z-]{1,60}$/;

/** Every advisory id for each package, in the order given. Throws as malwareAdvisories does. */
export async function advisories(
  fetchFn: typeof globalThis.fetch,
  pkgs: PackageRef[],
  signal?: AbortSignal,
  timeoutMs = 20_000,
): Promise<string[][]> {
  const out: string[][] = [];
  for (let i = 0; i < pkgs.length; i += OSV_BATCH_MAX) {
    const batch = pkgs.slice(i, i + OSV_BATCH_MAX);
    const queries = batch.map((p) => ({ package: { name: p.identifier, ecosystem: ECOSYSTEM[p.registryType] }, ...(p.version ? { version: p.version } : {}) }));
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await fetchFn(QUERYBATCH, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ queries }),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`OSV returned ${res.status}`);
    }
    const body: unknown = await res.json();
    const results = body && typeof body === "object" ? (body as Record<string, unknown>).results : undefined;
    if (!Array.isArray(results) || results.length !== batch.length) throw new Error("OSV response has an unexpected shape");
    for (const r of results) {
      const vulns = r && typeof r === "object" ? (r as Record<string, unknown>).vulns : undefined;
      const ids = Array.isArray(vulns) ? vulns.map((v) => (v && typeof v === "object" ? (v as Record<string, unknown>).id : undefined)) : [];
      out.push(ids.filter((id): id is string => typeof id === "string" && ADVISORY_ID.test(id)));
    }
  }
  return out;
}

/**
 * The malware advisory ids for each package, in the order given. A package with a version is
 * matched for that version only; one without is matched for any version. Throws when OSV does
 * not answer with one result per query: a failed check is never read as "no advisories".
 */
export async function malwareAdvisories(
  fetchFn: typeof globalThis.fetch,
  pkgs: PackageRef[],
  signal?: AbortSignal,
  timeoutMs = 20_000,
): Promise<string[][]> {
  return (await advisories(fetchFn, pkgs, signal, timeoutMs)).map((ids) => ids.filter((id) => MAL_ID.test(id)));
}
