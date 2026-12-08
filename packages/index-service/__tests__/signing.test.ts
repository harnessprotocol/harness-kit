import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BLOCKLIST_TTL_MS,
  LocalSigner,
  MemoryIndexRepository,
  canonicalJson,
  runSignJob,
  signRecord,
  signedBytes,
  verifyRecord,
} from "../src/index.js";
import type { BlocklistPayload, SignedVersionRecord } from "../src/index.js";

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

const DIGEST = "a".repeat(64);
const record: SignedVersionRecord = {
  itemId: "gh:acme/pdf",
  repo: "acme/pdf",
  path: "skills/pdf",
  commit: "c".repeat(40),
  digest: DIGEST,
  installedDigest: "b".repeat(64),
  scanLabel: "Clean",
  criticalCount: 0,
  license: "MIT",
  signedAt: "2026-12-07T00:00:00.000Z",
};

describe("canonicalJson", () => {
  it("sorts keys and is stable", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(canonicalJson({ a: { c: 3, d: 2 }, b: 1 })).toBe(canonicalJson({ b: 1, a: { d: 2, c: 3 } }));
  });

  it("keeps array order, and sorts keys by UTF-16 code unit", () => {
    expect(canonicalJson([3, 1, "x", null, true])).toBe('[3,1,"x",null,true]');
    expect(canonicalJson({ b: 1, B: 2, "é": 3, "😀": 4, z: 5 })).toBe(
      '{"B":2,"b":1,"z":5,"é":3,"😀":4}',
    );
  });

  it("escapes strings exactly as JSON.stringify", () => {
    expect(canonicalJson({ s: 'a"b\\c\n\u0001 ' })).toBe(`{"s":${JSON.stringify('a"b\\c\n\u0001 ')}}`);
  });

  it("rejects values with no canonical form", () => {
    expect(() => canonicalJson({ a: undefined })).toThrow();
    expect(() => canonicalJson(undefined)).toThrow();
    expect(() => canonicalJson(NaN)).toThrow();
    expect(() => canonicalJson(Infinity)).toThrow();
    expect(() => canonicalJson(1.5)).toThrow();
    expect(() => canonicalJson(2 ** 53)).toThrow();
    expect(() => canonicalJson(10n)).toThrow();
    expect(() => canonicalJson(() => 1)).toThrow();
    expect(() => canonicalJson(Symbol("x"))).toThrow();
    expect(() => canonicalJson(new Date())).toThrow();
    expect(() => canonicalJson(new Map())).toThrow();
    expect(() => canonicalJson(Object.create({ inherited: 1 }))).toThrow();
    expect(() => canonicalJson([1, , 2])).toThrow();
    expect(() => canonicalJson({ s: "\ud800" })).toThrow();
    expect(() => canonicalJson({ [Symbol("k")]: 1 })).toThrow();
    expect(() => canonicalJson(JSON.parse('{"__proto__": 1}'))).toThrow();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => canonicalJson(cyclic)).toThrow();
  });

  it("accepts null-prototype objects and safe integers", () => {
    expect(canonicalJson(Object.assign(Object.create(null), { n: -7, m: Number.MAX_SAFE_INTEGER }))).toBe(
      `{"m":${Number.MAX_SAFE_INTEGER},"n":-7}`,
    );
  });
});

