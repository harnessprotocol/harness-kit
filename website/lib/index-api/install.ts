// Install facts for items in the crawled index. Every value here is third-party text
// (repo names, plugin names, MCP Registry entries) and ends up in a command someone pastes
// into a shell, so each one must match a strict pattern or no command is built at all.
// No relative imports: scripts/index-api.test.mjs loads this file directly with Node.

const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
const NPM = /^(@[a-z0-9][a-z0-9._~-]{0,100}\/)?[a-z0-9][a-z0-9._~-]{0,213}$/;
const PYPI = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
// Exact versions only: a tag or a range runs whatever is newest, so it is not a pin.
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,40})?(?:\+[0-9A-Za-z.-]{1,40})?$/;
const PEP440 = /^\d+(?:\.\d+){0,4}(?:(?:a|b|rc)\d+)?(?:\.post\d+)?(?:\.dev\d+)?$/;
// A registry name is `namespace/name`.
const REGISTRY_NAME = /^[A-Za-z0-9][A-Za-z0-9.-]{0,99}\/[A-Za-z0-9._-]{1,100}$/;
// Long paths and URLs have room for sentences, and they end up in an agent prompt.
const MAX_PATH = 160;
const MAX_URL = 200;
const ENV = /^[A-Z_][A-Z0-9_]{0,63}$/;
// https only, no credentials, no characters a shell would act on.
const SAFE_URL = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~%\/-]*)?$/;

export const isRepo = (v: unknown): v is string => typeof v === 'string' && REPO.test(v) && !v.split('/')[1]!.startsWith('.');
export const isName = (v: unknown): v is string => typeof v === 'string' && NAME.test(v);
export const isCommit = (v: unknown): v is string => typeof v === 'string' && COMMIT.test(v);

/** A repo-relative folder: segments of safe characters, never `.` or `..`. Empty means the repo root. */
export function safePath(v: unknown): string | null {
  if (v === '' || v === undefined) return '';
  if (typeof v !== 'string') return null;
  if (v.length > MAX_PATH) return null;
  const parts = v.split('/');
  return parts.length <= 8 && parts.every((p) => SEGMENT.test(p) && p !== '.' && p !== '..') ? parts.join('/') : null;
}

/** `gh:<owner>/<repo>/<path>` → the path below the repo, or '' for the repo itself. */
export function pathFromId(id: string, repo: string): string | null {
  const prefix = `gh:${repo}`;
  if (id === prefix) return '';
  if (!id.startsWith(`${prefix}/`)) return null;
  return safePath(id.slice(prefix.length + 1));
}

/** Validated install facts. Every string here passed a pattern, so recipes.ts may place it in a command. */
export type InstallSpec =
  | { kind: 'plugin'; plugin: string; marketplaceRepo: string; marketplaceName: string }
  | { kind: 'skill'; name: string; repo: string; path: string; commit: string; kitRef?: string; kitName?: string }
  // `name` is the key written into a tool's config; `source` is the full registry name.
  | { kind: 'mcp'; name: string; source: string; transport: 'http' | 'sse'; url: string; needsAuth: boolean }
  | { kind: 'mcp'; name: string; source: string; transport: 'stdio'; command: 'npx' | 'uvx'; args: string[]; env: string[]; pinned: boolean };

/** The `owner/name` of a GitHub address or shorthand, or null. */
function sourceRepo(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const repo = url.replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '').replace(/\.git$/i, '');
  return isRepo(repo) ? repo : null;
}

/** The repo and folder a marketplace entry's `source` installs from. */
function sourceTarget(source: unknown, marketplaceRepo: string): { repo: string; path: string } | null {
  const folder = (value: unknown): string | null => {
    if (typeof value !== 'string' || value.startsWith('/') || value.includes('\\')) return null;
    const parts = value.split('/').filter((p) => p !== '' && p !== '.');
    return parts.includes('..') ? null : parts.join('/');
  };
  if (typeof source === 'string') {
    const path = folder(source);
    return path === null ? null : { repo: marketplaceRepo, path };
  }
  const s = source as { source?: unknown; repo?: unknown; url?: unknown; path?: unknown } | null;
  const repo = sourceRepo(s?.source === 'github' ? s.repo : s?.url);
  const path = s?.source === 'git-subdir' ? folder(s.path) : '';
  if (!repo || path === null || !['github', 'url', 'git-subdir'].includes(String(s?.source))) return null;
  return { repo, path };
}

