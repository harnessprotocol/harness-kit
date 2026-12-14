import type { ExtractedFile } from "../archive.js";
import type { DiscoveredItem, ExcludedItem } from "./common.js";
import { findFragments } from "./fragments.js";
import { readMarketplace } from "./marketplace.js";
import { findPlugins } from "./plugins.js";
import { findSkills, isCollection, manifestPluginDirs } from "./skills.js";

export type { DiscoveredItem, ExcludedItem } from "./common.js";
export { fetchMcpRegistry } from "./mcp-registry.js";
export { loadSeeds } from "./seeds.js";

export interface RepoFindings {
  items: DiscoveredItem[];
  /** Found and not listed: app skills and skills in test folders. */
  excluded: ExcludedItem[];
  referencedRepos: string[];
  noindex: boolean;
  errors: string[];
}

/**
 * Never throws: repo content is untrusted, so every failure lands in `errors`. `topical`: the repo
 * carries one of the sweep's topics, which makes it a collection whose skills are listed.
 */
export function findItemsInRepo(repo: string, files: ExtractedFile[], opts: { topical?: boolean } = {}): RepoFindings {
  const out: RepoFindings = { items: [], excluded: [], referencedRepos: [], noindex: false, errors: [] };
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
  const skills = run("skills", () => findSkills(repo, files, pluginDirs, isCollection(files, opts.topical === true)));
  if (skills) {
    out.items.push(...skills.items);
    out.excluded.push(...skills.excluded);
    out.errors.push(...skills.errors);
  }
  const frags = run("fragments", () => findFragments(repo, files));
  if (frags) {
    out.items.push(...frags.items);
    out.errors.push(...frags.errors);
  }
  return out;
}
