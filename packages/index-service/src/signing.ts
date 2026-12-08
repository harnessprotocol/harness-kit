/**
 * Signed index records.
 *
 * The desktop app verifies these signatures (Rust, compiled-in public key) and refuses to
 * install anything whose record does not verify, so the signed bytes must be reproducible
 * from the record alone. The format, which the Rust twin mirrors:
 *
 *   signed bytes = UTF-8( PREFIX[kind] + canonicalJson(record) )
 *   PREFIX.version   = "harness-kit-index/v1/version\n"
 *   PREFIX.blocklist = "harness-kit-index/v1/blocklist\n"
 *
 * The prefix separates the two kinds so a signature for one cannot be replayed as the other.
 * The signature is ECDSA P-256 over SHA-256 of those bytes, DER encoded, then base64
 * (standard alphabet, padded). The envelope is { record, signature, keyId }. keyId is not
 * signed; a verifier compares it with the key id it holds the public key for.
 *
 * canonicalJson(value):
 *   - objects: keys sorted by UTF-16 code unit order (plain `<` on strings), no whitespace,
 *     `{"k":v,...}`; plain objects only (prototype Object.prototype or null)
 *   - arrays keep their order, `[v,...]`
 *   - strings: JSON.stringify escaping (`"` `\` and U+0000-U+001F escaped, the short forms
 *     \b \t \n \f \r where they exist, otherwise \u00xx lowercase hex; everything else,
 *     including U+007F, U+2028 and U+2029, is written as is, as UTF-8)
 *   - numbers: safe integers only, plain decimal, `-0` is written `0`
 *   - true, false, null as is
 *   - throws on undefined, NaN, Infinity, fractions, bigint, symbols, functions, class
 *     instances (Date, Map, ...), sparse arrays, lone surrogates, a `__proto__` key,
 *     cycles and nesting deeper than 64
 *
 * A version record omits fields it does not have (repo, path, commit, license); it never
 * carries null or undefined for them.
 */
import { createHash, createPrivateKey, createPublicKey, createSign, createVerify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import type { IndexRepository } from "./repository.js";
import type { BlockEntry, SignatureKind } from "./types.js";

export const SIGNING_PREFIX: Record<SignatureKind, string> = {
  version: "harness-kit-index/v1/version\n",
  blocklist: "harness-kit-index/v1/blocklist\n",
};

export const BLOCKLIST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** The signer job re-signs an unchanged blocklist once it is this old. */
export const BLOCKLIST_RESIGN_MS = 24 * 60 * 60 * 1000;

const MAX_DEPTH = 64;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

export function canonicalJson(value: unknown): string {
  return write(value, 0);
}

function write(value: unknown, depth: number): string {
  if (depth > MAX_DEPTH) throw new Error("canonicalJson: nesting too deep or cyclic");
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "string":
      if (LONE_SURROGATE.test(value)) throw new Error("canonicalJson: string has a lone surrogate");
      return JSON.stringify(value);
    case "number":
      if (!Number.isSafeInteger(value)) throw new Error(`canonicalJson: number is not a safe integer: ${value}`);
      return String(value);
    case "object":
      break;
    default:
      throw new Error(`canonicalJson: unsupported ${typeof value}`);
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i++) {
      if (!(i in value)) throw new Error("canonicalJson: sparse array");
      parts.push(write(value[i], depth + 1));
    }
    return `[${parts.join(",")}]`;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new Error("canonicalJson: not a plain object");
  if (Object.getOwnPropertySymbols(value).length > 0) throw new Error("canonicalJson: symbol key");
  const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const parts: string[] = [];
  for (const key of keys) {
    if (key === "__proto__") throw new Error("canonicalJson: __proto__ key");
    parts.push(`${write(key, depth + 1)}:${write((value as Record<string, unknown>)[key], depth + 1)}`);
  }
  return `{${parts.join(",")}}`;
}

export interface SignedVersionRecord {
  itemId: string;
  repo?: string;
  path?: string;
  commit?: string;
  digest: string;
  installedDigest: string;
  scanLabel: string;
  criticalCount: number;
  license?: string;
  signedAt: string;
}

export interface BlocklistPayload {
  entries: BlockEntry[];
  signedAt: string;
  /** signedAt + 7 days. The app enforces it; verifyRecord does not. */
  expiresAt: string;
}

export interface SignedEnvelope<T> {
  record: T;
  /** Base64 DER ECDSA signature. */
  signature: string;
  keyId: string;
}

export interface Signer {
  keyId: string;
  /** Signs `bytes` with ECDSA P-256 / SHA-256 and returns the DER signature. */
  sign(bytes: Uint8Array): Promise<Uint8Array>;
}

export function signedBytes(kind: SignatureKind, record: unknown): Uint8Array {
  return new TextEncoder().encode(SIGNING_PREFIX[kind] + canonicalJson(record));
}

export async function signRecord<T>(kind: SignatureKind, record: T, signer: Signer): Promise<SignedEnvelope<T>> {
  const der = await signer.sign(signedBytes(kind, record));
  return { record, signature: Buffer.from(der).toString("base64"), keyId: signer.keyId };
}