/**
 * Reads a `.claude-plugin/marketplace.json` from `marketplaceRepo` and returns the marketplace's
 * name when it lists a plugin called `pluginName` that installs from exactly `at`. A name alone
 * is not enough: anyone's marketplace can list another repo, or reuse a name.
 */
export function marketplaceNameFor(doc: unknown, pluginName: string, marketplaceRepo: string, at: { repo: string; path: string }): string | null {
  if (!doc || typeof doc !== 'object') return null;
  const d = doc as { name?: unknown; plugins?: unknown };
  if (!isName(d.name) || !Array.isArray(d.plugins)) return null;
  const listed = d.plugins.some((p) => {
    if (!p || typeof p !== 'object' || (p as { name?: unknown }).name !== pluginName) return false;
    const target = sourceTarget((p as { source?: unknown }).source, marketplaceRepo);
    return target !== null && target.repo.toLowerCase() === at.repo.toLowerCase() && target.path === at.path;
  });
  return listed ? d.name : null;
}

export function pluginSpec(pluginName: string, marketplaceRepo: string, marketplaceName: string): InstallSpec | null {
  if (!isName(pluginName) || !isRepo(marketplaceRepo) || !isName(marketplaceName)) return null;
  return { kind: 'plugin', plugin: pluginName, marketplaceRepo, marketplaceName };
}

/** A skill folder at the indexed commit. */
export function skillSpec(skillName: string, repo: string, path: string, commit: string): InstallSpec | null {
  const safe = safePath(path);
  if (!isName(skillName) || !isRepo(repo) || safe === null || !isCommit(commit)) return null;
  return { kind: 'skill', name: skillName, repo, path: safe, commit };
}

interface RegistryEnv {
  name: string;
  required: boolean;
}

function envList(raw: unknown): RegistryEnv[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const out: RegistryEnv[] = [];
  for (const e of raw) {
    const name = (e as { name?: unknown })?.name;
    if (!(typeof name === 'string' && ENV.test(name))) return null;
    out.push({ name, required: (e as { isRequired?: unknown }).isRequired === true });
  }
  return out;
}

/** Six hex digits of FNV-1a, to keep apart two names that would otherwise read the same. */
function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0').slice(-6);
}

/**
 * The config key for a registry server. The last part alone is often `mcp` or a well-known
 * name, and some tools replace an existing server without asking, so the owner stays in it:
 * `.` in the owner becomes `_` and the `/` becomes `__`, which no namespace can spell. Anything
 * that loses information (another character, a cut) gets a hash of the full name.
 */
export function serverKey(registryName: string): string | null {
  if (!REGISTRY_NAME.test(registryName)) return null;
  const [namespace, name] = registryName.split('/') as [string, string];
  // A GitHub owner has no dot, so dropping the prefix cannot meet another namespace.
  const owner = /^io\.github\.[A-Za-z0-9-]+$/i.test(namespace) ? namespace.slice('io.github.'.length) : namespace.replace(/\./g, '_');
  const plain = owner === namespace.replace(/\./g, '_') ? /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(namespace) : true;
  const full = `${owner}__${name.replace(/[^A-Za-z0-9_-]/g, '-')}`;
  const lossy = !plain || /[^A-Za-z0-9_-]/.test(name) || full.length > 64;
  const key = lossy ? `${full.slice(0, 57)}-${shortHash(registryName)}` : full;
  return isName(key) ? key : null;
}

/**
 * Reads an MCP Registry server entry (`.server` of /v0/servers/<name>/versions/latest).
 * Prefers a remote; falls back to an npm or PyPI package run over stdio. Anything else, or
 * anything that fails a pattern, gives null.
 */