describe("signing", () => {
  it("round trip with LocalSigner verifies", async () => {
    const { privatePem, publicPem } = keyPair();
    const signer = new LocalSigner(privatePem, "test-key");
    const envelope = await signRecord("version", record, signer);
    expect(envelope.keyId).toBe("test-key");
    expect(envelope.record).toEqual(record);
    expect(verifyRecord("version", envelope, publicPem, "test-key")).toBe(true);
  });

  it("signs the domain prefix plus canonical JSON", () => {
    const text = (kind: "version" | "blocklist") => new TextDecoder().decode(signedBytes(kind, { a: 1 }));
    expect(text("version")).toBe('harness-kit-index/v1/version\n{"a":1}');
    expect(text("blocklist")).toBe('harness-kit-index/v1/blocklist\n{"a":1}');
  });

  it("any field change fails verification", async () => {
    const { privatePem, publicPem } = keyPair();
    const envelope = await signRecord("version", record, new LocalSigner(privatePem, "k"));
    const flipped = { ...envelope, record: { ...envelope.record, digest: "a".repeat(63) + "b" } };
    expect(verifyRecord("version", flipped, publicPem, "k")).toBe(false);
    for (const [field, value] of [
      ["criticalCount", 1],
      ["scanLabel", "Clean "],
      ["license", "GPL"],
      ["signedAt", "2026-12-07T00:00:01.000Z"],
    ] as const) {
      const changed = { ...envelope, record: { ...envelope.record, [field]: value } };
      expect(verifyRecord("version", changed, publicPem, "k"), field).toBe(false);
    }
    const extra = { ...envelope, record: { ...envelope.record, extra: 1 } };
    expect(verifyRecord("version", extra as never, publicPem, "k")).toBe(false);
  });

  it("rejects a wrong kind, key, key id, or mangled signature", async () => {
    const { privatePem, publicPem } = keyPair();
    const other = keyPair();
    const envelope = await signRecord("version", record, new LocalSigner(privatePem, "k"));
    expect(verifyRecord("blocklist", envelope as never, publicPem, "k")).toBe(false);
    expect(verifyRecord("version", envelope, other.publicPem, "k")).toBe(false);
    expect(verifyRecord("version", envelope, publicPem, "other-id")).toBe(false);
    expect(verifyRecord("version", { ...envelope, signature: "" }, publicPem, "k")).toBe(false);
    expect(verifyRecord("version", { ...envelope, signature: envelope.signature + "AA" }, publicPem, "k")).toBe(false);
    expect(verifyRecord("version", envelope, "not a pem", "k")).toBe(false);
  });

  it("a version signature cannot be replayed as a blocklist", async () => {
    const { privatePem, publicPem } = keyPair();
    const signer = new LocalSigner(privatePem, "k");
    const payload = { entries: [], signedAt: "2026-12-07T00:00:00.000Z", expiresAt: "2026-12-14T00:00:00.000Z" };
    const asVersion = await signRecord("version", payload as never, signer);
    expect(verifyRecord("blocklist", asVersion as never, publicPem, "k")).toBe(false);
  });

  it("LocalSigner rejects a non-P-256 key", () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect(() => new LocalSigner(privateKey.export({ type: "pkcs8", format: "pem" }).toString(), "k")).toThrow();
  });
});

describe("fixture envelopes (the Rust twin reads this file)", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/signed-record.json", import.meta.url), "utf8")) as Record<
    "version" | "blocklist",
    {
      prefix: string;
      canonicalJson: string;
      record: unknown;
      signature: string;
      keyId: string;
      publicKeyPem: string;
    }
  >;

  it("documents the exact prefixes", () => {
    expect(fixture.version.prefix).toBe("harness-kit-index/v1/version\n");
    expect(fixture.blocklist.prefix).toBe("harness-kit-index/v1/blocklist\n");
  });

  for (const kind of ["version", "blocklist"] as const) {
    it(`${kind} envelope verifies and carries its exact canonical JSON`, () => {
      const f = fixture[kind];
      expect(canonicalJson(f.record)).toBe(f.canonicalJson);
      expect(new TextDecoder().decode(signedBytes(kind, f.record))).toBe(f.prefix + f.canonicalJson);
      expect(verifyRecord(kind, { record: f.record as never, signature: f.signature, keyId: f.keyId }, f.publicKeyPem, f.keyId)).toBe(true);
    });

    it(`${kind} envelope fails when any field is flipped`, () => {
      const f = fixture[kind];
      const env = { record: f.record as never, signature: f.signature, keyId: f.keyId };
      const flip = (s: string) => (s.endsWith("A") ? s.slice(0, -1) + "B" : s.slice(0, -1) + "A");
      const flipJson = (v: unknown, path: string[] = []): Array<unknown> => {
        // Yields a copy of v with each leaf string/number altered, one at a time.
        const out: unknown[] = [];
        const alter = (node: unknown, p: Array<string | number>): void => {
          if (typeof node === "string") out.push(set(f.record, p, flip(node)));
          else if (typeof node === "number") out.push(set(f.record, p, node + 1));
          else if (Array.isArray(node)) node.forEach((x, i) => alter(x, [...p, i]));
          else if (node && typeof node === "object") for (const [k, x] of Object.entries(node)) alter(x, [...p, k]);
        };
        alter(v, path);
        return out;
      };
      const variants = flipJson(f.record);
      expect(variants.length).toBeGreaterThan(5);
      for (const v of variants) expect(verifyRecord(kind, { ...env, record: v as never }, f.publicKeyPem, f.keyId)).toBe(false);
      expect(verifyRecord(kind, { ...env, signature: flip(f.signature) }, f.publicKeyPem, f.keyId)).toBe(false);
      expect(verifyRecord(kind, { ...env, keyId: flip(f.keyId) }, f.publicKeyPem, f.keyId)).toBe(false);
      const other = kind === "version" ? "blocklist" : "version";
      expect(verifyRecord(other, env, f.publicKeyPem, f.keyId)).toBe(false);
    });
  }

  it("blocklist fixture carries expiresAt = signedAt + 7 days", () => {
    const payload = fixture.blocklist.record as BlocklistPayload;
    expect(Date.parse(payload.expiresAt) - Date.parse(payload.signedAt)).toBe(BLOCKLIST_TTL_MS);
    expect(BLOCKLIST_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });
});

