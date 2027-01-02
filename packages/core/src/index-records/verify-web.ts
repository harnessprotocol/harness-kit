// The signature check of verify.ts for the desktop app's webview, on WebCrypto.
import { signedBytes } from "./records.js";
import type { BlocklistPayload, SignedEnvelope, SignedKind, SignedVersionRecord } from "./records.js";
import { INDEX_PUBLIC_KEYS, judgeIndexedVersion, SIGNED_ITEM_KINDS } from "./trust.js";
import type { TrustRequest, TrustResult } from "./trust.js";

const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** DER `SEQUENCE { INTEGER r, INTEGER s }` as the 64 bytes WebCrypto takes, or null when it is not exactly that. */
function rawSignature(der: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (der[0] !== 0x30 || der[1] !== der.length - 2) return null;
  const raw = new Uint8Array(64);
  let at = 2;
  for (const end of [32, 64]) {
    const length = der[at + 1] ?? 0;
    let value = der.subarray(at + 2, at + 2 + length);
    if (der[at] !== 0x02 || length === 0 || value.length !== length || value[0]! & 0x80) return null;
    if (value[0] === 0) value = value.subarray(1);
    if (value.length > 32) return null;
    raw.set(value, end - value.length);
    at += 2 + length;
  }
  return at === der.length ? raw : null;
}

async function verified<T>(kind: SignedKind, value: unknown, keys: Readonly<Record<string, string>>): Promise<T | null> {
  try {
    const envelope = value as SignedEnvelope<T>;
    if (typeof envelope.keyId !== "string" || !Object.hasOwn(keys, envelope.keyId)) return null;
    if (kind === "version" && !SIGNED_ITEM_KINDS.has((envelope.record as { kind: string }).kind)) return null;
    const signature = rawSignature(fromBase64(envelope.signature));
    if (!signature) return null;
    const pem = keys[envelope.keyId]!.replace(/-----[A-Z ]+-----|\s/g, "");
    const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
    const key = await crypto.subtle.importKey("spki", fromBase64(pem), algorithm, false, ["verify"]);
    const signed = Uint8Array.from(signedBytes(kind, envelope.record));
    return (await crypto.subtle.verify(algorithm, key, signature, signed)) ? envelope.record : null;
  } catch {
    return null;
  }
}

/** `checkIndexedVersion` without node. */
export async function checkIndexedVersionWeb(request: TrustRequest): Promise<TrustResult> {
  const keys = request.keys ?? INDEX_PUBLIC_KEYS;
  const [record, blocklist] = await Promise.all([
    verified<SignedVersionRecord>("version", request.version, keys),
    verified<BlocklistPayload>("blocklist", request.blocklist, keys),
  ]);
  return judgeIndexedVersion(request, record, blocklist);
}
