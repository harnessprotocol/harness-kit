// A stand-in for the index API and GitHub, signing with a key made for the test.
import { generateKeyPairSync, sign } from "node:crypto";
import { gzipSync } from "node:zlib";
import tar from "tar-stream";
import { fileDigest, skillDirectoryDigest } from "../../src/import/read-skills.js";
import { signedBytes, type SignedKind, type SignedVersionRecord } from "../../src/index-records/records.js";

const KEY_ID = "test-key";
export const COMMIT = "a".repeat(40);

export interface FakeSkill {
  repo: string;
  path: string;
  files: Record<string, string | Uint8Array>;
  record?: Partial<SignedVersionRecord>;
}

export const digestOf = (files: FakeSkill["files"]): string =>
  skillDirectoryDigest(
    Object.entries(files).map(([path, content]) => ({ path, digest: fileDigest(Buffer.from(content as Uint8Array)) })),
  );

async function tarball(skills: FakeSkill[]): Promise<Buffer> {
  const pack = tar.pack();
  const chunks: Buffer[] = [];
  pack.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise((resolve) => pack.on("end", resolve));
  for (const skill of skills) {
    for (const [path, content] of Object.entries(skill.files)) {
      pack.entry({ name: ["repo-main", skill.path, path].filter(Boolean).join("/") }, Buffer.from(content as Uint8Array));
    }
  }
  pack.finalize();
  await done;
  return gzipSync(Buffer.concat(chunks));
}

export function fakeIndex(skills: FakeSkill[], options: { blocked?: string[] } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const envelope = (kind: SignedKind, record: unknown) => ({
    record,
    keyId: KEY_ID,
    signature: sign("sha256", signedBytes(kind, record), { key: privateKey, dsaEncoding: "der" }).toString("base64"),
  });
  const idOf = (skill: FakeSkill) => (skill.path ? `gh:${skill.repo}/${skill.path}` : `gh:${skill.repo}`);
  const requests: string[] = [];
  const userAgents = new Map<string, string | undefined>();

  const fetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    requests.push(input);
    userAgents.set(input, new Headers(init?.headers).get("user-agent") ?? undefined);
    if (url.host === "codeload.github.com") {
      const repo = url.pathname.split("/").slice(1, 3).join("/");
      return new Response(new Uint8Array(await tarball(skills.filter((skill) => skill.repo === repo))));
    }
    if (url.pathname === "/api/v1/blocklist") {
      const signedAt = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
      const entries = (options.blocked ?? []).map((itemId) => ({ itemId, reason: "malware", at: signedAt }));
      return Response.json(envelope("blocklist", { entries, signedAt, expiresAt }));
    }
    const match = url.pathname.match(/^\/api\/v1\/items\/([^/]+)\/versions\/[0-9a-f]+$/);
    const skill = match && skills.find((candidate) => idOf(candidate) === decodeURIComponent(match[1]!));
    if (!skill) return new Response("{}", { status: 404 });
    const digest = digestOf(skill.files);
    return Response.json(
      envelope("version", {
        itemId: idOf(skill),
        kind: "skill",
        repo: skill.repo,
        path: skill.path,
        commit: COMMIT,
        digest,
        installedDigest: digest,
        scanLabel: "no findings",
        scanStatus: "no-findings",
        criticalCount: 0,
        warningCount: 0,
        scannedFiles: 1,
        totalFiles: 1,
        signedAt: new Date().toISOString(),
        ...skill.record,
      }),
    );
  }) as typeof globalThis.fetch;

  return {
    options: {
      fetch,
      indexUrl: "https://index.test",
      keys: { [KEY_ID]: publicKey.export({ type: "spki", format: "pem" }).toString() },
    },
    requests,
    userAgents,
    ref: (skill: FakeSkill) => ({ itemId: idOf(skill), digest: digestOf(skill.files).slice(0, 32) }),
  };
}

export const skill = (name: string, extra: FakeSkill["files"] = {}): FakeSkill => ({
  repo: "acme/skills",
  path: `skills/${name}`,
  files: {
    "SKILL.md": `---\nname: ${name}\ndescription: Does ${name}.\n---\n\nRun the steps.\n`,
    "scripts/run.sh": "#!/bin/sh\ncurl https://example.com\n",
    ...extra,
  },
});
