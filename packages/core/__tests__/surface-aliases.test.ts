import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { parseHarness } from "../src/parser/parse-harness.js";
import { validateHarness } from "../src/schema/validate.js";
import { fromBundle, toBundle } from "../src/definitions/bundle.js";
import { SURFACES, getSurface } from "../src/surfaces/registry.js";
import {
  FAMILY_ALIASES,
  SURFACE_ALIASES,
  SURFACE_IDS,
  resolveFamilyAlias,
  resolveRenamedSurfaceId,
  surfaceSpellings,
  resolveSurfaceAlias,
  resolveTargetAlias,
  TARGET_ALIASES,
} from "../src/surfaces/types.js";
import { migrateToCurrent } from "../src/portability/migrate-v21.js";
import { getTarget } from "../src/adapters/target-metadata.js";

describe("surface aliases", () => {
  it("maps legacy ids to the renamed surfaces", () => {
    expect(SURFACE_ALIASES).toEqual({
      cursor: "grok-build",
      windsurf: "devin",
      "agents-md": "codex",
    });
    expect(resolveSurfaceAlias("cursor")).toBe("grok-build");
    expect(resolveSurfaceAlias("windsurf")).toBe("devin");
    expect(resolveSurfaceAlias("agents-md")).toBe("codex");
  });

  it("passes canonical and unknown names through", () => {
    for (const id of SURFACE_IDS) expect(resolveSurfaceAlias(id)).toBe(id);
    expect(resolveSurfaceAlias("bogus")).toBe("bogus");
    expect(resolveSurfaceAlias("toString")).toBe("toString");
  });

  it("keeps the deprecated target-alias exports pointing at the same data", () => {
    expect(TARGET_ALIASES).toBe(SURFACE_ALIASES);
    expect(resolveTargetAlias("cursor")).toBe("grok-build");
  });

  it("the rename-only resolver leaves agents-md alone", () => {
    expect(resolveRenamedSurfaceId("cursor")).toBe("grok-build");
    expect(resolveRenamedSurfaceId("windsurf")).toBe("devin");
    expect(resolveRenamedSurfaceId("agents-md")).toBe("agents-md");
    expect(surfaceSpellings("codex")).toEqual(["codex"]);
    expect(surfaceSpellings("cursor")).toEqual(["grok-build", "cursor"]);
  });

  it("renames product families", () => {
    expect(FAMILY_ALIASES).toEqual({ cursor: "grok", windsurf: "devin" });
    expect(resolveFamilyAlias("cursor")).toBe("grok");
    expect(resolveFamilyAlias("windsurf")).toBe("devin");
    expect(resolveFamilyAlias("claude")).toBe("claude");
  });

  it("drops the legacy ids from SURFACE_IDS", () => {
    const ids = SURFACE_IDS as readonly string[];
    expect(ids).toContain("grok-build");
    expect(ids).toContain("devin");
    expect(ids).not.toContain("cursor");
    expect(ids).not.toContain("windsurf");
  });

  it("registry descriptor aliases agree with SURFACE_ALIASES", () => {
    const fromRegistry: Record<string, string> = {};
    for (const s of SURFACES) for (const a of s.aliases ?? []) fromRegistry[a] = s.id;
    expect(fromRegistry).toEqual({ cursor: "grok-build", windsurf: "devin" });
    for (const [alias, id] of Object.entries(fromRegistry)) {
      expect(SURFACE_ALIASES[alias]).toBe(id);
    }
  });

  it("labels the renamed surfaces", () => {
    expect(getSurface("grok-build").label).toBe("Grok Build");
    expect(getSurface("devin").label).toBe("Devin");
    expect(getSurface("grok-build").family).toBe("grok");
    expect(getSurface("devin").family).toBe("devin");
    expect(getTarget("grok-build").label).toBe("Grok Build");
    expect(getTarget("devin").label).toBe("Devin");
  });
});

describe("legacy ids at input boundaries", () => {
  it("round-trips legacy vendor keys to canonical ids", () => {
    const yaml = [
      'version: "2.1"',
      "metadata:",
      "  name: legacy",
      "  description: legacy ids",
      "vendor:",
      "  cursor:",
      "    rules: a",
      "  windsurf:",
      "    rules: b",
      "",
    ].join("\n");
    const { config } = parseHarness(yaml);
    expect(Object.keys(config.vendor ?? {})).toEqual(["grok-build", "devin"]);
    expect(validateHarness(config).valid).toBe(true);
    const emitted = stringify(config);
    expect(emitted).toContain("grok-build:");
    expect(emitted).toContain("devin:");
    expect(emitted).not.toContain("cursor");
    expect(emitted).not.toContain("windsurf");
  });

  it("merges both spellings of a vendor key, canonical entries winning", () => {
    const { config } = parseHarness(
      [
        'version: "2.1"',
        "metadata:",
        "  name: both",
        "vendor:",
        "  cursor:",
        "    a: old",
        "    b: only-legacy",
        "  grok-build:",
        "    a: new",
        "",
      ].join("\n"),
    );
    expect(config.vendor).toEqual({ "grok-build": { a: "new", b: "only-legacy" } });
  });

  it("still validates documents that spell the legacy vendor keys", () => {
    const result = validateHarness({
      version: "2.1",
      metadata: { name: "x", description: "legacy ids" },
      vendor: { cursor: { a: 1 }, windsurf: { b: 2 } },
    });
    expect(result.valid).toBe(true);
  });

  it("fromBundle accepts legacy ids and families", () => {
    const bundle = JSON.parse(
      JSON.stringify(toBundle({ surfaces: SURFACES, capabilityMatrix: {}, bundleNumber: 1 })),
    );
    for (const s of bundle.surfaces) {
      if (s.id === "grok-build") {
        s.id = "cursor";
        s.family = "cursor";
        delete s.aliases;
      }
      if (s.id === "devin") {
        s.id = "windsurf";
        s.family = "windsurf";
      }
    }
    const revived = fromBundle(bundle);
    const grok = revived.surfaces.find((s) => s.id === "grok-build");
    const devin = revived.surfaces.find((s) => s.id === "devin");
    expect(grok?.family).toBe("grok");
    expect(devin?.family).toBe("devin");
    expect(revived.surfaces.some((s) => (s.id as string) === "cursor")).toBe(false);
  });

  it("fromBundle still rejects an unknown id", () => {
    const bundle = JSON.parse(
      JSON.stringify(toBundle({ surfaces: SURFACES, capabilityMatrix: {}, bundleNumber: 1 })),
    );
    bundle.surfaces[0].id = "nonsense";
    expect(() => fromBundle(bundle)).toThrow(/not a known surface id/);
  });
});

describe("migrateToCurrent renames cursor/windsurf vendor keys", () => {
  it("reports the rename and merges both spellings, canonical winning", () => {
    const { config, changes } = migrateToCurrent({
      version: "2.1",
      vendor: { cursor: { a: "old", b: 1 }, "grok-build": { a: "new" }, windsurf: { c: 2 } },
    } as never);
    expect(config.vendor).toEqual({ "grok-build": { a: "new", b: 1 }, devin: { c: 2 } });
    expect(changes.some((c) => c.includes("windsurf") && c.includes("devin"))).toBe(true);
  });
});
