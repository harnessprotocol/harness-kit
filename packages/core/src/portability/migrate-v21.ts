import type { HarnessConfig, SurfaceId } from "../types.js";
import { CURRENT_PROTOCOL_VERSION } from "../utils/protocol-version.js";
import { RENAMED_SURFACE_IDS } from "../surfaces/types.js";
import { migrateHarnessV1ToV2, type MigrationPreview } from "./resource-model.js";

/**
 * Surface-id spellings renamed by protocol v2.1, mapped to their current ids.
 * v2 documents may still use the legacy spelling as a `vendor` key (and users
 * may type it as a `--target`); v2.1 rejects it.
 */
export const LEGACY_SURFACE_RENAMES: Readonly<Record<string, SurfaceId>> = {
  copilot: "copilot-vscode",
};

/**
 * Rename `vendor` keys per `renames` (legacy id -> current id). When both
 * spellings are present, one block is kept under the current id with the
 * current spelling's entries winning on overlapping keys. The single
 * implementation behind the v2 -> v2.1 `copilot` rename and the
 * cursor/windsurf rename. Returns `vendor` by reference when nothing changed.
 */
function renameVendorKeys(
  vendorIn: HarnessConfig["vendor"],
  renames: Readonly<Record<string, string>>,
): { vendor: HarnessConfig["vendor"]; changes: string[] } {
  const changes: string[] = [];
  const isRenamed = (key: string) => Object.prototype.hasOwnProperty.call(renames, key);
  let vendor = vendorIn;
  if (vendor && typeof vendor === "object" && !Array.isArray(vendor)) {
    const entries = Object.entries(vendor as Record<string, Record<string, unknown>>);
    if (entries.some(([key]) => isRenamed(key))) {
      const renamed: Array<[string, Record<string, unknown>]> = [];
      const position = new Map<string, number>();
      // target id → index of its rename entry in `changes`, so a later merge
      // for the same target can retract the rename without string matching.
      const pendingRenameChange = new Map<string, number>();
      for (const [key, value] of entries) {
        const isLegacy = isRenamed(key);
        const target = isLegacy ? renames[key] : key;
        const existing = position.get(target);
        if (existing === undefined) {
          position.set(target, renamed.length);
          renamed.push([target, value]);
          if (isLegacy) {
            pendingRenameChange.set(target, changes.length);
            changes.push(`renamed vendor key "${key}" to "${target}"`);
          }
          continue;
        }
        // Both spellings present: keep one block under the current id, with
        // the current spelling's entries winning on overlapping keys.
        // Non-null: a collision at `target` only happens because some legacy
        // key maps to it, so the reverse lookup always finds one.
        const legacySpelling = isLegacy
          ? key
          : Object.keys(renames).find((k) => renames[k] === target)!;
        const [, kept] = renamed[existing];
        renamed[existing] = [target, isLegacy ? { ...value, ...kept } : { ...kept, ...value }];
        // The merge change replaces any rename change already recorded for this pair.
        const renameIndex = pendingRenameChange.get(target);
        if (renameIndex !== undefined) {
          changes.splice(renameIndex, 1);
          pendingRenameChange.delete(target);
          for (const [pendingTarget, index] of pendingRenameChange) {
            if (index > renameIndex) pendingRenameChange.set(pendingTarget, index - 1);
          }
        }
        changes.push(
          `merged legacy vendor key "${legacySpelling}" into "${target}" (existing "${target}" entries win)`,
        );
      }
      vendor = Object.fromEntries(renamed) as HarnessConfig["vendor"];
    }
  }

  return { vendor, changes };
}

/**
 * Preview a v2 → v2.1 migration: bump the version and rename legacy surface-id
 * `vendor` keys (`copilot` → `copilot-vscode`). Pure and non-mutating — the
 * input config is never touched. A doc that is not `version: "2"` (already
 * "2.1", or v1 — chain through `migrateToCurrent` for those) is returned by
 * reference with empty changes, which also makes the migration idempotent.
 */
export function migrateHarnessV2ToV21(config: HarnessConfig): MigrationPreview {
  if (config.version !== "2") return { config, changes: [] };

  const renamed = renameVendorKeys(config.vendor, LEGACY_SURFACE_RENAMES);
  const changes = renamed.changes;
  const vendor = renamed.vendor;

  changes.push(`set protocol version to ${CURRENT_PROTOCOL_VERSION}`);
  const next: HarnessConfig = { ...config, version: CURRENT_PROTOCOL_VERSION };
  if (vendor !== config.vendor) next.vendor = vendor;
  return { config: next, changes };
}

/**
 * Migrate any supported document to the current protocol version by chaining
 * v1 → v2 → v2.1, concatenating the change descriptions. A doc already at the
 * current version is returned by reference with empty changes.
 */
export function migrateToCurrent(config: HarnessConfig): MigrationPreview {
  const v2 = migrateHarnessV1ToV2(config);
  const v21 = migrateHarnessV2ToV21(v2.config);
  const renamed = renameVendorKeys(v21.config.vendor, RENAMED_SURFACE_IDS);
  const next = renamed.vendor === v21.config.vendor ? v21.config : { ...v21.config, vendor: renamed.vendor };
  return { config: next, changes: [...v2.changes, ...v21.changes, ...renamed.changes] };
}

/**
 * Rename `vendor` keys that use a renamed surface id (`cursor`, `windsurf`)
 * to the current id, in any protocol version. Returns the input by reference
 * when nothing needs renaming; never mutates it.
 */
export function canonicalizeVendorKeys(config: HarnessConfig): HarnessConfig {
  const renamed = renameVendorKeys(config.vendor, RENAMED_SURFACE_IDS);
  return renamed.vendor === config.vendor ? config : { ...config, vendor: renamed.vendor };
}

