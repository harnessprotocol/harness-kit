// The website builds the add command without importing core; this holds the two together.
import { describe, expect, it } from "vitest";
import { buildKit, SKILL_FOLDERS } from "../../../../website/lib/index-api/kit.js";
import { TOOLS } from "../../../../website/lib/index-api/recipes.js";
import { TARGETS } from "../../src/adapters/target-metadata.js";
import { projectSkillDir } from "../../src/compile/skills.js";
import { parseKitRef } from "../../src/kit/ref.js";
import { COMPILE_SURFACE_IDS, resolveTargetAlias } from "../../src/surfaces/types.js";

describe("website kit panel", () => {
  it("lists every tool under the folder core writes (K-3)", () => {
    const listed = SKILL_FOLDERS.flatMap(({ folder, tools }) => tools.map(([id, label]) => `${id} ${label} ${folder}`));
    const written = COMPILE_SURFACE_IDS.map(
      (id) => `${id} ${TARGETS.find((target) => target.id === id)!.label} ${projectSkillDir(id)}`,
    );
    expect(listed.sort()).toEqual(written.sort());
  });

  it("says where `add` writes each tool's skills (marketplace-install I-2)", () => {
    for (const tool of TOOLS.filter((t) => t.kit)) {
      const target = TARGETS.find((t) => t.id === resolveTargetAlias(tool.kit!));
      expect(`~/${target?.globalSkillsDir}`, tool.id).toBe(tool.kitDir);
    }
  });

  it("builds references the command accepts (K-2)", () => {
    const id = "gh:acme/skills/skills/review";
    const record = { itemId: id, kind: "skill", repo: "acme/skills", path: "skills/review", commit: "a".repeat(40), digest: "b".repeat(64) };
    const kit = buildKit([{ id, detail: { blocked: false, item: { kind: "skill" }, latest: { record } } as never }]);
    expect(parseKitRef(kit.items[0]!.ref)).toEqual({ itemId: id, digest: "b".repeat(32) });
  });
});