/**
 * Reference verifier. Returns false for any failure, including malformed input. When
 * `expectedKeyId` is given the envelope's keyId must match it. Does not check blocklist expiry.
 */
export function verifyRecord<T>(
  kind: SignatureKind,
  envelope: SignedEnvelope<T>,
  publicKeyPem: string,
  expectedKeyId?: string,
): boolean {
  try {
    if (expectedKeyId !== undefined && envelope.keyId !== expectedKeyId) return false;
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

/** Test signer. Production signing goes through KmsSigner. */
export class LocalSigner implements Signer {
  private readonly key: KeyObject;

  constructor(
    privateKeyPem: string,
    readonly keyId: string = "local",
  ) {
    this.key = createPrivateKey(privateKeyPem);
    if (this.key.asymmetricKeyType !== "ec" || this.key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
      throw new Error("LocalSigner needs an ECDSA P-256 private key");
    }
  }

  async sign(bytes: Uint8Array): Promise<Uint8Array> {
    return createSign("SHA256").update(bytes).sign({ key: this.key, dsaEncoding: "der" });
  }
}

/** The slice of the KMS client KmsSigner uses. */
export interface KmsClientLike {
  asymmetricSign(request: {
    name: string;
    digest: { sha256: Uint8Array };
  }): Promise<[{ signature?: Uint8Array | string | null }, ...unknown[]]>;
}

/** Signs with a Cloud KMS EC_SIGN_P256_SHA256 key version, e.g. `projects/p/locations/l/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1`. */
export class KmsSigner implements Signer {
  readonly keyId: string;

  constructor(
    private readonly keyVersionName: string,
    private readonly client: KmsClientLike,
  ) {
    this.keyId = keyVersionName;
  }

  async sign(bytes: Uint8Array): Promise<Uint8Array> {
    const digest = createHash("sha256").update(bytes).digest();
    const [response] = await this.client.asymmetricSign({ name: this.keyVersionName, digest: { sha256: digest } });
    const signature = response.signature;
    if (!signature || signature.length === 0) throw new Error("KMS returned no signature");
    return typeof signature === "string" ? Buffer.from(signature, "base64") : signature;
  }
}

export interface SignJobDeps {
  repo: IndexRepository;
  signer: Signer;
  now?: () => number;
}

export interface SignJobResult {
  versionsSigned: number;
  /** Versions skipped because their record could not be built or signed. */
  versionsFailed: number;
  blocklistSigned: boolean;
}

function byEntry(a: BlockEntry, b: BlockEntry): number {
  const ka = `${a.itemId}\n${a.digest ?? ""}`;
  const kb = `${b.itemId}\n${b.digest ?? ""}`;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/**
 * Signs every scanned version of a listed item that has no signature for the signer's key,
 * then the blocklist when it changed, when none exists for this key, or when it is older than
 * a day (the app treats a blocklist past expiresAt as stale). Never throws for one bad record.
 */
export async function runSignJob(deps: SignJobDeps): Promise<SignJobResult> {
  const { repo, signer } = deps;
  const now = deps.now ?? Date.now;
  const result: SignJobResult = { versionsSigned: 0, versionsFailed: 0, blocklistSigned: false };

  for (const { item, version, scanLabel, criticalCount } of await repo.listUnsignedVersions(signer.keyId)) {
    try {
      const record: SignedVersionRecord = {
        itemId: item.id,
        ...(item.repo !== undefined ? { repo: item.repo } : {}),
        ...(item.path !== undefined ? { path: item.path } : {}),
        ...(version.commit !== undefined ? { commit: version.commit } : {}),
        digest: version.digest,
        installedDigest: version.installedDigest,
        scanLabel,
        criticalCount,
        ...(item.license !== undefined ? { license: item.license } : {}),
        signedAt: new Date(now()).toISOString(),
      };
      const envelope = await signRecord("version", record, signer);
      await repo.putSignature({
        kind: "version",
        subject: `${item.id}|${version.digest}`,
        keyId: envelope.keyId,
        payload: envelope.record,
        signature: envelope.signature,
        signedAt: record.signedAt,
      });
      result.versionsSigned++;
    } catch {
      result.versionsFailed++;
    }
  }

  const entries = (await repo.blocklist()).sort(byEntry);
  const existing = await repo.getSignature("blocklist", "blocklist", signer.keyId);
  const old = existing?.payload as BlocklistPayload | undefined;
  const t = now();
  const stale =
    !old ||
    canonicalJson(old.entries) !== canonicalJson(entries) ||
    t - Date.parse(old.signedAt) >= BLOCKLIST_RESIGN_MS ||
    t < Date.parse(old.signedAt);
  if (stale) {
    const payload: BlocklistPayload = {
      entries,
      signedAt: new Date(t).toISOString(),
      expiresAt: new Date(t + BLOCKLIST_TTL_MS).toISOString(),
    };
    const envelope = await signRecord("blocklist", payload, signer);
    await repo.putSignature({
      kind: "blocklist",
      subject: "blocklist",
      keyId: envelope.keyId,
      payload,
      signature: envelope.signature,
      signedAt: payload.signedAt,
    });
    result.blocklistSigned = true;
  }
  return result;
}
