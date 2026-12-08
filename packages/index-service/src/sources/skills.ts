import { parse } from "yaml";
import type { ExtractedFile } from "../archive.js";
import { basename, dirname, filesUnder, isUnder, str, text, type DiscoveredItem } from "./common.js";

function frontmatter(src: string): Record<string, unknown> | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(src.replace(/^﻿/, ""));
  if (!m) return undefined;
  const doc = parse(m[1], { maxAliasCount: 50 });
  return doc && typeof doc === "object" && !Array.isArray(doc) ? (doc as Record<string, unknown>) : undefined;
}

/** Folders holding a plugin.json are plugins even when no marketplace lists them. */
export function manifestPluginDirs(files: ExtractedFile[]): string[] {
  return files
    .filter((f) => basename(f.path) === "plugin.json" && basename(dirname(f.path)) === ".claude-plugin")
    .map((f) => dirname(dirname(f.path)));
}

export function findSkills(
  repo: string,
  files: ExtractedFile[],
  pluginDirs: string[],
): { items: DiscoveredItem[]; errors: string[] } {
  const items: DiscoveredItem[] = [];
  const errors: string[] = [];
  const excluded = pluginDirs.filter((d) => d !== "");
  const allPlugins = pluginDirs.includes("");
  for (const file of files) {
    if (basename(file.path) !== "SKILL.md") continue;
    const dir = dirname(file.path);
    if (allPlugins || excluded.some((p) => isUnder(dir, p))) continue;
    let fm: Record<string, unknown> | undefined;
    try {
      fm = frontmatter(text(file));
    } catch {
      errors.push(`invalid-frontmatter:${file.path}`);
    }
    items.push({
      kind: "skill",
      name: str(fm?.name) ?? (basename(dir) || repo.split("/")[1]),
      description: str(fm?.description) ?? "",
      repo,
      path: dir,
      files: filesUnder(files, dir),
      via: "skill",
    });
  }
  return { items, errors };
}
