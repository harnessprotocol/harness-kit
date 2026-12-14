import type { ExtractedFile } from "../archive.js";
import type { DiscoveredItem } from "./common.js";
import { findFragments } from "./fragments.js";
import { readMarketplace } from "./marketplace.js";
import { findPlugins } from "./plugins.js";
import { findSkills, manifestPluginDirs } from "./skills.js";

export type { DiscoveredItem } from "./common.js";
export { fetchMcpRegistry } from "./mcp-registry.js";
export { loadSeeds } from "./seeds.js";

export interface RepoFindings {
  items: DiscoveredItem[];
  referencedRepos: string[];
  noindex: boolean;
  errors: string[];
}

/** Never throws: repo content is untrusted, so every failure lands in `errors`. */
export function findItemsInRepo(repo: string, files: ExtractedFile[]): RepoFindings {
  const out: RepoFindings = { items: [], referencedRepos: [], noindex: false, errors: [] };
  const run = <T>(label: string, fn: () => T): T | undefined => {
    try {
      return fn();
    } catch {
      out.errors.push(`adapter-failed:${label}`);
      return undefined;
    }
  };

  out.noindex = files.some((f) => f.path === ".harness-noindex");

  const mp = run("marketplace", () => readMarketplace(repo, files));
  if (mp) {
    out.items.push(...mp.items);
    out.referencedRepos.push(...mp.referencedRepos);
    out.errors.push(...mp.errors);
  }
  const manifestDirs = run("plugins", () => manifestPluginDirs(files)) ?? [];
  out.items.push(...(run("plugin-items", () => findPlugins(repo, files, manifestDirs, mp?.pluginDirs ?? [])) ?? []));
  const pluginDirs = [...(mp?.pluginDirs ?? []), ...manifestDirs];
  const skills = run("skills", () => findSkills(repo, files, pluginDirs));
  if (skills) {
    out.items.push(...skills.items);
    out.errors.push(...skills.errors);
  }
  const frags = run("fragments", () => findFragments(repo, files));
  if (frags) {
    out.items.push(...frags.items);
    out.errors.push(...frags.errors);
  }
  return out;
}