function set(root: unknown, path: Array<string | number>, value: unknown): unknown {
  const copy = structuredClone(root) as Record<string | number, unknown>;
  let cur = copy;
  for (const key of path.slice(0, -1)) cur = cur[key] as Record<string | number, unknown>;
  cur[path[path.length - 1]!] = value;
  return copy;
}

describe("runSignJob", () => {
  const report = (critical: number) => ({ critical_count: critical }) as never;
  const T0 = Date.parse("2026-12-07T00:00:00.000Z");

  async function seeded() {
    const repo = new MemoryIndexRepository();
    const { privatePem, publicPem } = keyPair();
    const signer = new LocalSigner(privatePem, "key-1");
    await repo.upsertItem({
      id: "gh:acme/pdf", kind: "skill", name: "pdf", description: "", repo: "acme/pdf", path: "skills/pdf",
      license: "MIT", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active",
    });
    await repo.addVersion({
      itemId: "gh:acme/pdf", digest: DIGEST, commit: "c".repeat(40), installedDigest: "b".repeat(64),
      files: 2, indexedAt: "2026-12-01T00:00:00.000Z",
    });
    await repo.putScan({ itemId: "gh:acme/pdf", digest: DIGEST, report: report(2), label: "2 critical" });
    return { repo, signer, publicPem };
  }

  it("signs a scanned version with the item and scan fields, once", async () => {
    const { repo, signer, publicPem } = await seeded();
    const first = await runSignJob({ repo, signer, now: () => T0 });
    expect(first.versionsSigned).toBe(1);
    const stored = await repo.getSignature("version", `gh:acme/pdf|${DIGEST}`, "key-1");
    expect(stored?.payload).toEqual({
      itemId: "gh:acme/pdf", repo: "acme/pdf", path: "skills/pdf", commit: "c".repeat(40), digest: DIGEST,
      installedDigest: "b".repeat(64), scanLabel: "2 critical", criticalCount: 2, license: "MIT",
      signedAt: "2026-12-07T00:00:00.000Z",
    });
    expect(verifyRecord("version", { record: stored!.payload as never, signature: stored!.signature, keyId: "key-1" }, publicPem, "key-1")).toBe(true);
    const second = await runSignJob({ repo, signer, now: () => T0 + 1000 });
    expect(second.versionsSigned).toBe(0);
  });

  it("skips unscanned versions and delisted items; signs not_scanned", async () => {
    const { repo, signer } = await seeded();
    await repo.upsertItem({ id: "gh:acme/new", kind: "skill", name: "new", description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active" });
    await repo.addVersion({ itemId: "gh:acme/new", digest: "d".repeat(64), installedDigest: "d".repeat(64), files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
    await repo.upsertItem({ id: "gh:acme/gone", kind: "skill", name: "gone", description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "delisted" });
    await repo.addVersion({ itemId: "gh:acme/gone", digest: "e".repeat(64), installedDigest: "e".repeat(64), files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
    await repo.putScan({ itemId: "gh:acme/gone", digest: "e".repeat(64), report: report(0), label: "Clean" });
    await repo.upsertItem({ id: "gh:acme/ns", kind: "skill", name: "ns", description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active" });
    await repo.addVersion({ itemId: "gh:acme/ns", digest: "f".repeat(64), installedDigest: "f".repeat(64), files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
    await repo.putScan({ itemId: "gh:acme/ns", digest: "f".repeat(64), report: report(0), label: "Not scanned" });

    const result = await runSignJob({ repo, signer, now: () => T0 });
    expect(result.versionsSigned).toBe(2);
    expect(await repo.getSignature("version", `gh:acme/new|${"d".repeat(64)}`, "key-1")).toBeNull();
    expect(await repo.getSignature("version", `gh:acme/gone|${"e".repeat(64)}`, "key-1")).toBeNull();
    const ns = await repo.getSignature("version", `gh:acme/ns|${"f".repeat(64)}`, "key-1");
    expect((ns?.payload as SignedVersionRecord).scanLabel).toBe("Not scanned");
    expect("license" in (ns?.payload as object)).toBe(false);
  });

  it("re-signs under a new key id", async () => {
    const { repo } = await seeded();
    const a = keyPair();
    const b = keyPair();
    await runSignJob({ repo, signer: new LocalSigner(a.privatePem, "key-1"), now: () => T0 });
    const result = await runSignJob({ repo, signer: new LocalSigner(b.privatePem, "key-2"), now: () => T0 });
    expect(result.versionsSigned).toBe(1);
    expect(await repo.getSignature("version", `gh:acme/pdf|${DIGEST}`, "key-2")).not.toBeNull();
  });

  it("signs the blocklist with a 7 day expiry, re-signs on change and daily, not otherwise", async () => {
    const { repo, signer, publicPem } = await seeded();
    const first = await runSignJob({ repo, signer, now: () => T0 });
    expect(first.blocklistSigned).toBe(true);
    const sig1 = await repo.getSignature("blocklist", "blocklist", "key-1");
    const payload1 = sig1!.payload as BlocklistPayload;
    expect(payload1.entries).toEqual([]);
    expect(payload1.signedAt).toBe("2026-12-07T00:00:00.000Z");
    expect(payload1.expiresAt).toBe("2026-12-14T00:00:00.000Z");
    expect(verifyRecord("blocklist", { record: payload1 as never, signature: sig1!.signature, keyId: "key-1" }, publicPem, "key-1")).toBe(true);

    expect((await runSignJob({ repo, signer, now: () => T0 + 60 * 60 * 1000 })).blocklistSigned).toBe(false);

    await repo.block({ itemId: "gh:bad/z", reason: "malware", at: "2026-12-07T01:00:00.000Z" });
    await repo.block({ itemId: "gh:bad/a", digest: DIGEST, reason: "bad", at: "2026-12-07T01:30:00.000Z" });
    const changed = await runSignJob({ repo, signer, now: () => T0 + 2 * 60 * 60 * 1000 });
    expect(changed.blocklistSigned).toBe(true);
    const sig2 = await repo.getSignature("blocklist", "blocklist", "key-1");
    expect((sig2!.payload as BlocklistPayload).entries.map((e) => e.itemId)).toEqual(["gh:bad/a", "gh:bad/z"]);

    expect((await runSignJob({ repo, signer, now: () => T0 + 3 * 60 * 60 * 1000 })).blocklistSigned).toBe(false);
    expect((await runSignJob({ repo, signer, now: () => T0 + 27 * 60 * 60 * 1000 })).blocklistSigned).toBe(true);
  });

  it("counts a failing record and keeps going", async () => {
    const { repo, signer } = await seeded();
    await repo.upsertItem({ id: "gh:acme/bad", kind: "skill", name: "bad", description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active" });
    await repo.addVersion({ itemId: "gh:acme/bad", digest: "9".repeat(64), installedDigest: "9".repeat(64), files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
    await repo.putScan({ itemId: "gh:acme/bad", digest: "9".repeat(64), report: {} as never, label: "broken" });
    const result = await runSignJob({ repo, signer, now: () => T0 });
    expect(result.versionsSigned).toBe(1);
    expect(result.versionsFailed).toBe(1);
  });
});
