// Install commands for items in the crawled index. Every value here is third-party text
// (repo names, plugin names, MCP Registry entries) and ends up in a command someone pastes
// into a shell, so each one must match a strict pattern or no command is built at all.
// No relative imports: scripts/index-api.test.mjs loads this file directly with Node.

const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
const NPM = /^(@[a-z0-9][a-z0-9._~-]{0,100}\/)?[a-z0-9][a-z0-9._~-]{0,213}$/;
const PYPI = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;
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
  const parts = v.split('/');
  return parts.every((p) => SEGMENT.test(p) && p !== '.' && p !== '..') ? parts.join('/') : null;
}

/** `gh:<owner>/<repo>/<path>` → the path below the repo, or '' for the repo itself. */
export function pathFromId(id: string, repo: string): string | null {
  const prefix = `gh:${repo}`;
  if (id === prefix) return '';
  if (!id.startsWith(`${prefix}/`)) return null;
  return safePath(id.slice(prefix.length + 1));
}

export interface InstallPlan {
  /** Where the commands run, shown as the block's heading. */
  where: string;
  lines: string[];
  note?: string;
}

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

export function pluginInstall(pluginName: string, marketplaceRepo: string, marketplaceName: string): InstallPlan | null {
  if (!isName(pluginName) || !isRepo(marketplaceRepo) || !isName(marketplaceName)) return null;
  return {
    where: 'Claude Code',
    lines: [`claude plugin marketplace add ${marketplaceRepo}`, `claude plugin install ${pluginName}@${marketplaceName}`],
    note: 'Or run the same in a session: /plugin marketplace add, then /plugin install.',
  };
}

/** Copies the skill folder at the indexed commit into ~/.claude/skills/<name>. */
export function skillInstall(skillName: string, repo: string, path: string, commit: string): InstallPlan | null {
  const dir = isName(skillName) ? skillName : null;
  const safe = safePath(path);
  if (!dir || !isRepo(repo) || safe === null || !isCommit(commit)) return null;
  const from = safe === '' ? '"$tmp/."' : `"$tmp/${safe}/."`;
  return {
    where: 'Terminal',
    lines: [
      'tmp=$(mktemp -d)',
      `curl -fsSL https://codeload.github.com/${repo}/tar.gz/${commit} | tar -xz -C "$tmp" --strip-components=1`,
      `mkdir -p ~/.claude/skills/${dir} && cp -R ${from} ~/.claude/skills/${dir}/`,
    ],
    note: `Copies the skill at commit ${commit.slice(0, 7)}, the version this page describes.`,
  };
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

/**
 * Builds a `claude mcp add` command from an MCP Registry server entry (`.server` of
 * /v0/servers/<name>/versions/latest). Prefers a remote; falls back to an npm or PyPI
 * package run over stdio. Anything else, or anything that fails a pattern, gives null.
 */
export function mcpInstall(server: unknown): InstallPlan | null {
  if (!server || typeof server !== 'object') return null;
  const s = server as { name?: unknown; remotes?: unknown; packages?: unknown };
  if (typeof s.name !== 'string') return null;
  const local = s.name.split('/').pop() ?? '';
  const name = isName(local) ? local : null;
  if (!name) return null;

  const remotes = Array.isArray(s.remotes) ? s.remotes : [];
  for (const r of remotes) {
    const type = (r as { type?: unknown })?.type;
    const url = (r as { url?: unknown })?.url;
    const transport = type === 'streamable-http' ? 'http' : type === 'sse' ? 'sse' : null;
    if (!transport || typeof url !== 'string' || !SAFE_URL.test(url)) continue;
    const headers = (r as { headers?: unknown }).headers;
    const needsAuth = Array.isArray(headers) && headers.length > 0;
    return {
      where: 'Terminal',
      lines: [`claude mcp add --transport ${transport} ${name} ${url}`],
      ...(needsAuth ? { note: 'This server expects request headers, such as an auth token. See its documentation.' } : {}),
    };
  }

  const packages = Array.isArray(s.packages) ? s.packages : [];
  for (const p of packages) {
    const pkg = p as { registryType?: unknown; identifier?: unknown; version?: unknown; transport?: unknown; environmentVariables?: unknown };
    const transportType = typeof pkg.transport === 'object' && pkg.transport !== null ? (pkg.transport as { type?: unknown }).type : pkg.transport;
    if (transportType !== undefined && transportType !== 'stdio') continue;
    const version = typeof pkg.version === 'string' && VERSION.test(pkg.version) ? pkg.version : null;
    const env = envList(pkg.environmentVariables);
    if (env === null) continue;
    let run: string | null = null;
    if (pkg.registryType === 'npm' && typeof pkg.identifier === 'string' && NPM.test(pkg.identifier)) {
      run = `npx -y ${pkg.identifier}${version ? `@${version}` : ''}`;
    } else if (pkg.registryType === 'pypi' && typeof pkg.identifier === 'string' && PYPI.test(pkg.identifier)) {
      run = `uvx ${pkg.identifier}${version ? `==${version}` : ''}`;
    }
    if (!run) continue;
    const envFlags = env.filter((e) => e.required).map((e) => `-e ${e.name}=...`);
    return {
      where: 'Terminal',
      lines: [['claude mcp add', ...envFlags, name, '--', run].join(' ')],
      ...(envFlags.length > 0 ? { note: 'Replace each ... with your own value.' } : {}),
    };
  }
  return null;
}

/**
 * Install facts the index API returns with an item (packages/index-service src/install.ts):
 * a plugin's marketplace, or an MCP server's remotes and packages. The API validates them,
 * but they are third-party data, so they go through the same builders as anything else.
 */
export function planFromIndex(install: unknown, itemId: string): InstallPlan | null {
  if (!install || typeof install !== 'object') return null;
  const i = install as Record<string, unknown>;
  if (i.kind === 'plugin') {
    return typeof i.plugin === 'string' && typeof i.marketplaceRepo === 'string' && typeof i.marketplaceName === 'string'
      ? pluginInstall(i.plugin, i.marketplaceRepo, i.marketplaceName)
      : null;
  }
  if (i.kind === 'mcp' && itemId.startsWith('mcp:') && Array.isArray(i.remotes) && Array.isArray(i.packages)) {
    return mcpInstall({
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
