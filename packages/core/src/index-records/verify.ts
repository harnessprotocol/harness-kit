// Trust checks for what the marketplace index says (specs/marketplace-kit/design.md, "Trust").
// Node only: exported from "@harness-kit/core/node".
import { createPublicKey, createVerify } from "node:crypto";
import { signedBytes } from "./records.js";
import { INDEX_PUBLIC_KEYS, judgeIndexedVersion, SIGNED_ITEM_KINDS } from "./trust.js";
import type { TrustRequest, TrustResult } from "./trust.js";
import type { BlocklistPayload, SignedEnvelope, SignedKind, SignedVersionRecord } from "./records.js";
export { INDEX_PUBLIC_KEYS } from "./trust.js";
export type { TrustFailure, TrustRequest, TrustResult } from "./trust.js";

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
      if (typeof record?.kind !== "string" || !SIGNED_ITEM_KINDS.has(record.kind)) return false;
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
  const keys = request.keys ?? INDEX_PUBLIC_KEYS;
  return judgeIndexedVersion(
    request,
    verified<SignedVersionRecord>("version", request.version, keys),
    verified<BlocklistPayload>("blocklist", request.blocklist, keys),
  );
}
