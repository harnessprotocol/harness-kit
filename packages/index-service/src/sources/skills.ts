import { parse } from "yaml";
import type { ExtractedFile } from "../archive.js";
import { basename, dirname, filesUnder, isUnder, str, text, type DiscoveredItem, type ExcludedItem } from "./common.js";
import { MARKETPLACE_PATH } from "./marketplace.js";
import { NOT_OFFERED } from "./plugins.js";
import { APP_SKILL, TEST_FOLDER } from "../crawl/bar.js";

/**
 * A repo whose items are its purpose (specs/index-quality, decision 9): a marketplace.json or
 * plugin.json under .claude-plugin, a SKILL.md or a skills/ folder at the root, or one of the
 * topics the sweep searches. Only a collection's skills are listed.
 */
export function isCollection(files: ExtractedFile[], topical: boolean): boolean {
  return (
    topical ||
    files.some((f) => f.path === MARKETPLACE_PATH || f.path === ".claude-plugin/plugin.json" || f.path === "SKILL.md" || f.path.startsWith("skills/"))
  );
}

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

/**
 * Skills outside plugin folders. Those under a test or dependency folder, and every one in a repo
 * that is not a collection, are returned in `excluded` with the reason, not as items.
 */
export function findSkills(
  repo: string,
  files: ExtractedFile[],
  pluginDirs: string[],
  collection = true,
): { items: DiscoveredItem[]; excluded: ExcludedItem[]; errors: string[] } {
  const items: DiscoveredItem[] = [];
  const excluded: ExcludedItem[] = [];
  const errors: string[] = [];
  const inPlugin = pluginDirs.filter((d) => d !== "");
  const allPlugins = pluginDirs.includes("");
  for (const file of files) {
    if (basename(file.path) !== "SKILL.md") continue;
    const dir = dirname(file.path);
    if (allPlugins || inPlugin.some((p) => isUnder(dir, p))) continue;
    if (NOT_OFFERED.test(dir)) {
      excluded.push({ path: dir, reason: TEST_FOLDER });
      continue;
    }
    if (!collection) {
      excluded.push({ path: dir, reason: APP_SKILL });
      continue;
    }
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
  return { items, excluded, errors };
}
