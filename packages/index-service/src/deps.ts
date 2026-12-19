// The packages an archive pins, read from its lockfiles without installing anything, and the
// advisories that name them (SC-22 to SC-25). Version ranges are never resolved.
import { advisories, type PackageRef } from "./sources/osv.js";

export interface PinnedPackage {
  registryType: "npm" | "pypi";
  identifier: string;
  version: string;
}

export interface DependencyReport {
  /** `not-pinned`: a manifest with no lockfile. `not-checked`: the advisory lookup failed. */
  status: "none" | "not-pinned" | "checked" | "not-checked";
  pinned: number;
  malware: Array<PinnedPackage & { ids: string[] }>;
  vulnerable: Array<PinnedPackage & { ids: string[] }>;
  checkedAt?: string;
  truncated?: true;
}

export const MAX_PINNED = 5000;
const MAX_LOCK_BYTES = 8 * 1024 * 1024;
const MAX_LISTED = 100;
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]{0,100}\/)?[a-z0-9][a-z0-9._~-]{0,213}$/i;
const VERSION = /^[0-9][0-9A-Za-z.+-]{0,63}$/;

const record = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

type Add = (registryType: "npm" | "pypi", identifier: unknown, version: unknown) => void;

function npmLock(text: string, add: Add): void {
  const data = record(JSON.parse(text));
  const packages = record(data?.packages);
  if (packages) {
    for (const [path, raw] of Object.entries(packages)) {
      const at = path.lastIndexOf("node_modules/");
      const entry = record(raw);
      if (at === -1 || !entry || entry.link === true) continue;
      add("npm", typeof entry.name === "string" ? entry.name : path.slice(at + "node_modules/".length), entry.version);
    }
    return;
  }
  const walk = (deps: unknown, depth: number) => {
    if (depth > 20) return;
    for (const [name, raw] of Object.entries(record(deps) ?? {})) {
      add("npm", name, record(raw)?.version);
      walk(record(raw)?.dependencies, depth + 1);
    }
  };
  walk(data?.dependencies, 0);
}

function pnpmLock(text: string, add: Add): void {
  for (const line of text.split("\n")) {
    const m = /^ {2}'?\/?((?:@[^/@\s']{1,100}\/)?[^/@\s'():]{1,214})[@/](\d[0-9A-Za-z.+-]{0,63})[^:]{0,500}'?:\s*(?:\{.{0,500}\})?$/.exec(line.trimEnd());
    if (m) add("npm", m[1], m[2]);
  }
}

function yarnLock(text: string, add: Add): void {
  let name: string | undefined;
  for (const line of text.split("\n")) {
    if (!line.startsWith(" ")) {
      name = /^"?((?:@[^/@\s"]{1,100}\/)?[^@\s",:]{1,214})@/.exec(line)?.[1];
      continue;
    }
    const version = /^ {2}version:? "?([0-9A-Za-z.+-]{1,64})"?\s*$/.exec(line)?.[1];
    if (name && version) {
      add("npm", name, version);
      name = undefined;
    }
  }
}

/** poetry.lock and uv.lock share the `[[package]]` shape. */
function pythonLock(text: string, add: Add): void {
  for (const block of text.split("[[package]]").slice(1)) {
    const head = block.slice(0, 2000);
    add("pypi", /^name\s*=\s*"([^"\n]{1,100})"/m.exec(head)?.[1], /^version\s*=\s*"([^"\n]{1,64})"/m.exec(head)?.[1]);
  }
}

export function readPinned(files: Array<{ path: string; bytes: Uint8Array }>): { packages: PinnedPackage[]; unpinnedManifest: boolean; truncated: boolean } {
  const packages = new Map<string, PinnedPackage>();
  let truncated = false;
  let manifest = false;
  let locked = false;
  const add: Add = (registryType, identifier, version) => {
    if (typeof identifier !== "string" || typeof version !== "string" || !NPM_NAME.test(identifier) || !VERSION.test(version)) return;
    const key = `${registryType} ${identifier} ${version}`;
    if (packages.has(key)) return;
    if (packages.size >= MAX_PINNED) truncated = true;
    else packages.set(key, { registryType, identifier, version });
  };
  const decoder = new TextDecoder("utf-8");
  for (const file of files) {
    // Vendored packages carry their own manifests; the item's lockfile is what counts.
    if (file.path.includes("node_modules/")) continue;
    const name = file.path.slice(file.path.lastIndexOf("/") + 1);
    const read = () => decoder.decode(file.bytes.subarray(0, MAX_LOCK_BYTES));
    const parse =
      name === "package-lock.json" || name === "npm-shrinkwrap.json" ? npmLock
      : name === "pnpm-lock.yaml" ? pnpmLock
      : name === "yarn.lock" ? yarnLock
      : name === "poetry.lock" || name === "uv.lock" ? pythonLock
      : undefined;
    try {
      if (parse) {
        locked = true;
        parse(read(), add);
      } else if (/^requirements[\w.-]{0,40}\.txt$/.test(name)) {
        for (const line of read().split("\n")) {
          const clean = line.split("#")[0].trim();
          if (!clean || clean.startsWith("-")) continue;
          const pin = /^([A-Za-z0-9][A-Za-z0-9._-]{0,99})(?:\[[^\]]{0,200}\])?\s*==\s*([0-9][0-9A-Za-z.+-]{0,63})(?:\s*;.{0,200})?(?:\s+--hash=.*)?\\?$/.exec(clean);
          if (pin) add("pypi", pin[1], pin[2]);
          else manifest = true;
        }
      } else if (name === "package.json") {
        const data = record(JSON.parse(read()));
        if (Object.keys(record(data?.dependencies) ?? {}).length > 0) manifest = true;
      } else if (name === "pyproject.toml" && /^\s*dependencies\s*=|^\[tool\.poetry\.dependencies\]/m.test(read())) {
        manifest = true;
      }
    } catch {
      // An unreadable manifest is one whose versions are not pinned.
      manifest = true;
    }
  }
  return { packages: [...packages.values()], unpinnedManifest: manifest && !locked, truncated };
}

export async function checkDependencies(
  files: Array<{ path: string; bytes: Uint8Array }>,
  fetchFn: typeof globalThis.fetch | undefined,
  now: () => Date,
  signal?: AbortSignal,
): Promise<DependencyReport> {
  const { packages, unpinnedManifest, truncated } = readPinned(files);
  const base = { pinned: packages.length, malware: [], vulnerable: [], ...(truncated ? { truncated: true as const } : {}) };
  if (packages.length === 0) return { status: unpinnedManifest ? "not-pinned" : "none", ...base };
  if (!fetchFn) return { status: "not-checked", ...base };
  let found: string[][];
  try {
    found = await advisories(fetchFn, packages as PackageRef[], signal);
  } catch {
    return { status: "not-checked", ...base };
  }
  const listed = (keep: (id: string) => boolean) =>
    packages.flatMap((p, i) => {
      const ids = found[i].filter(keep);
      return ids.length > 0 ? [{ ...p, ids: ids.slice(0, 20) }] : [];
    }).slice(0, MAX_LISTED);
  return {
    status: "checked",
    ...base,
    malware: listed((id) => id.startsWith("MAL-")),
    vulnerable: listed((id) => !id.startsWith("MAL-")),
    checkedAt: now().toISOString(),
  };
}
