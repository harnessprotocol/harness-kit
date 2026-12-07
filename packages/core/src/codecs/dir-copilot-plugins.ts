import type { FsProvider } from "../fs-provider.js";
import type { PluginStoreValue } from "./plugin-shapes.js";

/**
 * READ-ONLY codec for Copilot CLI's installed plugins (AC-4).
 *
 * The CLI keeps no install record file; each install is a directory:
 * `~/.copilot/installed-plugins/{marketplace}/{plugin}/`. A plugin installed
 * straight from a repo or path (no marketplace) lives under the reserved
 * `_direct` marketplace directory: `installed-plugins/_direct/{plugin}/`.
 *
 * Identity follows the `<name>@<marketplace>` convention Claude Code and Codex
 * use, so one plugin on several surfaces joins onto one grid row. A `_direct`
 * plugin has no marketplace, so its identity is the bare plugin name and its
 * `marketplace` is "".
 *
 * Source: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference
 * Presence of the directory is the install record, so every entry is enabled.
 */
export const DIRECT_MARKETPLACE_DIR = "_direct";

export interface CopilotPluginsReadResult {
  entries: Array<{ name: string; value: PluginStoreValue }>;
  skipped: Array<{ file: string; reason: string }>;
}

type DirFs = Pick<FsProvider, "exists" | "readDir" | "isDirectory" | "joinPath">;

async function subdirectories(fs: DirFs, dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const name of [...(await fs.readDir(dir))].sort()) {
    if (name.startsWith(".")) continue;
    if (await fs.isDirectory(fs.joinPath(dir, name))) found.push(name);
  }
  return found;
}

export async function readCopilotPlugins(fs: DirFs, root: string): Promise<CopilotPluginsReadResult> {
  const entries: CopilotPluginsReadResult["entries"] = [];
  const skipped: CopilotPluginsReadResult["skipped"] = [];
  if (!(await fs.exists(root))) return { entries, skipped };

  let marketplaces: string[];
  try {
    marketplaces = await subdirectories(fs, root);
  } catch (error) {
    return { entries, skipped: [{ file: root, reason: error instanceof Error ? error.message : String(error) }] };
  }

  for (const marketplace of marketplaces) {
    const marketplaceDir = fs.joinPath(root, marketplace);
    let plugins: string[];
    try {
      plugins = await subdirectories(fs, marketplaceDir);
    } catch (error) {
      skipped.push({ file: marketplaceDir, reason: error instanceof Error ? error.message : String(error) });
      continue;
    }
    for (const plugin of plugins) {
      if (marketplace === DIRECT_MARKETPLACE_DIR) {
        entries.push({ name: plugin, value: { marketplace: "", name: plugin, enabled: true } });
      } else {
        entries.push({ name: `${plugin}@${marketplace}`, value: { marketplace, name: plugin, enabled: true } });
      }
    }
  }
  return { entries, skipped };
}
