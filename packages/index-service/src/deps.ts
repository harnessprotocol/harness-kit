// The packages an archive pins, read from its lockfiles without installing anything, and the
// advisories that name them (SC-22 to SC-25). Version ranges are never resolved.
import { advisories, type PackageRef } from "./sources/osv.js";

export interface PinnedPackage {
  registryType: "npm" | "pypi";
  identifier: string;
  version: string;
}

export interface DependencyReport {
  /**
   * `not-pinned`: a manifest and no pinned package. `partial`: more pins than are looked up.
   * `not-checked`: the advisory lookup failed.
   */
  status: "none" | "not-pinned" | "checked" | "partial" | "not-checked";
  /** A manifest somewhere in the item has no lockfile that covers it. */
  unpinned?: true;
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
      const version = record(raw)?.version;
      // `npm:real@1.0.0` installs another package under this name.
      const alias = typeof version === "string" ? /^npm:(.{1,214})@([^@]{1,64})$/.exec(version) : null;
      if (alias) add("npm", alias[1], alias[2]);
      else add("npm", name, version);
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
      const head = /^"?((?:@[^/@\s"]{1,100}\/)?[^@\s",:]{1,214})@(?:npm:((?:@[^/@\s"]{1,100}\/)?[^@\s",:]{1,214})@)?/.exec(line);
      // An alias installs the package named after `npm:`.
      name = head ? (head[2] ?? head[1]) : undefined;
      continue;
    }
    const version = /^ {2}version:? "?([0-9A-Za-z.+-]{1,64})"?\s*$/.exec(line)?.[1];
    if (name && version) {
      // A workspace in this repository, not a registry package.
      if (!version.endsWith("use.local")) add("npm", name, version);
      name = undefined;
    }
  }
}

/** poetry.lock and uv.lock share the `[[package]]` shape. */
function pythonLock(text: string, add: Add): void {
  for (const block of text.split("[[package]]").slice(1)) {
    const head = block.slice(0, 2000);
    // The project itself or a local folder, not a registry package.
    if (/^source\s*=\s*\{\s*(?:editable|virtual|directory|path)\b/m.test(head)) continue;
    add("pypi", /^name\s*=\s*"([^"\n]{1,100})"/m.exec(head)?.[1], /^version\s*=\s*"([^"\n]{1,64})"/m.exec(head)?.[1]);
  }
}

export function readPinned(files: Array<{ path: string; bytes: Uint8Array }>): { packages: PinnedPackage[]; unpinnedManifest: boolean; truncated: boolean } {
  const packages = new Map<string, PinnedPackage>();
  let truncated = false;
  const manifestDirs = new Set<string>();
  const lockDirs = new Set<string>();
  let loose = false;
  let seen = 0;
  const add: Add = (registryType, identifier, version) => {
    if (typeof identifier !== "string" || typeof version !== "string" || !NPM_NAME.test(identifier) || !VERSION.test(version)) return;
    seen++;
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
    const dir = file.path.slice(0, file.path.length - name.length);
    const read = () => decoder.decode(file.bytes.subarray(0, MAX_LOCK_BYTES));
    const parse =
      name === "package-lock.json" || name === "npm-shrinkwrap.json" ? npmLock
      : name === "pnpm-lock.yaml" ? pnpmLock
      : name === "yarn.lock" ? yarnLock
      : name === "poetry.lock" || name === "uv.lock" ? pythonLock
      : undefined;
    try {
      if (parse) {
        const before = seen;
        parse(read(), add);
        // A lockfile that names nothing covers nothing.
        if (seen > before) lockDirs.add(dir);
      } else if (/^requirements[\w.-]{0,40}\.txt$/.test(name)) {
        for (const line of read().split("\n")) {
          const clean = line.split("#")[0].trim();
          if (!clean || clean.startsWith("-")) continue;
          const pin = /^([A-Za-z0-9][A-Za-z0-9._-]{0,99})(?:\[[^\]]{0,200}\])?\s*==\s*([0-9][0-9A-Za-z.+-]{0,63})(?:\s*;.{0,200})?(?:\s+--hash=.*)?\\?$/.exec(clean);
          if (pin) add("pypi", pin[1], pin[2]);
          else loose = true;
        }
      } else if (name === "package.json") {
        const data = record(JSON.parse(read()));
        if (Object.keys(record(data?.dependencies) ?? {}).length > 0) manifestDirs.add(dir);
      } else if (name === "pyproject.toml" && /^[ \t]*dependencies[ \t]*=|^\[tool\.poetry\.dependencies\]/m.test(read())) {
        manifestDirs.add(dir);
      }
    } catch {
      // An unreadable manifest or lockfile leaves versions unknown.
      loose = true;
    }
  }
  // A lockfile covers its own folder and the ones below it.
  const uncovered = [...manifestDirs].some((dir) => ![...lockDirs].some((lock) => dir.startsWith(lock)));
  return { packages: [...packages.values()], unpinnedManifest: loose || uncovered, truncated };
}

export async function checkDependencies(
  files: Array<{ path: string; bytes: Uint8Array }>,
  fetchFn: typeof globalThis.fetch | undefined,
  now: () => Date,
  signal?: AbortSignal,
): Promise<DependencyReport> {
  const { packages, unpinnedManifest, truncated } = readPinned(files);
  const base = {
    pinned: packages.length,
    malware: [],
    vulnerable: [],
    ...(truncated ? { truncated: true as const } : {}),
    ...(unpinnedManifest ? { unpinned: true as const } : {}),
  };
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
    status: truncated ? "partial" : "checked",
    ...base,
    malware: listed((id) => id.startsWith("MAL-")),
    vulnerable: listed((id) => !id.startsWith("MAL-")),
    checkedAt: now().toISOString(),
  };
}
