import { createHash, createPrivateKey, createSign, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  BLOCKLIST_TTL_MS,
  KmsSigner,
  LocalSigner,
  MemoryIndexRepository,
  canonicalJson,
  crc32c,
  runSignJob,
  scanStatusOf,
  signRecord,
  signedBytes,
  verifyRecord,
} from "../src/index.js";
import type { BlocklistPayload, Item, KmsClientLike, SignedVersionRecord } from "../src/index.js";

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

const DIGEST = "a".repeat(64);
const record: SignedVersionRecord = {
  itemId: "gh:acme/pdf/skills/pdf",
  kind: "skill",
  repo: "acme/pdf",
  path: "skills/pdf",
  commit: "c".repeat(40),
  digest: DIGEST,
  installedDigest: "b".repeat(64),
  scanLabel: "Clean",
  scanStatus: "no-findings",
  criticalCount: 0,
  warningCount: 0,
  scannedFiles: 4,
  totalFiles: 5,
  license: "MIT",
  signedAt: "2026-12-07T00:00:00.000Z",
};

describe("canonicalJson", () => {
  it("sorts keys and is stable", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(canonicalJson({ a: { c: 3, d: 2 }, b: 1 })).toBe(canonicalJson({ b: 1, a: { d: 2, c: 3 } }));
  });

  it("keeps array order, sorts ASCII keys by code unit, and allows non-ASCII values", () => {
    expect(canonicalJson([3, 1, "x", null, true])).toBe('[3,1,"x",null,true]');
    expect(canonicalJson({ b: 1, B: 2, _: 3, "~": 4, z: 5, "": 6 })).toBe('{"":6,"B":2,"_":3,"b":1,"z":5,"~":4}');
    expect(canonicalJson({ s: "\u00e9\ud83d\ude00" })).toBe('{"s":"\u00e9\ud83d\ude00"}');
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
    expect(() => canonicalJson({ "\u00e9": 1 })).toThrow(/non-ASCII/);
    expect(() => canonicalJson({ "\ud83d\ude00": 1 })).toThrow(/non-ASCII/);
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
      ["kind", "plugin"],
    ] as const) {
      const changed = { ...envelope, record: { ...envelope.record, [field]: value } };
      expect(verifyRecord("version", changed, publicPem, "k"), field).toBe(false);
    }
    const extra = { ...envelope, record: { ...envelope.record, extra: 1 } };
    expect(verifyRecord("version", extra as never, publicPem, "k")).toBe(false);
    for (const [field, value] of [
      ["scanStatus", "not-scanned"],
      ["warningCount", 1],
      ["scannedFiles", 5],
      ["totalFiles", 6],
    ] as const) {
      const changed = { ...envelope, record: { ...envelope.record, [field]: value } };
      expect(verifyRecord("version", changed, publicPem, "k"), field).toBe(false);
    }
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

  it("verifyRecord rejects a P-384 or RSA public key", async () => {
    const { privatePem } = keyPair();
    const envelope = await signRecord("version", record, new LocalSigner(privatePem, "k"));
    const p384 = generateKeyPairSync("ec", { namedCurve: "secp384r1" }).publicKey.export({ type: "spki", format: "pem" }).toString();
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(verifyRecord("version", envelope, p384, "k")).toBe(false);
    expect(verifyRecord("version", envelope, rsa, "k")).toBe(false);
  });

  it("verifyRecord rejects a version record without a known item kind", async () => {
    const { privatePem, publicPem } = keyPair();
    const signer = new LocalSigner(privatePem, "k");
    const { kind: _kind, ...noKind } = record;
    for (const bad of [noKind, { ...record, kind: "rootkit" }, { ...record, kind: 1 }]) {
      const envelope = await signRecord("version", bad as never, signer);
      expect(verifyRecord("version", envelope, publicPem, "k")).toBe(false);
    }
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

  it("version fixture carries the item kind", () => {
    expect((fixture.version.record as SignedVersionRecord).kind).toBe("skill");
    expect(fixture.version.canonicalJson).toContain('"kind":"skill"');
  });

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
  const report = (critical: number, scan_status = "warnings") =>
    ({ scan_status, critical_count: critical, warning_count: 3, scanned_files: 7, total_files: 9 }) as never;
  const T0 = Date.parse("2026-12-07T00:00:00.000Z");

  async function seeded() {
    const repo = new MemoryIndexRepository();
    const { privatePem, publicPem } = keyPair();
    const signer = new LocalSigner(privatePem, "key-1");
    await repo.upsertItem({
      id: "gh:acme/pdf", kind: "skill", name: "pdf", description: "", repo: "acme/pdf",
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
      itemId: "gh:acme/pdf", kind: "skill", repo: "acme/pdf", commit: "c".repeat(40), digest: DIGEST,
      installedDigest: "b".repeat(64), scanLabel: "2 critical", scanStatus: "warnings", criticalCount: 2,
      warningCount: 3, scannedFiles: 7, totalFiles: 9, license: "MIT", signedAt: "2026-12-07T00:00:00.000Z",
    });
    expect(verifyRecord("version", { record: stored!.payload as never, signature: stored!.signature, keyId: "key-1" }, publicPem, "key-1")).toBe(true);
    const second = await runSignJob({ repo, signer, now: () => T0 + 1000 });
    expect(second.versionsSigned).toBe(0);
  });

  it("skips unscanned versions and delisted items; signs not_scanned", async () => {
    const { repo, signer } = await seeded();
    await repo.upsertItem({ id: "gh:acme/new", repo: "acme/new", kind: "skill", name: "new", description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active" });
    await repo.addVersion({ itemId: "gh:acme/new", digest: "d".repeat(64), installedDigest: "d".repeat(64), files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
    await repo.upsertItem({ id: "gh:acme/gone", repo: "acme/gone", kind: "skill", name: "gone", description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "delisted" });
    await repo.addVersion({ itemId: "gh:acme/gone", digest: "e".repeat(64), installedDigest: "e".repeat(64), files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
    await repo.putScan({ itemId: "gh:acme/gone", digest: "e".repeat(64), report: report(0), label: "Clean" });
    await repo.upsertItem({ id: "gh:acme/ns", repo: "acme/ns", kind: "skill", name: "ns", description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active" });
    await repo.addVersion({ itemId: "gh:acme/ns", digest: "f".repeat(64), installedDigest: "f".repeat(64), files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
    await repo.putScan({ itemId: "gh:acme/ns", digest: "f".repeat(64), report: report(0, "not_scanned"), label: "Not scanned" });

    const result = await runSignJob({ repo, signer, now: () => T0 });
    expect(result.versionsSigned).toBe(2);
    expect(await repo.getSignature("version", `gh:acme/new|${"d".repeat(64)}`, "key-1")).toBeNull();
    expect(await repo.getSignature("version", `gh:acme/gone|${"e".repeat(64)}`, "key-1")).toBeNull();
    const ns = await repo.getSignature("version", `gh:acme/ns|${"f".repeat(64)}`, "key-1");
    expect((ns?.payload as SignedVersionRecord).scanLabel).toBe("Not scanned");
    expect((ns?.payload as SignedVersionRecord).scanStatus).toBe("not-scanned");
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
    await repo.upsertItem({ id: "gh:acme/bad", repo: "acme/bad", kind: "skill", name: "bad", description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active" });
    await repo.addVersion({ itemId: "gh:acme/bad", digest: "9".repeat(64), installedDigest: "9".repeat(64), files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
    await repo.putScan({ itemId: "gh:acme/bad", digest: "9".repeat(64), report: {} as never, label: "broken" });
    // A report from before warning_count and the file counts existed.
    await repo.upsertItem({ id: "gh:acme/old", repo: "acme/old", kind: "skill", name: "old", description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active" });
    await repo.addVersion({ itemId: "gh:acme/old", digest: "8".repeat(64), installedDigest: "8".repeat(64), files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
    await repo.putScan({ itemId: "gh:acme/old", digest: "8".repeat(64), report: { scan_status: "passed", critical_count: 0 } as never, label: "Clean" });
    const result = await runSignJob({ repo, signer, now: () => T0 });
    expect(result.versionsSigned).toBe(1);
    expect(result.versionsFailed).toBe(2);
    expect(await repo.getSignature("version", `gh:acme/old|${"8".repeat(64)}`, "key-1")).toBeNull();
  });

  it("a prototype-key scan status is not a known status", async () => {
    const { repo, signer } = await seeded();
    for (const [n, status] of ["__proto__", "toString", "constructor"].entries()) {
      const id = `gh:acme/proto${n}`;
      await repo.upsertItem({ id, repo: `acme/proto${n}`, kind: "skill", name: id, description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active" });
      await repo.addVersion({ itemId: id, digest: `${n}`.repeat(64), installedDigest: `${n}`.repeat(64), files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
      await repo.putScan({ itemId: id, digest: `${n}`.repeat(64), report: report(0, status), label: "x" });
      expect(scanStatusOf(status)).toBeUndefined();
    }
    const result = await runSignJob({ repo, signer, now: () => T0 });
    expect(result.versionsFailed).toBe(3);
    expect(result.versionsSigned).toBe(1);
  });

  it("maps scan statuses to neutral names", async () => {
    const { repo, signer } = await seeded();
    const expected: Record<string, string> = { passed: "no-findings", warnings: "warnings", failed: "critical", not_scanned: "not-scanned" };
    let n = 0;
    for (const status of Object.keys(expected)) {
      const digest = String(n++).repeat(64);
      await repo.upsertItem({ id: `gh:acme/s${n}`, repo: `acme/s${n}`, kind: "skill", name: `s${n}`, description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active" });
      await repo.addVersion({ itemId: `gh:acme/s${n}`, digest, installedDigest: digest, files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
      await repo.putScan({ itemId: `gh:acme/s${n}`, digest, report: report(0, status), label: "x" });
      await runSignJob({ repo, signer, now: () => T0 });
      const stored = await repo.getSignature("version", `gh:acme/s${n}|${digest}`, "key-1");
      expect((stored?.payload as SignedVersionRecord).scanStatus).toBe(expected[status]);
    }
    const bogus = "7".repeat(64);
    await repo.upsertItem({ id: "gh:acme/bogus", repo: "acme/bogus", kind: "skill", name: "bogus", description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active" });
    await repo.addVersion({ itemId: "gh:acme/bogus", digest: bogus, installedDigest: bogus, files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
    await repo.putScan({ itemId: "gh:acme/bogus", digest: bogus, report: report(0, "mystery"), label: "x" });
    expect((await runSignJob({ repo, signer, now: () => T0 })).versionsFailed).toBe(1);
  });

  it("does not store a signature that fails self-verification", async () => {
    const { repo } = await seeded();
    const good = keyPair();
    const other = keyPair();
    // Signs with one key but claims the public key of another: a wrong-key or corrupt KMS response.
    const real = new LocalSigner(good.privatePem, "key-1");
    const lying = { keyId: "key-1", publicKeyPem: other.publicPem, sign: (b: Uint8Array) => real.sign(b) };
    const garbage = { keyId: "key-1", publicKeyPem: good.publicPem, sign: async () => new Uint8Array([1, 2, 3]) };
    for (const signer of [lying, garbage]) {
      await expect(runSignJob({ repo, signer, now: () => T0 })).rejects.toThrow(/blocklist signature/);
      expect(await repo.getSignature("version", `gh:acme/pdf|${DIGEST}`, "key-1")).toBeNull();
      expect(await repo.getSignature("blocklist", "blocklist", "key-1")).toBeNull();
    }
  });

  it("does not store a version signature once the item is delisted", async () => {
    const { repo, signer } = await seeded();
    const racing = {
      keyId: signer.keyId,
      publicKeyPem: signer.publicKeyPem,
      sign: async (b: Uint8Array) => {
        const item = (await repo.getItem("gh:acme/pdf"))!;
        await repo.upsertItem({ ...item, status: "delisted" });
        return signer.sign(b);
      },
    };
    const result = await runSignJob({ repo, signer: racing, now: () => T0 });
    expect(result.versionsSigned).toBe(0);
    expect(await repo.getSignature("version", `gh:acme/pdf|${DIGEST}`, "key-1")).toBeNull();
  });
});

describe("runSignJob record checks", () => {
  const T0 = Date.parse("2026-12-07T00:00:00.000Z");
  const scanned = { scan_status: "passed", critical_count: 0, warning_count: 0, scanned_files: 1, total_files: 1 } as never;

  async function withVersion(
    repo: MemoryIndexRepository,
    item: Partial<Item> & { id: string },
    version: { digest?: string; installedDigest?: string; commit?: string } = {},
  ) {
    const digest = version.digest ?? "a".repeat(64);
    await repo.upsertItem({ kind: "skill", name: "x", description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active", ...item });
    await repo.addVersion({
      itemId: item.id, digest, installedDigest: version.installedDigest ?? "b".repeat(64),
      ...(version.commit !== undefined ? { commit: version.commit } : {}), files: 1, indexedAt: "2026-12-01T00:00:00.000Z",
    });
    await repo.putScan({ itemId: item.id, digest, report: scanned, label: "No known patterns found" });
    return `${item.id}|${digest}`;
  }

  it("signs the item kind and a consistent nested gh id", async () => {
    const repo = new MemoryIndexRepository();
    const signer = new LocalSigner(keyPair().privatePem, "key-1");
    const subject = await withVersion(repo, { id: "gh:acme/tools/skills/pdf", repo: "acme/tools", path: "skills/pdf", kind: "plugin" }, { commit: "1".repeat(40) });
    expect((await runSignJob({ repo, signer, now: () => T0 })).versionsSigned).toBe(1);
    const stored = await repo.getSignature("version", subject, "key-1");
    expect((stored?.payload as SignedVersionRecord).kind).toBe("plugin");
  });

  it("skips and logs a version whose id does not match its repo and path, or whose digests or commit are malformed", async () => {
    const repo = new MemoryIndexRepository();
    const signer = new LocalSigner(keyPair().privatePem, "key-1");
    const bad = [
      await withVersion(repo, { id: "gh:acme/pdf", repo: "evil/pdf" }),
      await withVersion(repo, { id: "gh:acme/pdf2", repo: "acme/pdf2", path: "skills/other" }),
      await withVersion(repo, { id: "gh:acme/pdf3/skills/a", repo: "acme/pdf3", path: "skills/b" }),
      await withVersion(repo, { id: "gh:acme/norepo" }),
      await withVersion(repo, { id: "gh:acme/d1", repo: "acme/d1" }, { digest: "A".repeat(64) }),
      await withVersion(repo, { id: "gh:acme/d2", repo: "acme/d2" }, { digest: "a".repeat(63) }),
      await withVersion(repo, { id: "gh:acme/d3", repo: "acme/d3" }, { installedDigest: "zz" }),
      await withVersion(repo, { id: "gh:acme/c1", repo: "acme/c1" }, { commit: "main" }),
      await withVersion(repo, { id: "gh:acme/c2", repo: "acme/c2" }, { commit: "g".repeat(40) }),
      await withVersion(repo, { id: "mcp:io.example/srv", path: "x" }),
      await withVersion(repo, { id: "mcp:io.example/srv2", repo: "not a repo" }),
      await withVersion(repo, { id: "gh:acme/k1", repo: "acme/k1", kind: "rootkit" as never }),
    ];
    const good = [
      await withVersion(repo, { id: "gh:acme/ok", repo: "acme/ok" }, { commit: "f".repeat(40) }),
      await withVersion(repo, { id: "mcp:io.example/fine", repo: "acme/fine", kind: "mcp-server" }),
    ];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await runSignJob({ repo, signer, now: () => T0 });
    const logged = error.mock.calls.map((c) => String(c[0]));
    error.mockRestore();
    expect(result.versionsSigned).toBe(good.length);
    expect(result.versionsFailed).toBe(bad.length);
    for (const subject of bad) expect(await repo.getSignature("version", subject, "key-1"), subject).toBeNull();
    for (const subject of good) expect(await repo.getSignature("version", subject, "key-1"), subject).not.toBeNull();
    expect(logged.length).toBe(bad.length);
    expect(logged.join("\n")).not.toContain("PRIVATE KEY");
  });
});

describe("runSignJob batching and order", () => {
  const T0 = Date.parse("2026-12-07T00:00:00.000Z");

  async function many(repo: MemoryIndexRepository, n: number, status = "passed", prefix = "v") {
    for (let i = 0; i < n; i++) {
      const id = `gh:acme/${prefix}${i}`;
      const digest = createHash("sha256").update(id).digest("hex");
      await repo.upsertItem({ id, repo: `acme/${prefix}${i}`, kind: "skill", name: id, description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active" });
      await repo.addVersion({ itemId: id, digest, installedDigest: digest, files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
      await repo.putScan({ itemId: id, digest, report: { scan_status: status, critical_count: 0, warning_count: 0, scanned_files: 1, total_files: 1 } as never, label: "x" });
    }
  }

  it("pages through unsigned versions by n, each page after the last, and signs them all", async () => {
    const repo = new MemoryIndexRepository();
    await many(repo, 7);
    const calls: Array<{ window?: number; after?: number; last: number | null }> = [];
    const real = repo.listUnsignedVersions.bind(repo);
    repo.listUnsignedVersions = async (keyId: string, after?: number, window?: number) => {
      const page = await real(keyId, after, window);
      calls.push({ window, after, last: page.last });
      return page;
    };
    const result = await runSignJob({ repo, signer: new LocalSigner(keyPair().privatePem, "key-1"), now: () => T0, batchSize: 3 });
    expect(result.versionsSigned).toBe(7);
    // 3 + 3 + 1, then an empty page ends the run.
    expect(calls.map((c) => c.window)).toEqual([3, 3, 3, 3]);
    expect(calls[0]!.after).toBe(0);
    for (let i = 1; i < calls.length; i++) expect(calls[i]!.after).toBe(calls[i - 1]!.last);
    expect(calls.at(-1)!.last).toBeNull();
  });

  it("each page examines batchSize versions, however many were skipped before it", async () => {
    const repo = new MemoryIndexRepository();
    await many(repo, 6, "mystery", "bad");
    await many(repo, 2, "passed", "good");
    const limits: Array<number | undefined> = [];
    const real = repo.listUnsignedVersions.bind(repo);
    repo.listUnsignedVersions = async (keyId: string, after?: number, window?: number) => {
      limits.push(window);
      return real(keyId, after, window);
    };
    const result = await runSignJob({ repo, signer: new LocalSigner(keyPair().privatePem, "key-1"), now: () => T0, batchSize: 2 });
    expect(result).toMatchObject({ versionsFailed: 6, versionsSigned: 2 });
    expect(limits.every((l) => l === 2)).toBe(true);
    expect(limits.length).toBe(5);
  });

  it("failed versions stay unsigned and the next run tries them again; one delisted mid-run is not counted", async () => {
    const repo = new MemoryIndexRepository();
    await many(repo, 2, "mystery", "bad");
    await many(repo, 3, "passed", "good");
    // The item is delisted between listing and storing: putSignature stores nothing.
    const realPut = repo.putSignature.bind(repo);
    repo.putSignature = async (sig) => {
      if (sig.subject.startsWith("gh:acme/good1|")) await repo.upsertItem({ ...(await repo.getItem("gh:acme/good1"))!, status: "delisted" });
      return realPut(sig);
    };
    const signer = new LocalSigner(keyPair().privatePem, "key-1");
    const first = await runSignJob({ repo, signer, now: () => T0, batchSize: 2 });
    expect(first).toMatchObject({ versionsFailed: 2, versionsSigned: 2 });
    expect(await repo.getSignature("version", `gh:acme/good1|${createHash("sha256").update("gh:acme/good1").digest("hex")}`, "key-1")).toBeNull();
    expect((await repo.listUnsignedVersions("key-1")).versions.map((u) => u.item.id)).toEqual(["gh:acme/bad0", "gh:acme/bad1"]);

    repo.putSignature = realPut;
    const second = await runSignJob({ repo, signer, now: () => T0, batchSize: 2 });
    expect(second).toMatchObject({ versionsFailed: 2, versionsSigned: 0 });
  });

  it("signs versions added while the run is under way", async () => {
    const repo = new MemoryIndexRepository();
    await many(repo, 2, "passed", "early");
    const real = repo.listUnsignedVersions.bind(repo);
    let added = false;
    repo.listUnsignedVersions = async (keyId: string, after?: number, window?: number) => {
      const rows = await real(keyId, after, window);
      if (!added) {
        added = true;
        await many(repo, 2, "passed", "late");
      }
      return rows;
    };
    const result = await runSignJob({ repo, signer: new LocalSigner(keyPair().privatePem, "key-1"), now: () => T0, batchSize: 2 });
    expect(result.versionsSigned).toBe(4);
  });

  it("failing versions ahead of good ones neither loop forever nor starve the rest", async () => {
    const repo = new MemoryIndexRepository();
    await many(repo, 5, "mystery", "bad");
    await many(repo, 4, "passed", "good");
    const result = await runSignJob({ repo, signer: new LocalSigner(keyPair().privatePem, "key-1"), now: () => T0, batchSize: 2 });
    expect(result.versionsFailed).toBe(5);
    expect(result.versionsSigned).toBe(4);
  });

  it("signs the blocklist before versions, so a version listing failure cannot stop it", async () => {
    const repo = new MemoryIndexRepository();
    await repo.block({ itemId: "gh:bad/z", reason: "malware", at: "2026-12-07T01:00:00.000Z" });
    repo.listUnsignedVersions = async () => {
      throw new Error("canceling statement due to statement timeout");
    };
    await expect(runSignJob({ repo, signer: new LocalSigner(keyPair().privatePem, "key-1"), now: () => T0 })).rejects.toThrow(/statement timeout/);
    const sig = await repo.getSignature("blocklist", "blocklist", "key-1");
    expect((sig?.payload as BlocklistPayload).entries.map((e) => e.itemId)).toEqual(["gh:bad/z"]);
  });

  it("memory listUnsignedVersions examines at most the window past the cursor", async () => {
    const repo = new MemoryIndexRepository();
    await many(repo, 5);
    const first = await repo.listUnsignedVersions("key-1", 0, 2);
    expect(first.versions.length).toBe(2);
    expect((await repo.listUnsignedVersions("key-1", first.last!, 100)).versions.length).toBe(3);
    expect((await repo.listUnsignedVersions("key-1")).versions.length).toBe(5);
  });
});

describe("KmsSigner", () => {
  const keyName = "projects/p/locations/l/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1";
  const pemCrc = (pem: string) => ({ value: String(crc32c(new TextEncoder().encode(pem))) });

  function fake(overrides: { key?: Record<string, unknown>; sign?: Record<string, unknown> } = {}) {
    const { privatePem, publicPem } = keyPair();
    const client: KmsClientLike = {
      getPublicKey: async () => [
        { pem: publicPem, algorithm: "EC_SIGN_P256_SHA256", name: keyName, pemCrc32c: pemCrc(publicPem), ...overrides.key },
      ],
      asymmetricSign: async (req) => {
        // KMS signs the supplied digest; Node cannot sign a raw digest, so the fake signs the one
        // message the tests ask for and checks that the digest it was given matches it.
        const message = signedBytes("version", record);
        if (!overrides.sign) expect(Buffer.from(req.digest.sha256).equals(createHash("sha256").update(message).digest())).toBe(true);
        expect(req.digestCrc32c.value).toBe(crc32c(req.digest.sha256));
        const sig = createSign("SHA256").update(message).sign({ key: createPrivateKey(privatePem), dsaEncoding: "der" });
        return [
          { signature: sig, name: keyName, verifiedDigestCrc32c: true, signatureCrc32c: { value: String(crc32c(sig)) }, ...overrides.sign },
        ];
      },
    };
    return { client, publicPem };
  }

  it("crc32c matches the standard check value", () => {
    expect(crc32c(new TextEncoder().encode("123456789"))).toBe(0xe3069283);
  });

  it("a good response signs and verifies", async () => {
    const { client, publicPem } = fake();
    const signer = await KmsSigner.create(keyName, client);
    expect(signer.keyId).toBe(keyName);
    expect(signer.publicKeyPem).toBe(publicPem);
    const envelope = await signRecord("version", record, signer);
    expect(verifyRecord("version", envelope, publicPem, keyName)).toBe(true);
  });

  it("rejects a wrong-algorithm key and a bad public key response", async () => {
    await expect(KmsSigner.create(keyName, fake({ key: { algorithm: "EC_SIGN_P384_SHA384" } }).client)).rejects.toThrow(/EC_SIGN_P256_SHA256/);
    await expect(KmsSigner.create(keyName, fake({ key: { algorithm: "RSA_SIGN_PKCS1_2048_SHA256" } }).client)).rejects.toThrow();
    await expect(KmsSigner.create(keyName, fake({ key: { pemCrc32c: { value: "1" } } }).client)).rejects.toThrow(/checksum/);
    await expect(KmsSigner.create(keyName, fake({ key: { pemCrc32c: undefined } }).client)).rejects.toThrow(/checksum/);
    await expect(KmsSigner.create(keyName, fake({ key: { name: "other" } }).client)).rejects.toThrow(/different key/);
    await expect(KmsSigner.create(keyName, fake({ key: { pem: "garbage", pemCrc32c: pemCrc("garbage") } }).client)).rejects.toThrow();
  });

  it("rejects a corrupt signature response", async () => {
    for (const sign of [
      { signatureCrc32c: { value: "5" } },
      { signatureCrc32c: undefined },
      { verifiedDigestCrc32c: false },
      { name: "other" },
      { signature: new Uint8Array() },
      { signature: undefined },
    ]) {
      const signer = await KmsSigner.create(keyName, fake({ sign }).client);
      await expect(signer.sign(new Uint8Array([1]))).rejects.toThrow();
    }
  });

  it("garbage with a matching checksum is caught by the job's self-verification", async () => {
    const garbage = new Uint8Array([9, 9, 9, 9]);
    const { client } = fake({ sign: { signature: garbage, signatureCrc32c: { value: String(crc32c(garbage)) } } });
    const signer = await KmsSigner.create(keyName, client);
    const repo = new MemoryIndexRepository();
    await repo.upsertItem({ id: "gh:acme/pdf", repo: "acme/pdf", kind: "skill", name: "pdf", description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active" });
    await repo.addVersion({ itemId: "gh:acme/pdf", digest: DIGEST, installedDigest: DIGEST, files: 1, indexedAt: "2026-12-01T00:00:00.000Z" });
    await repo.putScan({ itemId: "gh:acme/pdf", digest: DIGEST, report: { scan_status: "passed", critical_count: 0, warning_count: 0, scanned_files: 1, total_files: 1 } as never, label: "Clean" });
    await expect(runSignJob({ repo, signer, now: () => 0 })).rejects.toThrow(/blocklist signature/);
    expect(await repo.getSignature("version", `gh:acme/pdf|${DIGEST}`, keyName)).toBeNull();
  });
});
