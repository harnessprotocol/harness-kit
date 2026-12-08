import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computeFileHash } from "../src/compile/check.js";
import { verifyHarnessIntegrity } from "../src/compile/integrity.js";
import {
  fileDigest,
  legacySkillDirectoryDigest,
  matchesSkillDirectoryDigest,
  skillDirectoryDigest,
} from "../src/import/read-skills.js";
import type { HarnessConfig } from "../src/types.js";
import { MockFsProvider } from "./helpers/mock-fs.js";

interface Vector {
  name: string;
  files: Array<{ path: string; contentBase64: string }>;
  digest: string;
}

const vectors: Vector[] = JSON.parse(
  readFileSync(new URL("./fixtures/digest-vectors.json", import.meta.url), "utf8"),
);

describe("skill directory digest", () => {
  it("sorts by code unit, not locale", () => {
    const files = [
      { path: "a.md", digest: fileDigest(new TextEncoder().encode("a")) },
      { path: "README.md", digest: fileDigest(new TextEncoder().encode("r")) },
    ];
    expect(skillDirectoryDigest(files)).not.toBe(legacySkillDirectoryDigest(files));
    const sorted = [...files].sort((l, r) => (l.path < r.path ? -1 : l.path > r.path ? 1 : 0));
    expect(sorted.map((f) => f.path)).toEqual(["README.md", "a.md"]);
    expect(skillDirectoryDigest(files)).toBe(skillDirectoryDigest([...files].reverse()));
  });

  it("fileDigest equals computeFileHash for UTF-8 text", () => {
    expect(fileDigest(new TextEncoder().encode("héllo"))).toBe(computeFileHash("héllo"));
  });

  it("matches either the current or the legacy digest", () => {
    const files = [
      { path: "a.md", digest: fileDigest(new TextEncoder().encode("a")) },
      { path: "README.md", digest: fileDigest(new TextEncoder().encode("r")) },
    ];
    expect(matchesSkillDirectoryDigest(files, skillDirectoryDigest(files))).toBe(true);
    expect(matchesSkillDirectoryDigest(files, legacySkillDirectoryDigest(files))).toBe(true);
    expect(matchesSkillDirectoryDigest(files, "0".repeat(64))).toBe(false);
  });

  // Format: digest = sha256 hex of JSON.stringify([{path, digest}]) with entries
  // sorted by UTF-16 code unit order; `digest` is the sha256 hex of the file bytes.
  describe("vectors", () => {
    it("covers the required cases", () => {
      expect(vectors.map((v) => v.name)).toEqual(
        expect.arrayContaining(["ascii", "mixed-case", "nested", "binary", "unicode-order"]),
      );
    });
    for (const vector of vectors) {
      it(vector.name, () => {
        const digest = skillDirectoryDigest(
          vector.files.map((file) => ({
            path: file.path,
            digest: fileDigest(new Uint8Array(Buffer.from(file.contentBase64, "base64"))),
          })),
        );
        expect(digest).toBe(vector.digest);
      });
    }
  });

  it("unicode-order vector separates UTF-16 order from UTF-8 byte order", () => {
    const paths = vectors.find((v) => v.name === "unicode-order")!.files.map((f) => f.path);
    const utf16 = [...paths].sort((l, r) => (l < r ? -1 : l > r ? 1 : 0));
    const utf8 = [...paths].sort((l, r) => Buffer.compare(Buffer.from(l), Buffer.from(r)));
    expect(utf16).not.toEqual(utf8);
  });

  it("integrity accepts a legacy pin", async () => {
    const contents: Record<string, string> = { "a.md": "a", "README.md": "r", "B.md": "b" };
    const legacy = legacySkillDirectoryDigest(
      Object.entries(contents).map(([path, content]) => ({ path, digest: computeFileHash(content) })),
    );
    expect(legacy).not.toBe(
      skillDirectoryDigest(
        Object.entries(contents).map(([path, content]) => ({ path, digest: computeFileHash(content) })),
      ),
    );
    const fs = new MockFsProvider(
      Object.fromEntries(Object.entries(contents).map(([p, c]) => [`/project/srv/${p}`, c])),
    );
    const config = {
      "mcp-servers": { srv: { transport: "stdio", command: "x", source: "./srv", integrity: { sha256: legacy } } },
    } as unknown as HarnessConfig;
    await expect(verifyHarnessIntegrity(config, fs, "/project")).resolves.toBeUndefined();
  });
});
