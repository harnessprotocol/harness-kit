import type { ExtractedFile } from "../archive.js";
import { REPO_RE, filesUnder, str, text, type DiscoveredItem } from "./common.js";

export const MARKETPLACE_PATH = ".claude-plugin/marketplace.json";
/** Most other repos one marketplace may reference; the rest are dropped with one `cap:references` error. */
export const MAX_REFERENCES = 100;

export interface MarketplaceResult {
  items: DiscoveredItem[];
  referencedRepos: string[];
  /** Repo-relative folders of in-repo plugins (used to keep their skills from being listed twice). */
  pluginDirs: string[];
  errors: string[];
}

/** Normalize a marketplace `source` path. Returns undefined when it could escape the repo. */
export function safeRelativePath(source: string): string | undefined {
  if (source.includes("\\") || source.includes("\0")) return undefined;
  if (source.startsWith("/") || /^[A-Za-z]:/.test(source)) return undefined;
  const out: string[] = [];
  for (const seg of source.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") return undefined;
    out.push(seg);
  }
  return out.join("/");
}

function githubRepoFromUrl(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" || u.hostname !== "github.com") return undefined;
  const parts = u.pathname.split("/").filter(Boolean);
  if (parts.length !== 2) return undefined;
  return `${parts[0]}/${parts[1].replace(/\.git$/, "")}`;
}

type Resolved =
  | { type: "local"; path: string }
  /** `path` is the folder inside that repo ("" for its root). */
  | { type: "repo"; repo: string; path: string }
  | { type: "error"; error: "invalid-source" | "unsupported-source" };

function resolveSource(source: unknown): Resolved {
  if (typeof source === "string") {
    const p = safeRelativePath(source);
    return p === undefined ? { type: "error", error: "invalid-source" } : { type: "local", path: p };
  }
  if (source && typeof source === "object" && !Array.isArray(source)) {
    const s = source as Record<string, unknown>;
    if (s.source === "github") {
      const repo = str(s.repo);
      return repo && REPO_RE.test(repo) ? { type: "repo", repo, path: "" } : { type: "error", error: "invalid-source" };
    }
    if (s.source === "url") {
      const url = str(s.url);
      if (!url) return { type: "error", error: "invalid-source" };
      const repo = githubRepoFromUrl(url);
      if (!repo) return { type: "error", error: "unsupported-source" };
      return REPO_RE.test(repo) ? { type: "repo", repo, path: "" } : { type: "error", error: "invalid-source" };
    }
    if (s.source === "git-subdir") {
      // `url` is a GitHub address or the owner/repo shorthand.
      // A trailing .git on the shorthand is a clone address, not part of the name.
      const url = str(s.url)?.replace(/^([^/:]+\/[^/:]+)\.git$/i, "$1");
      const folder = str(s.path);
      const path = folder === undefined ? undefined : safeRelativePath(folder);
      if (!url || path === undefined) return { type: "error", error: "invalid-source" };
      const repo = REPO_RE.test(url) ? url : githubRepoFromUrl(url);
      if (!repo) return { type: "error", error: "unsupported-source" };
      return REPO_RE.test(repo) ? { type: "repo", repo, path } : { type: "error", error: "invalid-source" };
    }
    return { type: "error", error: "unsupported-source" };
  }
  return { type: "error", error: "invalid-source" };
}

export function readMarketplace(repo: string, files: ExtractedFile[]): MarketplaceResult {
  const result: MarketplaceResult = { items: [], referencedRepos: [], pluginDirs: [], errors: [] };
  const file = files.find((f) => f.path === MARKETPLACE_PATH);
  if (!file) return result;

  let plugins: unknown;
  let marketplaceName: string | undefined;
  try {
    const doc: unknown = JSON.parse(text(file));
    plugins = doc && typeof doc === "object" ? (doc as Record<string, unknown>).plugins : undefined;
    marketplaceName = doc && typeof doc === "object" ? str((doc as Record<string, unknown>).name) : undefined;
  } catch {
    result.errors.push(`invalid-manifest:${MARKETPLACE_PATH}`);
    return result;
  }
  if (!Array.isArray(plugins)) {
    result.errors.push(`invalid-manifest:${MARKETPLACE_PATH}`);
    return result;
  }

  const seenRepos = new Set<string>();
  let overReferences = false;
  const seenDirs = new Set<string>();
  plugins.forEach((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      result.errors.push(`invalid-plugin:${index}`);
      return;
    }
    const e = entry as Record<string, unknown>;
    const name = str(e.name);
    if (!name) {
      result.errors.push(`invalid-plugin:${index}`);
      return;
    }
    let resolved = resolveSource(e.source);
    // An entry may name its own repo by address: that is a folder here, not another repo to crawl.
    if (resolved.type === "repo" && resolved.repo.toLowerCase() === repo.toLowerCase()) resolved = { type: "local", path: resolved.path };
    if (resolved.type === "error") {
      result.errors.push(`${resolved.error}:${name}`);
    } else if (resolved.type === "repo") {
      if (!seenRepos.has(resolved.repo)) {
        seenRepos.add(resolved.repo);
        if (result.referencedRepos.length < MAX_REFERENCES) result.referencedRepos.push(resolved.repo);
        else if (!overReferences) {
          overReferences = true;
          result.errors.push("cap:references");
        }
      }
    } else {
      const under = filesUnder(files, resolved.path);
      if (under.length === 0) {
        result.errors.push(`missing-source:${name}`);
        return;
      }
      if (seenDirs.has(resolved.path)) return;
      seenDirs.add(resolved.path);
      result.pluginDirs.push(resolved.path);
      result.items.push({
        kind: "plugin",
        name,
        description: str(e.description) ?? "",
        repo,
        path: resolved.path,
        files: under,
        via: "marketplace",
        ...(marketplaceName !== undefined ? { marketplace: marketplaceName } : {}),
      });
    }
  });
  return result;
}
