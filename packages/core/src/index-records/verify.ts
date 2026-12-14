// Trust checks for what the marketplace index says (specs/marketplace-kit/design.md, "Trust").
// Node only: exported from "@harness-kit/core/node".
import { createPublicKey, createVerify } from "node:crypto";
import { signedBytes } from "./records.js";
import type { BlocklistPayload, SignedEnvelope, SignedKind, SignedVersionRecord } from "./records.js";

/**
 * The index's signing keys, by key id. The public half of a Cloud KMS key: anyone may read it.
 * A rotated key is added here and ships in a release before the index signs with it.
 */
export const INDEX_PUBLIC_KEYS: Readonly<Record<string, string>> = {
  "projects/augustino-platform/locations/us-central1/keyRings/index/cryptoKeys/signing/cryptoKeyVersions/1": [
    "-----BEGIN PUBLIC KEY-----",
    "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEesUbOz0I/u2z4oWZrxNb/LEZHyPz",
    "38J7QL7YAqn8NzyujKTGlTR0CsOx/P6vlsVXGcfF5AD61TaN68V47vCQnA==",
    "-----END PUBLIC KEY-----",
    "",
  ].join("\n"),
};

const KINDS: ReadonlySet<string> = new Set(["plugin", "skill", "workflow", "mcp-server"]);

/**
 * Reference verifier. Returns false for any failure, including malformed input and a key that
 * is not ECDSA P-256. The envelope's keyId must equal `expectedKeyId`. Does not check blocklist
 * expiry.
 */
export function verifyRecord<T>(kind: SignedKind, envelope: SignedEnvelope<T>, publicKeyPem: string, expectedKeyId: string): boolean {
  try {
    if (envelope.keyId !== expectedKeyId) return false;
    if (kind === "version") {
      const record = envelope.record as { kind?: unknown } | null;
      if (typeof record?.kind !== "string" || !KINDS.has(record.kind)) return false;
    }
    const der = Buffer.from(envelope.signature, "base64");
    if (der.length === 0 || der.toString("base64") !== envelope.signature) return false;
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return false;
    return createVerify("SHA256")
      .update(signedBytes(kind, envelope.record))
      .verify({ key, dsaEncoding: "der" }, der);
  } catch {
    return false;
  }
}

export type TrustFailure =
  | "bad-request"
  | "version-unverified"
  | "wrong-item"
  | "wrong-version"
  | "blocklist-unverified"
  | "blocklist-expired"
  | "blocked";

export type TrustResult =
  | { ok: true; record: SignedVersionRecord }
  | { ok: false; reason: TrustFailure; detail?: string };

export interface TrustRequest {
  itemId: string;
  /** The version asked for: a folder digest, or its first 12 characters or more. */
  digest: string;
  /** As received from the index. Untrusted until this function says otherwise. */
  version: unknown;
  blocklist: unknown;
  now?: number;
  keys?: Readonly<Record<string, string>>;
}

const DIGEST = /^[0-9a-f]{64}$/;
const DIGEST_PREFIX = /^[0-9a-f]{12,64}$/;

function verified<T>(kind: SignedKind, value: unknown, keys: Readonly<Record<string, string>>): T | null {
  const envelope = value as SignedEnvelope<T> | null | undefined;
  const keyId = envelope?.keyId;
  if (!envelope || typeof keyId !== "string" || !Object.hasOwn(keys, keyId)) return null;
  return verifyRecord(kind, envelope, keys[keyId]!, keyId) ? envelope.record : null;
}

/**
 * Whether one version of an item may be installed: its record is signed by a key we ship, it
 * names the item and version asked for, and a current, signed blocklist does not list it. Any
 * doubt is a refusal. The downloaded bytes still have to match `record.digest`.
 */
export function checkIndexedVersion(request: TrustRequest): TrustResult {
  const { itemId, digest } = request;
  const keys = request.keys ?? INDEX_PUBLIC_KEYS;
  const now = request.now ?? Date.now();
  if (!itemId || !DIGEST_PREFIX.test(digest)) return { ok: false, reason: "bad-request" };

  const record = verified<SignedVersionRecord>("version", request.version, keys);
  if (!record || !DIGEST.test(record.digest)) return { ok: false, reason: "version-unverified" };
  if (record.itemId !== itemId) return { ok: false, reason: "wrong-item" };
  if (!record.digest.startsWith(digest)) return { ok: false, reason: "wrong-version" };

  const blocklist = verified<BlocklistPayload>("blocklist", request.blocklist, keys);
  if (!blocklist || !Array.isArray(blocklist.entries)) return { ok: false, reason: "blocklist-unverified" };
  const expires = Date.parse(blocklist.expiresAt);
  // An old list may be missing a takedown, so it counts as no list.
  if (Number.isNaN(expires) || now >= expires) return { ok: false, reason: "blocklist-expired" };
  const entry = blocklist.entries.find((b) => b.itemId === itemId && (b.digest === undefined || b.digest === record.digest));
  if (entry) return { ok: false, reason: "blocked", detail: String(entry.reason) };

  return { ok: true, record };
}
