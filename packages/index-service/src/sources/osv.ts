// OSV.dev malware advisories (https://google.github.io/osv.dev/post-v1-querybatch/). Malicious-package
// reports carry ids starting "MAL-" (the OpenSSF malicious-packages feed). Only package names and
// versions are sent, never item content.
const QUERYBATCH = "https://api.osv.dev/v1/querybatch";
/** OSV accepts at most 1,000 queries per batch. */
export const OSV_BATCH_MAX = 1000;
const MAX_PAGES = 10;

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
  const query = (p: PackageRef) => ({ package: { name: p.identifier, ecosystem: ECOSYSTEM[p.registryType] }, ...(p.version ? { version: p.version } : {}) });
  const ask = async (queries: object[]): Promise<Array<Record<string, unknown>>> => {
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
    if (!Array.isArray(results) || results.length !== queries.length) throw new Error("OSV response has an unexpected shape");
    return results.map((r) => (r && typeof r === "object" ? (r as Record<string, unknown>) : {}));
  };
  const out: string[][] = pkgs.map(() => []);
  for (let i = 0; i < pkgs.length; i += OSV_BATCH_MAX) {
    let pending = pkgs.slice(i, i + OSV_BATCH_MAX).map((p, j) => ({ index: i + j, query: query(p) as Record<string, unknown> }));
    for (let page = 0; pending.length > 0; page++) {
      // More pages than this is an answer we cannot read in full, so the check has not run.
      if (page >= MAX_PAGES) throw new Error("OSV returned too many pages");
      const results = await ask(pending.map((p) => p.query));
      const next: typeof pending = [];
      results.forEach((r, j) => {
        const { index, query: asked } = pending[j];
        for (const v of Array.isArray(r.vulns) ? r.vulns : []) {
          const id = v && typeof v === "object" ? (v as Record<string, unknown>).id : undefined;
          if (typeof id === "string" && ADVISORY_ID.test(id)) out[index].push(id);
        }
        if (typeof r.next_page_token === "string" && r.next_page_token) next.push({ index, query: { ...asked, page_token: r.next_page_token } });
      });
      pending = next;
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
