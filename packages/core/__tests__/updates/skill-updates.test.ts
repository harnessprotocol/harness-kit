import { createSign, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  checkSkillUpdate,
  fetchSkillVersion,
  harnessSkills,
  installedDigest,
  isSkillPinned,
  parseSkillPins,
  setSkillPin,
  signedBytes,
  skillsCliSkills,
  updateCommand,
} from "../../src/index.js";
import type { InstalledFolder, TrackedSkill } from "../../src/index.js";

const A = "a".repeat(40);
const B = "b".repeat(40);
const ID = "gh:acme/tools/skills/pdf";
const SKILL: TrackedSkill = { name: "pdf", itemId: ID, from: "harness" };

const folder = (files: Record<string, string>): InstalledFolder => ({
  unlisted: 0,
  files: Object.entries(files).map(([path, text]) => ({ path, text, size: new TextEncoder().encode(text).length, head: [] })),
});
const OLD = { "SKILL.md": "---\nname: pdf\n---\nold\n" };
const NEW = { "SKILL.md": "---\nname: pdf\n---\nnew\n", "scripts/run me.sh": "echo hi\n" };
const oldDigest = installedDigest(folder(OLD))!;
const newDigest = installedDigest(folder(NEW))!;

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const keys = { test: publicKey.export({ type: "spki", format: "pem" }).toString() };
const sign = (kind: "version" | "blocklist", record: unknown) => ({
  record,
  keyId: "test",
  signature: createSign("SHA256").update(signedBytes(kind, record)).sign({ key: privateKey, dsaEncoding: "der" }).toString("base64"),
});

/** The index and GitHub, as a fetch. `over` replaces or removes single answers. */
function options(over: Record<string, Response | null> = {}) {
  const asked: string[] = [];
  const item = `https://index.test/api/v1/items/${encodeURIComponent(ID)}`;
  const answers: Record<string, () => unknown> = {
    [`${item}/versions`]: () => ({
      versions: [
        { digest: oldDigest, commit: A, indexedAt: "2026-12-01T00:00:00Z", current: false, blocked: false },
        { digest: newDigest, commit: B, indexedAt: "2026-12-20T00:00:00Z", current: true, blocked: false },
      ],
    }),
    [`${item}/versions/${newDigest}`]: () =>
      sign("version", { itemId: ID, kind: "skill", repo: "acme/tools", path: "skills/pdf", commit: B, digest: newDigest, installedDigest: newDigest, scanLabel: "", scanStatus: "no-findings", criticalCount: 0, warningCount: 0, scannedFiles: 2, totalFiles: 2, signedAt: "2026-12-20T00:00:00Z" }),
    "https://index.test/api/v1/blocklist": () => sign("blocklist", { entries: [], signedAt: "2027-01-01T00:00:00Z", expiresAt: "2027-01-08T00:00:00Z" }),
    [`https://api.github.com/repos/acme/tools/git/trees/${B}:skills%2Fpdf?recursive=1`]: () => ({
      truncated: false,
      tree: [
        { path: "SKILL.md", type: "blob", mode: "100644", size: 10 },
        { path: "scripts", type: "tree", mode: "040000" },
        { path: "scripts/run me.sh", type: "blob", mode: "100755", size: 10 },
      ],
    }),
  };
  const request = async (url: string) => {
    asked.push(url);
    if (url in over) return over[url] ?? new Response("", { status: 404 });
    if (url in answers) return Response.json(answers[url]!());
    const raw = `https://raw.githubusercontent.com/acme/tools/${B}/skills/pdf/`;
    const text = url.startsWith(raw) ? NEW[decodeURIComponent(url.slice(raw.length)) as keyof typeof NEW] : undefined;
    return text === undefined ? new Response("", { status: 404 }) : new Response(text);
  };
  return { asked, item, indexUrl: "https://index.test", keys, now: Date.parse("2027-01-02T00:00:00Z"), fetch: request as unknown as typeof fetch };
}

