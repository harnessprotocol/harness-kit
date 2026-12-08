import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RENAMED_SURFACE_IDS, SURFACE_IDS } from "@harness-kit/core";

/**
 * The Rust side validates ledger surface ids against this generated file
 * (src-tauri/src/surfaces.rs), so a registry edit needs no Rust change. A
 * stale file would refuse a real surface's ledger row or accept an invented
 * one. Regenerate with:
 *   pnpm --filter harness-kit-desktop generate:registry
 */
const generated = () =>
  JSON.parse(readFileSync(join(process.cwd(), "src-tauri", "generated", "surfaces.json"), "utf8")) as {
    ids: string[];
    renamed: Record<string, string>;
  };

describe("generated Rust surface ids", () => {
  it("matches the surface registry (run pnpm --filter harness-kit-desktop generate:registry)", () => {
    expect(generated()).toEqual({
      ids: [...SURFACE_IDS].sort(),
      renamed: Object.fromEntries(Object.entries(RENAMED_SURFACE_IDS).sort(([a], [b]) => a.localeCompare(b))),
    });
  });

  it("maps every renamed id to a registry id, and no renamed id is itself a registry id", () => {
    const { ids, renamed } = generated();
    for (const [old, current] of Object.entries(renamed)) {
      expect(ids, `${old} -> ${current}`).toContain(current);
      expect(ids, old).not.toContain(old);
    }
  });
});
