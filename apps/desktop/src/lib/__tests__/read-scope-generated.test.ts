import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectionTargets, homeReadScope } from "@harness-kit/core";

/**
 * The webview's home read scope is a generated capability whose allow lists
 * sit on the four read commands only (capabilities/read-scope.json). Drift
 * would hide a surface from the Machine grid or keep a path the registry
 * dropped. Regenerate with:
 *   node apps/desktop/scripts/generate-write-scope.mjs
 */
const READ_COMMANDS = ["fs:allow-read-text-file", "fs:allow-read-dir", "fs:allow-exists", "fs:allow-lstat"];
const PLATFORMS = { darwin: "macOS", linux: "linux", win32: "windows" } as const;

/** The global `fs:scope` at the branch base (af2ba4ab). fs:allow-mkdir reaches this
 *  scope, so it may only shrink: a generated read path must never be added to it. */
const BASE_FS_SCOPE = [
  "CLAUDE.md", "AGENTS.md", ".mcp.json", ".claude", ".claude/**", ".cursor", ".cursor/**", ".github", ".github/**",
  ".vscode", ".vscode/**", ".codex", ".codex/**", ".opencode", ".opencode/**", ".config/opencode", ".config/opencode/**",
  ".windsurf", ".windsurf/**", ".gemini", ".gemini/**", ".junie", ".junie/**", ".pi", ".pi/**",
  ".harness-kit", ".harness-kit/**", ".harness/backups", ".harness/backups/**",
].map((p) => `$HOME/${p}`);

type Permission = string | { identifier: string; allow?: Array<{ path: string }> };
interface Capability { identifier: string; windows: string[]; platforms?: string[]; permissions: Permission[] }

const capDir = () => join(process.cwd(), "src-tauri", "capabilities");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const generated = (): Capability[] => readJson(join(capDir(), "read-scope.json")).capabilities;
const defaultCap = (): Capability => readJson(join(capDir(), "default.json"));

/** Allow paths on `identifier` across capabilities. */
function allowsOn(caps: Capability[], identifier: string): string[] {
  return caps.flatMap((c) =>
    c.permissions.flatMap((p) => (typeof p === "object" && p.identifier === identifier ? (p.allow ?? []).map((a) => a.path) : [])),
  );
}

/** Whether a Tauri scope pattern list matches `path` (exact, or under a `dir/**` entry). */
function matches(patterns: string[], path: string): boolean {
  return patterns.some((p) => p === path || (p.endsWith("/**") && path.startsWith(p.slice(0, -2))));
}

describe("generated read-scope capability", () => {
  it("matches the surface registry", () => {
    const expected = (Object.keys(PLATFORMS) as Array<keyof typeof PLATFORMS>).map((platform) => {
      const { files, directories } = homeReadScope(platform);
      const allow = [
        ...[...files].sort().map((p) => ({ path: `$HOME/${p}` })),
        ...[...directories].sort().flatMap((d) => [{ path: `$HOME/${d}` }, { path: `$HOME/${d}/**` }]),
      ];
      return {
        identifier: `generated-read-scope-${platform}`,
        platforms: [PLATFORMS[platform]],
        windows: ["main"],
        permissions: READ_COMMANDS.map((identifier) => ({ identifier, allow })),
      };
    });
    expect(generated().map(({ identifier, platforms, windows, permissions }) => ({ identifier, platforms, windows, permissions })))
      .toEqual(expected);
  });

  it("generated detection data matches the registry", () => {
    expect(readJson(join(process.cwd(), "src-tauri", "generated", "detection.json"))).toEqual(detectionTargets());
  });

  it("grants read commands only: never fs:scope, mkdir or any write", () => {
    for (const cap of generated()) {
      for (const p of cap.permissions) {
        const id = typeof p === "string" ? p : p.identifier;
        expect(READ_COMMANDS).toContain(id);
      }
    }
  });

  it("lets the Machine page read a new surface's store (Zed settings on darwin)", () => {
    const darwin = generated().filter((c) => c.platforms?.includes("macOS"));
    expect(matches(allowsOn(darwin, "fs:allow-read-text-file"), "$HOME/.config/zed/settings.json")).toBe(true);
    expect(matches(allowsOn(darwin, "fs:allow-read-dir"), "$HOME/.kiro/skills/demo")).toBe(true);
  });

  it("keeps every generated read path out of the global scope and mkdir's reach", () => {
    const all = [defaultCap(), ...generated()];
    const global = allowsOn(all, "fs:scope");
    const mkdir = [...global, ...allowsOn(all, "fs:allow-mkdir")];
    // mkdir reaches no more than it did at the branch base.
    for (const p of mkdir) expect(BASE_FS_SCOPE).toContain(p);
    // No generated entry was copied into a global or mkdir list.
    const readPaths = new Set(READ_COMMANDS.flatMap((id) => allowsOn(generated(), id)));
    for (const p of mkdir) expect(readPaths.has(p) && !BASE_FS_SCOPE.includes(p)).toBe(false);
    // The read-only Devin legacy store is readable but never mkdir-reachable.
    for (const path of ["$HOME/.codeium/windsurf", "$HOME/.codeium/windsurf/mcp_config.json", "$HOME/.codeium/windsurf/new-dir"]) {
      expect(matches(mkdir, path)).toBe(false);
    }
    expect(matches(allowsOn(generated(), "fs:allow-read-text-file"), "$HOME/.codeium/windsurf/mcp_config.json")).toBe(true);
  });

  it("has no hand widening: no home root, no absolute or parent paths", () => {
    for (const p of READ_COMMANDS.flatMap((id) => allowsOn(generated(), id))) {
      expect(p.startsWith("$HOME/")).toBe(true);
      const rest = p.slice("$HOME/".length);
      expect(rest.length).toBeGreaterThan(0);
      expect(rest.startsWith("/") || rest.split("/").includes("..")).toBe(false);
    }
  });
});
