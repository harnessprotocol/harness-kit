// Install facts stored with an item. Every value comes from a third party (a marketplace.json,
// an MCP Registry entry) and ends up in a command someone pastes into a shell, so each one must
// match a strict pattern or the fact is dropped. Consumers validate again before using it.

export interface PluginInstall {
  kind: "plugin";
  /** owner/repo holding the marketplace.json that lists the plugin. */
  marketplaceRepo: string;
  /** The marketplace's `name`. */
  marketplaceName: string;
  /** The plugin's name in that marketplace. */
  plugin: string;
}

export interface McpRemote {
  type: "streamable-http" | "sse";
  url: string;
  /** The entry declares request headers (an auth token, usually). Names and values are not kept. */
  headers: boolean;
}

export interface McpPackage {
  registryType: "npm" | "pypi";
  identifier: string;
  version?: string;
  /** No version is named, so each start runs whatever is newest. */
  unpinned?: true;
  env: Array<{ name: string; required: boolean }>;
}

export interface McpInstall {
  kind: "mcp";
  remotes: McpRemote[];
  packages: McpPackage[];
}

export type ItemInstall = PluginInstall | McpInstall;

export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const GH_REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/;
const NPM_RE = /^(@[a-z0-9][a-z0-9._~-]{0,100}\/)?[a-z0-9][a-z0-9._~-]{0,213}$/;
const PYPI_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;
const ENV_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
// https only, no credentials, no query string, no characters a shell would act on.
const URL_RE = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~%/-]*)?$/;
export const MAX_REMOTES = 5;
export const MAX_PACKAGES = 5;
const MAX_ENV = 20;

export const isInstallName = (v: unknown): v is string => typeof v === "string" && NAME_RE.test(v);

export function pluginInstall(marketplaceRepo: string, marketplaceName: unknown, plugin: unknown): PluginInstall | undefined {
  if (!GH_REPO_RE.test(marketplaceRepo) || !isInstallName(marketplaceName) || !isInstallName(plugin)) return undefined;
  return { kind: "plugin", marketplaceRepo, marketplaceName, plugin };
}

const record = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

function checkRemote(type: unknown, url: unknown, headers: boolean): McpRemote | undefined {
  if ((type !== "streamable-http" && type !== "sse") || typeof url !== "string" || !URL_RE.test(url)) return undefined;
  return { type, url, headers };
}

function checkPackage(registryType: unknown, identifier: unknown, version: unknown, envRaw: unknown): McpPackage | undefined {
  if (typeof identifier !== "string") return undefined;
  const okId = registryType === "npm" ? NPM_RE.test(identifier) : registryType === "pypi" ? PYPI_RE.test(identifier) : false;
  if (!okId || !Array.isArray(envRaw) || envRaw.length > MAX_ENV) return undefined;
  const env: McpPackage["env"] = [];
  for (const e of envRaw) {
    const name = record(e)?.name;
    if (typeof name !== "string" || !ENV_RE.test(name)) return undefined;
    env.push({ name, required: record(e)?.required === true });
  }
  return {
    registryType: registryType as McpPackage["registryType"],
    identifier,
    ...(typeof version === "string" && VERSION_RE.test(version) ? { version } : {}),
    // `latest` and other tags name no version.
    ...(typeof version === "string" && VERSION_RE.test(version) && /\d/.test(version) ? {} : { unpinned: true as const }),
    env,
  };
}

const defined = <T>(xs: Array<T | undefined>): T[] => xs.filter((x): x is T => x !== undefined);

function mcpFrom(remotes: McpRemote[], packages: McpPackage[]): McpInstall | undefined {
  const rs = remotes.slice(0, MAX_REMOTES);
  const ps = packages.slice(0, MAX_PACKAGES);
  return rs.length + ps.length > 0 ? { kind: "mcp", remotes: rs, packages: ps } : undefined;
}

/** The usable remotes and stdio packages of an MCP Registry `server` entry, or undefined when none pass. */
export function mcpInstall(remotes: unknown, packages: unknown): McpInstall | undefined {
  const rs = defined(
    (Array.isArray(remotes) ? remotes : []).map((raw) => {
      const r = record(raw);
      return r ? checkRemote(r.type, r.url, Array.isArray(r.headers) && r.headers.length > 0) : undefined;
    }),
  );
  const ps = defined(
    (Array.isArray(packages) ? packages : []).map((raw) => {
      const p = record(raw);
      if (!p) return undefined;
      const transport = record(p.transport)?.type ?? p.transport;
      if (transport !== undefined && transport !== "stdio") return undefined;
      const env = (Array.isArray(p.environmentVariables) ? p.environmentVariables : p.environmentVariables === undefined ? [] : null)?.map((e) => ({
        name: record(e)?.name,
        required: record(e)?.isRequired === true,
      }));
      return checkPackage(p.registryType, p.identifier, p.version, env);
    }),
  );
  return mcpFrom(rs, ps);
}

/**
 * The package whose published files the index scans (src/crawl/mcp-packages.ts): the one the site's
 * install command runs, when that is an npm package at a fixed version. With a remote, or another
 * package first, the command runs something else, and a scan beside it would vouch for the wrong thing.
 */
export function scannedPackage(install: ItemInstall | undefined): (McpPackage & { version: string }) | undefined {
  if (install?.kind !== "mcp" || install.remotes.length > 0) return undefined;
  const { version, ...first } = install.packages[0] ?? {};
  return first.registryType === "npm" && version !== undefined && !first.unpinned ? { ...install.packages[0]!, version } : undefined;
}

/**
 * Re-checks a stored value on the way out. The column is written only by the crawler through the
 * functions above, but the read API treats everything stored as untrusted.
 */
export function readInstall(raw: unknown): ItemInstall | undefined {
  const r = record(raw);
  if (r?.kind === "plugin") return typeof r.marketplaceRepo === "string" ? pluginInstall(r.marketplaceRepo, r.marketplaceName, r.plugin) : undefined;
  if (r?.kind !== "mcp" || !Array.isArray(r.remotes) || !Array.isArray(r.packages)) return undefined;
  const rs = r.remotes.map((x) => record(x)).map((x) => (x ? checkRemote(x.type, x.url, x.headers === true) : undefined));
  const ps = r.packages.map((x) => record(x)).map((x) => (x ? checkPackage(x.registryType, x.identifier, x.version, x.env) : undefined));
  // A stored entry that no longer passes drops the whole value rather than part of it.
  if (rs.includes(undefined) || ps.includes(undefined)) return undefined;
  return mcpFrom(defined(rs), defined(ps));
}
