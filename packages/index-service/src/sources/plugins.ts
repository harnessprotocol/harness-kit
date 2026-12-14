import type { ExtractedFile } from "../archive.js";
import { basename, filesUnder, isUnder, str, text, type DiscoveredItem } from "./common.js";

/** Folders whose plugin.json or SKILL.md is someone's dependency or test data, not on offer. */
export const NOT_OFFERED = /(^|\/)(node_modules|tests?|__tests__|fixtures|__fixtures__|testdata)(\/|$)/;

/** Plugins that declare themselves with a plugin.json and that no marketplace entry here covers. */
export function findPlugins(repo: string, files: ExtractedFile[], manifestDirs: string[], listedDirs: string[]): DiscoveredItem[] {
  const items: DiscoveredItem[] = [];
  for (const dir of manifestDirs) {
    if (NOT_OFFERED.test(dir) || listedDirs.some((listed) => isUnder(dir, listed))) continue;
    const manifestPath = dir === "" ? ".claude-plugin/plugin.json" : `${dir}/.claude-plugin/plugin.json`;
    const file = files.find((f) => f.path === manifestPath);
    if (!file) continue;
    let manifest: Record<string, unknown> | undefined;
    try {
      const doc: unknown = JSON.parse(text(file));
      if (doc && typeof doc === "object" && !Array.isArray(doc)) manifest = doc as Record<string, unknown>;
    } catch {
      // Listed under its folder name; the item page says its contents could not be read.
    }
    items.push({
      kind: "plugin",
      name: str(manifest?.name) ?? (basename(dir) || repo.split("/")[1]!),
      description: str(manifest?.description) ?? "",
      repo,
      path: dir,
      files: filesUnder(files, dir),
      via: "manifest",
    });
  }
  return items;
}