describe("where a skill came from", () => {
  it("reads commit-pinned entries of harness.yaml, and only those", () => {
    const yaml = `skills:
  - name: pdf
    source: acme/tools/skills/pdf@${A}
    integrity: { sha256: ${oldDigest} }
  - { name: root, source: "acme/one@${A}" }
  - { name: branch, source: acme/tools/x }
  - { name: local, source: ./skills/x }
  - { name: odd, source: "acme/tools/../x@${A}" }
`;
    expect(harnessSkills(yaml)).toEqual([
      { ...SKILL, digest: oldDigest },
      { name: "root", itemId: "gh:acme/one", from: "harness" },
    ]);
    expect(harnessSkills(": [")).toEqual([]);
  });

  it("reads GitHub entries of the skills CLI's lock file", () => {
    const lock = {
      version: 3,
      skills: {
        pdf: { sourceType: "github", source: "acme/tools", skillPath: "skills/pdf/SKILL.md" },
        root: { sourceType: "github", source: "acme/one", skillPath: "SKILL.md" },
        site: { sourceType: "well-known", source: "example.com" },
      },
    };
    expect(skillsCliSkills(JSON.stringify(lock)).map((s) => s.itemId)).toEqual([ID, "gh:acme/one"]);
    expect(skillsCliSkills("nope")).toEqual([]);
  });

  it("writes a command only for names that are safe to paste", () => {
    expect(updateCommand(SKILL, newDigest, "user")).toBe(`npx -y @harnessprotocol/cli add "${ID}@${newDigest.slice(0, 32)}" --personal`);
    expect(updateCommand({ ...SKILL, from: "skills-cli" }, newDigest, "user")).toBe('npx skills update "pdf"');
    expect(updateCommand({ ...SKILL, itemId: "gh:acme/tools/$(id)" }, newDigest, "user")).toBeNull();
    expect(updateCommand({ ...SKILL, name: 'x"; id; "', from: "skills-cli" }, newDigest, "user")).toBeNull();
    expect(updateCommand({ ...SKILL, name: "--global", from: "skills-cli" }, newDigest, "user")).toBeNull();
  });
});

describe("checkSkillUpdate", () => {
  it("compares the copy's own files first", async () => {
    expect(await checkSkillUpdate(SKILL, newDigest, options())).toMatchObject({ state: "current" });
    expect(await checkSkillUpdate(SKILL, oldDigest, options())).toMatchObject({
      state: "update",
      installed: { commit: A },
      latest: { commit: B },
    });
  });

  it("falls back to the recorded version, and says the copy was edited", async () => {
    const edited = "f".repeat(64);
    const pinned = { ...SKILL, digest: oldDigest };
    expect(await checkSkillUpdate(pinned, edited, options())).toMatchObject({ state: "update", edited: true });
    expect(await checkSkillUpdate(pinned, null, options())).not.toHaveProperty("edited");
    const unknown = await checkSkillUpdate(SKILL, edited, options());
    expect(unknown.state).toBe("different");
    expect(unknown).not.toHaveProperty("edited");
  });

  it("separates a skill the index lacks from an index that fails", async () => {
    const o = options();
    expect(await checkSkillUpdate(SKILL, null, options({ [`${o.item}/versions`]: null }))).toEqual({ state: "unlisted", versions: [] });
    await expect(checkSkillUpdate(SKILL, null, options({ [`${o.item}/versions`]: new Response("", { status: 500 }) }))).rejects.toThrow("answered 500");
  });
});

describe("fetchSkillVersion", () => {
  it("returns the files once signature, blocklist and digest all hold", async () => {
    expect(Object.fromEntries(await fetchSkillVersion(ID, newDigest, options()))).toEqual(NEW);
  });

  it("refuses changed bytes, an unsigned record, a rate limit and a link", async () => {
    const o = options();
    const tree = `https://api.github.com/repos/acme/tools/git/trees/${B}:skills%2Fpdf?recursive=1`;
    const fetchWith = (over: Record<string, Response | null>) => fetchSkillVersion(ID, newDigest, options(over));
    await expect(fetchWith({ [`https://raw.githubusercontent.com/acme/tools/${B}/skills/pdf/SKILL.md`]: new Response("evil") })).rejects.toThrow("do not match");
    await expect(fetchWith({ [`${o.item}/versions/${newDigest}`]: Response.json({}) })).rejects.toThrow("not signed");
    await expect(fetchWith({ "https://index.test/api/v1/blocklist": null })).rejects.toThrow("blocklist");
    await expect(fetchWith({ [tree]: new Response("", { status: 403 }) })).rejects.toThrow("limits how often");
    await expect(
      fetchWith({ [tree]: Response.json({ truncated: false, tree: [{ path: "x", type: "blob", mode: "120000", size: 1 }] }) }),
    ).rejects.toThrow("holds a link");
  });
});

describe("installedDigest", () => {
  it("is unknown when a file was not read exactly", () => {
    expect(installedDigest({ files: [], unlisted: 0 })).toBeNull();
    expect(installedDigest({ ...folder(OLD), unlisted: 1 })).toBeNull();
    const binary = folder(OLD);
    binary.files[0]!.size = 3;
    expect(installedDigest(binary)).toBeNull();
  });
});

describe("pins", () => {
  const pin = { itemId: ID, name: "pdf", scope: "user" as const };
  it("adds, keeps and removes", () => {
    const text = setSkillPin(null, pin, true, "2027-01-02T00:00:00Z");
    expect(isSkillPinned(parseSkillPins(text), pin)).toBe(true);
    expect(isSkillPinned(parseSkillPins(text), { ...pin, scope: "project" })).toBe(false);
    expect(parseSkillPins(setSkillPin(text, pin, false, ""))).toEqual([]);
  });
  it("throws on a file it cannot read, so it is never replaced", () => {
    expect(() => setSkillPin("{oops", pin, true, "")).toThrow();
    expect(() => parseSkillPins("[]")).toThrow("expected form");
  });
});
