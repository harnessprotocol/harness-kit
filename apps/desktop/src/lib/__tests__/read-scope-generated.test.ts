import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectionTargets, homeReadScope } from "@harness-kit/core";

/**
 * Rust grants this file to the webview's fs scope at startup (read_scope.rs).
 * It cannot read the TypeScript registry, so drift would hide a surface from
 * the Machine grid, or grant a path the registry dropped. Regenerate with:
 *   node apps/desktop/scripts/generate-write-scope.mjs
 */
describe("generated webview read scope", () => {
  it("matches the surface registry", () => {
    const path = join(process.cwd(), "src-tauri", "generated", "read-scope.json");
    const generated = JSON.parse(readFileSync(path, "utf8"));
    const expected = {
      ...Object.fromEntries(
        (["darwin", "linux", "win32"] as const).map((platform) => {
          const { files, directories } = homeReadScope(platform);
          return [platform, { files: [...files].sort(), directories: [...directories].sort() }];
        }),
      ),
      detection: detectionTargets(),
    };
    expect(generated).toEqual(expected);
  });

  it("is not widened by hand: no home root, no absolute or parent paths", () => {
    const path = join(process.cwd(), "src-tauri", "generated", "read-scope.json");
    const generated = JSON.parse(readFileSync(path, "utf8"));
    for (const platform of ["darwin", "linux", "win32"]) {
      for (const p of [...generated[platform].files, ...generated[platform].directories] as string[]) {
        expect(p.length).toBeGreaterThan(0);
        expect(p.startsWith("/") || p.startsWith("~") || p.split("/").includes("..")).toBe(false);
      }
    }
  });
});
