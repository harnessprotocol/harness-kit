import { generateKeyPairSync, createSign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signedBytes } from "../../src/index-records/records.js";
import type { BlocklistPayload, SignedKind, SignedVersionRecord } from "../../src/index-records/records.js";
import { checkIndexedVersion } from "../../src/index-records/verify.js";
import { checkIndexedVersionWeb } from "../../src/index-records/verify-web.js";
import live from "./live-records.json";

const ITEM = "gh:acme/skills/pdf";
const DIGEST = "ab".repeat(32);
const NOW = Date.parse("2026-12-14T00:00:00.000Z");

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const keys = { test: publicKey.export({ type: "spki", format: "pem" }).toString() };

function sign<T>(kind: SignedKind, record: T) {
  const signature = createSign("SHA256").update(signedBytes(kind, record)).sign({ key: privateKey, dsaEncoding: "der" });
  return { record, signature: signature.toString("base64"), keyId: "test" };
}

const record = (over: Partial<SignedVersionRecord> = {}): SignedVersionRecord => ({
  itemId: ITEM, kind: "skill", digest: DIGEST, installedDigest: DIGEST, scanLabel: "No findings", scanStatus: "no-findings",
  criticalCount: 0, warningCount: 0, scannedFiles: 1, totalFiles: 1, signedAt: "2026-12-01T00:00:00.000Z", ...over,
});

const list = (over: Partial<BlocklistPayload> = {}): BlocklistPayload => ({
  entries: [], signedAt: "2026-12-13T00:00:00.000Z", expiresAt: "2026-12-20T00:00:00.000Z", ...over,
});

const check = (over: Partial<Parameters<typeof checkIndexedVersion>[0]> = {}) =>
  checkIndexedVersion({ itemId: ITEM, digest: DIGEST.slice(0, 12), version: sign("version", record()), blocklist: sign("blocklist", list()), now: NOW, keys, ...over });

const reason = (over: Parameters<typeof check>[0]) => {
  const result = check(over);
  return result.ok ? "ok" : result.reason;
};

describe("checkIndexedVersion (K-10)", () => {
  it("accepts a signed version by a digest prefix or the whole digest", () => {
    expect(reason({})).toBe("ok");
    expect(reason({ digest: DIGEST })).toBe("ok");
  });

  it("refuses a short or malformed version", () => {
    expect(reason({ digest: DIGEST.slice(0, 11) })).toBe("bad-request");
    expect(reason({ digest: "../etc/passwd" })).toBe("bad-request");
  });

  it("refuses a record that is altered, unsigned, or signed by a key we do not ship", () => {
    const signed = sign("version", record());
    expect(reason({ version: { ...signed, record: record({ repo: "evil/repo" }) } })).toBe("version-unverified");
    expect(reason({ version: null })).toBe("version-unverified");
    expect(reason({ version: { ...signed, keyId: "other" } })).toBe("version-unverified");
    expect(reason({ version: { ...signed, keyId: "__proto__" } })).toBe("version-unverified");
    expect(reason({ keys: {} })).toBe("version-unverified");
  });

  it("refuses a blocklist signature replayed as a version, and the reverse", () => {
    expect(reason({ version: sign("blocklist", record()) })).toBe("version-unverified");
    expect(reason({ blocklist: sign("version", { ...list(), kind: "skill" }) })).toBe("blocklist-unverified");
  });

  it("refuses a record for another item or version", () => {
    expect(reason({ version: sign("version", record({ itemId: "gh:other/item" })) })).toBe("wrong-item");
    expect(reason({ digest: "cd".repeat(6) })).toBe("wrong-version");
  });

  it("refuses without a current blocklist", () => {
    expect(reason({ blocklist: null })).toBe("blocklist-unverified");
    expect(reason({ now: Date.parse("2026-12-20T00:00:00.000Z") })).toBe("blocklist-expired");
    expect(reason({ blocklist: sign("blocklist", list({ expiresAt: "soon" })) })).toBe("blocklist-expired");
  });

  it("refuses a blocked item, by version or entirely", () => {
    const blocked = (digest?: string) =>
      sign("blocklist", list({ entries: [{ itemId: ITEM, ...(digest ? { digest } : {}), reason: "malware", at: "2026-12-10T00:00:00.000Z" }] }));
    expect(check({ blocklist: blocked() })).toEqual({ ok: false, reason: "blocked", detail: "malware" });
    expect(reason({ blocklist: blocked(DIGEST) })).toBe("blocked");
    expect(reason({ blocklist: blocked("cd".repeat(32)) })).toBe("ok");
  });

  it("verifies records the production index signed, with the shipped key", () => {
    const { version, blocklist } = live;
    const result = checkIndexedVersion({
      itemId: version.record.itemId,
      digest: version.record.digest,
      version,
      blocklist,
      now: Date.parse(blocklist.record.signedAt),
    });
    expect(result).toEqual({ ok: true, record: version.record });
  });
});

describe("checkIndexedVersionWeb", () => {
  it("gives node's verdict on every case, with WebCrypto", async () => {
    const signed = sign("version", record());
    const cases: Array<Parameters<typeof check>[0]> = [
      {},
      { digest: "x" },
      { version: null },
      { version: { ...signed, record: record({ repo: "evil/repo" }) } },
      { version: { ...signed, keyId: "__proto__" } },
      { version: { ...signed, signature: "AAAA" } },
      { version: { ...signed, signature: "not base64!" } },
      { version: sign("blocklist", record()) },
      { version: sign("version", record({ itemId: "gh:other/x" })) },
      { version: sign("version", record({ digest: "cd".repeat(32) })) },
      { blocklist: sign("version", { ...list(), kind: "skill" }) },
      { blocklist: sign("blocklist", list({ expiresAt: "2026-12-01T00:00:00.000Z" })) },
      { blocklist: sign("blocklist", list({ entries: [{ itemId: ITEM, reason: "bad", at: "2026-12-01T00:00:00.000Z" }] })) },
    ];
    for (const over of cases) {
      const request = { itemId: ITEM, digest: DIGEST.slice(0, 12), version: signed, blocklist: sign("blocklist", list()), now: NOW, keys, ...over };
      expect(await checkIndexedVersionWeb(request), JSON.stringify(over)).toEqual(checkIndexedVersion(request));
    }
  });

  it("reads signatures whose numbers are short or start with a zero byte", async () => {
    const blocklist = sign("blocklist", list());
    for (let n = 0; n < 300; n += 1) {
      const version = sign("version", record({ scannedFiles: n }));
      expect((await checkIndexedVersionWeb({ itemId: ITEM, digest: DIGEST, version, blocklist, now: NOW, keys })).ok).toBe(true);
    }
  });
});
