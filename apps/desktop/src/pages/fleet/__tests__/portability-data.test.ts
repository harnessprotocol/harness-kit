import { beforeEach, describe, expect, it, vi } from "vitest";

const files = new Map<string, string>();

const readHarnessFile = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/tauri", () => ({ readHarnessFile }));

vi.mock("../../../lib/harness-fs", () => ({
  TauriFsProvider: vi.fn().mockImplementation(function (this: Record<string, unknown>, cwd: string) {
    this.cwd = () => cwd;
    this.joinPath = (...parts: string[]) => parts.join("/");
    this.exists = async (p: string) => files.has(p) || p.endsWith(".harness/backups");
    this.readFile = async (p: string) => {
      const content = files.get(p);
      if (content === undefined) throw new Error(`ENOENT ${p}`);
      return content;
    };
    this.readDir = async () => [];
    this.isDirectory = async () => false;
  }),
}));

vi.mock("@harness-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@harness-kit/core")>();
  return {
    ...actual,
    importProjectValidated: vi.fn(async () => ({ harnessConfig: {}, findings: {}, provenance: { conflicts: [] } })),
    profileToResources: vi.fn(() => []),
    reconcileResources: vi.fn(() => ({ operations: [], conflicts: [], losses: [] })),
    buildInventorySnapshot: vi.fn(() => ({})),
    resourcesToProfile: vi.fn(() => ({})),
  };
});

import { buildDesktopPortabilitySnapshot } from "../portability-data";

const profile = (name: string) =>
  `version: "2.1"\nkind: profile\nscope: personal\nmetadata:\n  name: ${name}\n  description: ${name}\n`;

/** Rust's answer for the personal profile; the webview fs never holds it. */
function rustReturns(files: Map<string, string>) {
  const fresh = files.get("/home/u/.harness/harness.yaml");
  const legacy = files.get("/home/u/.claude/harness.yaml");
  if (fresh !== undefined) readHarnessFile.mockResolvedValue({ found: true, content: fresh, path: "~/.harness/harness.yaml" });
  else if (legacy !== undefined) {
    readHarnessFile.mockResolvedValue({ found: true, content: legacy, path: "~/.claude/harness.yaml", legacy_claude_file: true });
  } else readHarnessFile.mockResolvedValue({ found: false, content: null, path: null });
}

describe("buildDesktopPortabilitySnapshot personal profile path", () => {
  beforeEach(() => {
    files.clear();
    readHarnessFile.mockReset();
  });

  it("reads ~/.harness/harness.yaml through readHarnessFile, not the fs provider", async () => {
    files.set("/home/u/.harness/harness.yaml", profile("new"));
    rustReturns(files);
    // The webview fs cannot see the file, as in the app.
    files.delete("/home/u/.harness/harness.yaml");
    const snapshot = await buildDesktopPortabilitySnapshot("/home/u");
    expect(readHarnessFile).toHaveBeenCalledTimes(1);
    expect(snapshot.layers.map((l) => l.source)).toEqual(["/home/u/.harness/harness.yaml"]);
  });

  it("falls back to ~/.claude/harness.yaml when Rust reports the legacy file", async () => {
    files.set("/home/u/.claude/harness.yaml", profile("old"));
    rustReturns(files);
    const snapshot = await buildDesktopPortabilitySnapshot("/home/u");
    expect(snapshot.layers.map((l) => l.source)).toEqual(["/home/u/.claude/harness.yaml"]);
  });

  it("prefers the new file when both exist", async () => {
    files.set("/home/u/.claude/harness.yaml", profile("old"));
    files.set("/home/u/.harness/harness.yaml", profile("new"));
    rustReturns(files);
    const snapshot = await buildDesktopPortabilitySnapshot("/home/u");
    expect(snapshot.layers.map((l) => l.source)).toEqual(["/home/u/.harness/harness.yaml"]);
  });

  it("has no personal layer when Rust finds no file", async () => {
    rustReturns(files);
    const snapshot = await buildDesktopPortabilitySnapshot("/home/u");
    expect(snapshot.layers).toEqual([]);
  });
});

describe("retainManagedSourceOnlyResources legacy skill pins", () => {
  it("replaces the current skill with the base when its pin is a legacy localeCompare digest", async () => {
    const { computeFileHash, legacySkillDirectoryDigest, skillDirectoryDigest } = await import("@harness-kit/core");
    const { retainManagedSourceOnlyResources } = await import("../portability-data");
    const contents = { "a.md": "a", "README.md": "r", "SKILL.md": "s" };
    const entries = Object.entries(contents).map(([path, content]) => ({ path, digest: computeFileHash(content) }));
    const legacy = legacySkillDirectoryDigest(entries);
    expect(legacy).not.toBe(skillDirectoryDigest(entries));
    files.clear();
    for (const [path, content] of Object.entries(contents)) files.set(`/proj/.claude/skills/review/${path}`, content);
    const { TauriFsProvider } = await import("../../../lib/harness-fs");
    const fs = new (TauriFsProvider as unknown as new (cwd: string) => never)("/proj");
    const resource = (pin: string) => ({
      identity: { kind: "skill" },
      alias: "review",
      scope: "project",
      value: { integrity: { sha256: pin } },
    }) as never;
    const state = {
      version: 1,
      lastApplied: [resource("base")],
      ownership: entries.map((entry) => ({
        path: `.claude/skills/review/${entry.path}`,
        target: "claude-code",
        slot: "skills",
        digest: `sha256:${entry.digest}`,
        managed: true,
      })),
    } as never;
    const current = resource(legacy);
    const result = await retainManagedSourceOnlyResources(fs, [current], state);
    expect(result[0]).not.toBe(current);
    const stale = resource("0".repeat(64));
    expect((await retainManagedSourceOnlyResources(fs, [stale], state))[0]).toBe(stale);
  });
});