export function mcpSpec(server: unknown): InstallSpec | null {
  if (!server || typeof server !== 'object') return null;
  const s = server as { name?: unknown; remotes?: unknown; packages?: unknown };
  if (typeof s.name !== 'string') return null;
  const source = s.name;
  const name = serverKey(source);
  if (!name) return null;

  const remotes = Array.isArray(s.remotes) ? s.remotes : [];
  for (const r of remotes) {
    const type = (r as { type?: unknown })?.type;
    const url = (r as { url?: unknown })?.url;
    const transport = type === 'streamable-http' ? 'http' : type === 'sse' ? 'sse' : null;
    if (!transport || typeof url !== 'string' || url.length > MAX_URL || !SAFE_URL.test(url)) continue;
    const headers = (r as { headers?: unknown }).headers;
    return { kind: 'mcp', name, source, transport, url, needsAuth: Array.isArray(headers) && headers.length > 0 };
  }

  const packages = Array.isArray(s.packages) ? s.packages : [];
  for (const p of packages) {
    const pkg = p as { registryType?: unknown; identifier?: unknown; version?: unknown; transport?: unknown; environmentVariables?: unknown };
    const transportType = typeof pkg.transport === 'object' && pkg.transport !== null ? (pkg.transport as { type?: unknown }).type : pkg.transport;
    if (transportType !== undefined && transportType !== 'stdio') continue;
    const raw = typeof pkg.version === 'string' ? pkg.version : '';
    const version = (pkg.registryType === 'npm' ? SEMVER : PEP440).test(raw) ? raw : null;
    const env = envList(pkg.environmentVariables);
    if (env === null) continue;
    const required = env.filter((e) => e.required).map((e) => e.name);
    if (pkg.registryType === 'npm' && typeof pkg.identifier === 'string' && NPM.test(pkg.identifier)) {
      return { kind: 'mcp', name, source, transport: 'stdio', command: 'npx', args: ['-y', `${pkg.identifier}${version ? `@${version}` : ''}`], env: required, pinned: version !== null };
    }
    if (pkg.registryType === 'pypi' && typeof pkg.identifier === 'string' && PYPI.test(pkg.identifier)) {
      return { kind: 'mcp', name, source, transport: 'stdio', command: 'uvx', args: [`${pkg.identifier}${version ? `==${version}` : ''}`], env: required, pinned: version !== null };
    }
  }
  return null;
}

/**
 * Install facts the index API returns with an item (packages/index-service src/install.ts):
 * a plugin's marketplace, or an MCP server's remotes and packages. The API validates them,
 * but they are third-party data, so they go through the same builders as anything else.
 */
export function specFromIndex(install: unknown, itemId: string): InstallSpec | null {
  if (!install || typeof install !== 'object') return null;
  const i = install as Record<string, unknown>;
  if (i.kind === 'plugin') {
    return typeof i.plugin === 'string' && typeof i.marketplaceRepo === 'string' && typeof i.marketplaceName === 'string'
      ? pluginSpec(i.plugin, i.marketplaceRepo, i.marketplaceName)
      : null;
  }
  if (i.kind === 'mcp' && itemId.startsWith('mcp:') && Array.isArray(i.remotes) && Array.isArray(i.packages)) {
    return mcpSpec({
      name: itemId.slice(4),
      remotes: i.remotes.map((r) => ({ ...(r as object), headers: (r as { headers?: unknown })?.headers === true ? [{}] : [] })),
      packages: i.packages.map((p) => {
        const env = (p as { env?: unknown })?.env;
        return {
          ...(p as object),
          transport: { type: 'stdio' },
          environmentVariables: Array.isArray(env) ? env.map((e) => ({ name: e?.name, isRequired: e?.required === true })) : [],
        };
      }),
    });
  }
  return null;
}

/** Plain words for what an item's files do, from the scanner's finding categories. Never a severity. */
const CAPABILITIES: Record<string, string> = {
  filesystem_access: 'Reads or writes files',
  suspicious_script: 'Runs shell scripts',
  network_access: 'Makes network calls',
  env_var_exfiltration: 'Reads environment variables',
  permission_request: 'Asks for permissions',
};

export function capabilitiesFrom(categories: readonly string[]): string[] {
  const out = new Set<string>();
  for (const c of categories) if (CAPABILITIES[c]) out.add(CAPABILITIES[c]);
  return [...out];
}
