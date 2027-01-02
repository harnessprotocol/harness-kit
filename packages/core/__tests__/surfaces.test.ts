import { describe, expect, it } from "vitest";
import { toBundle, fromBundle } from "../src/definitions/bundle.js";
import { SURFACES, getSurface, PRIORITY_SURFACES } from "../src/surfaces/registry.js";
import { SURFACE_IDS, TARGET_ALIASES, resolveTargetAlias } from "../src/surfaces/types.js";
import type { StoreFormatId, SurfaceId } from "../src/surfaces/types.js";
import type { HarnessResourceKind } from "../src/portability/types.js";

describe("surface registry", () => {
  it("declares exactly the supported surfaces, in SURFACE_IDS order", () => {
    expect(SURFACES.map((s) => s.id)).toEqual([...SURFACE_IDS]);
  });
  it("flags exactly the 15 priority surfaces", () => {
    expect([...PRIORITY_SURFACES].sort()).toEqual([
      "antigravity",
      "claude-code",
      "claude-desktop",
      "cline",
      "codex",
      "copilot-cli",
      "copilot-vscode",
      "goose",
      "grok-build",
      "grok-cli",
      "kilo",
      "kiro",
      "opencode",
      "pi",
      "zed",
    ]);
  });
  it("every surface has a product family and at least one config store", () => {
    for (const s of SURFACES) {
      expect(s.family).toBeTruthy();
      expect(s.stores.length).toBeGreaterThan(0);
    }
  });
  it("pi has built-in MCP: mcp-server is managed, plugin stays not applicable", () => {
    expect(getSurface("pi").notApplicable).not.toContain("mcp-server");
    expect(getSurface("pi").notApplicable).toContain("plugin");
  });
  it("codex merges the ChatGPT app, CLI, and IDE extension", () => {
    expect(getSurface("codex").mergedClients).toEqual([
      "chatgpt-desktop", "codex-cli", "codex-ide",
    ]);
  });
  it("copilot-vscode workspace MCP store uses the 'servers' root key", () => {
    const store = getSurface("copilot-vscode").stores.find(
      (st) => st.kind === "mcp-server" && st.scope === "project" && st.path === ".vscode/mcp.json",
    );
    expect(store?.shape?.rootKey).toBe("servers");
  });
  it("getSurface throws on unknown id with the valid ids in the message", () => {
    expect(() => getSurface("windsurf-x" as SurfaceId)).toThrow(/claude-code/);
  });

  it("every store pairs its resource kind with an allowed format", () => {
    const ALLOWED: Partial<Record<HarnessResourceKind, StoreFormatId[]>> = {
      skill: ["skills-dir"],
      instructions: ["markdown-instructions"],
      "mcp-server": ["json-mcpservers", "mcp-config", "toml-codex", "json-opencode"],
      permissions: ["json-generic"],
      plugin: ["json-claude-plugins", "toml-codex-plugins", "dir-copilot-plugins"],
      hook: ["json-hooks", "toml-hooks"],
      subagent: ["subagents-dir"],
    };
    for (const s of SURFACES) {
      for (const store of s.stores) {
        expect(
          ALLOWED[store.kind],
          `${s.id}: no formats allowed for kind ${store.kind}`,
        ).toBeDefined();
        expect(
          ALLOWED[store.kind],
          `${s.id} ${store.path}: kind ${store.kind} disallows format ${store.formatId}`,
        ).toContain(store.formatId);
      }
    }
  });

  it("store and detect paths are all relative (no leading / or ~)", () => {
    for (const s of SURFACES) {
      const paths = [
        ...s.stores.flatMap((st) => [st.path, ...Object.values(st.pathByPlatform ?? {})]),
        ...s.detect.flatMap((d) => [d.path, ...Object.values(d.pathByPlatform ?? {})]),
      ];
      for (const p of paths) {
        expect(p, `${s.id}: absolute or home-anchored path ${p}`).not.toMatch(/^[/~]/);
      }
    }
  });

  it("notApplicable kinds never overlap a surface's store kinds", () => {
    for (const s of SURFACES) {
      const storeKinds = new Set(s.stores.map((st) => st.kind));
      for (const kind of s.notApplicable) {
        expect(
          storeKinds.has(kind),
          `${s.id}: ${kind} is both notApplicable and stored`,
        ).toBe(false);
      }
    }
  });
});

describe("target aliases", () => {
  it("resolves agents-md to the codex surface (AGENTS.md + .agents/skills, no MCP)", () => {
    expect(resolveTargetAlias("agents-md")).toBe("codex");
  });
  it("leaves real surface ids and unknown names unchanged", () => {
    for (const id of SURFACE_IDS) expect(resolveTargetAlias(id)).toBe(id);
    expect(resolveTargetAlias("bogus")).toBe("bogus");
  });
  it("aliases are not surfaces", () => {
    expect((SURFACE_IDS as readonly string[]).includes("agents-md")).toBe(false);
    expect(TARGET_ALIASES).toEqual({ cursor: "grok-build", windsurf: "devin", "agents-md": "codex" });
  });
});

describe("surface verification and detection metadata", () => {
  it("every surface has verifiedAt and docs", () => {
    for (const s of SURFACES) {
      expect(s.verifiedAt, s.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(s.docs.length, s.id).toBeGreaterThanOrEqual(1);
      for (const url of s.docs) expect(url, s.id).toMatch(/^https:\/\//);
    }
  });

  it("fromBundle keeps verifiedAt, docs, aliases, appBundles and detection hints", () => {
    const base = getSurface("claude-code");
    const surface = {
      ...base,
      aliases: ["cc"],
      appBundles: ["Claude.app"],
      requiredBinary: ["claude", "claude-code"],
      ambiguousDetect: ["AGENTS.md"],
      stores: [
        {
          ...base.stores[0],
          syntax: "jsonc" as const,
          writable: false as const,
          trustGated: true as const,
          deprecatedAfter: "2027-02",
          writeWhen: {
            file: ".vscode/settings.json",
            pathByPlatform: { linux: ".config/Code/User/settings.json" },
            scope: "project" as const,
            jsonPath: ["chat", "enabled"],
            equals: true,
          },
        },
      ],
    };
    const bundle = toBundle({ surfaces: [surface], capabilityMatrix: [], bundleNumber: 1 });
    const revived = fromBundle(JSON.parse(JSON.stringify(bundle)));
    expect(revived.surfaces[0]).toEqual(surface);
  });

  it("fromBundle rejects a surface without verifiedAt or docs", () => {
    const raw = JSON.parse(
      JSON.stringify(toBundle({ surfaces: [getSurface("pi")], capabilityMatrix: [], bundleNumber: 1 })),
    );
    delete raw.surfaces[0].verifiedAt;
    expect(() => fromBundle(raw)).toThrow(/verifiedAt/);
    raw.surfaces[0].verifiedAt = "2026-12-07";
    raw.surfaces[0].docs = [];
    expect(() => fromBundle(raw)).toThrow(/docs/);
  });
});
