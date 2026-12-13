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
 *   - objects: keys must be ASCII (U+0000-U+007F), so UTF-16 code unit order, UTF-8 byte
 *     order and code point order all agree; keys sorted by that order, no whitespace,
 *     `{"k":v,...}`; plain objects only (prototype Object.prototype or null). String values
 *     may be any Unicode text.
 *   - arrays keep their order, `[v,...]`
 *   - strings: JSON.stringify escaping (`"` `\` and U+0000-U+001F escaped, the short forms
 *     \b \t \n \f \r where they exist, otherwise \u00xx lowercase hex; everything else,
 *     including U+007F, U+2028 and U+2029, is written as is, as UTF-8)
 *   - numbers: safe integers only, plain decimal, `-0` is written `0`
 *   - true, false, null as is
 *   - throws on non-ASCII keys, undefined, NaN, Infinity, fractions, bigint, symbols, functions, class
 *     instances (Date, Map, ...), sparse arrays, lone surrogates, a `__proto__` key,
 *     cycles and nesting deeper than 64
 *
 * A version record carries the item's kind ("plugin" | "skill" | "workflow" | "mcp-server")
 * and omits fields it does not have (repo, path, commit, license); it never carries null or
 * undefined for them. scanStatus is "no-findings" | "warnings" | "critical" |
 * "not-scanned" (from the scan report's passed | warnings | failed | not_scanned). A client
 * must treat "not-scanned" as unknown, not as clean: criticalCount is 0 for it.
 *
 * verifyRecord models the app: the caller looks the public key up by keyId in a pinned map,
 * rejects unknown ids, and passes both; an envelope whose keyId differs fails, and so does a
 * version record without a known kind.
 */
import { createHash, createPrivateKey, createPublicKey, createSign, createVerify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { itemId as ghItemId } from "./crawl/items.js";
import { isValidItemId } from "./ids.js";
import type { IndexRepository } from "./repository.js";
import { REPO_RE } from "./sources/common.js";
import type { BlockEntry, Item, ItemKind, SignatureKind, Version } from "./types.js";

export const SIGNING_PREFIX: Record<SignatureKind, string> = {
  version: "harness-kit-index/v1/version\n",
  blocklist: "harness-kit-index/v1/blocklist\n",
};

export const BLOCKLIST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** The signer job re-signs an unchanged blocklist once it is this old. */
export const BLOCKLIST_RESIGN_MS = 24 * 60 * 60 * 1000;

const MAX_DEPTH = 64;
const ASCII_KEY = /^[\u0000-\u007f]*$/;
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
    if (!ASCII_KEY.test(key)) throw new Error("canonicalJson: non-ASCII key");
    if (key === "__proto__") throw new Error("canonicalJson: __proto__ key");
    parts.push(`${write(key, depth + 1)}:${write((value as Record<string, unknown>)[key], depth + 1)}`);
  }
  return `{${parts.join(",")}}`;
}

export type ScanStatus = "no-findings" | "warnings" | "critical" | "not-scanned";

const SCAN_STATUS: Record<string, ScanStatus> = {
  passed: "no-findings",
  warnings: "warnings",
  failed: "critical",
  not_scanned: "not-scanned",
};

/** Maps a stored scan_status to the signed enum. Only own keys count: "__proto__" has no status. */
export function scanStatusOf(status: string): ScanStatus | undefined {
  return Object.hasOwn(SCAN_STATUS, status) ? SCAN_STATUS[status] : undefined;
}

const ITEM_KINDS: ReadonlySet<string> = new Set<ItemKind>(["plugin", "skill", "workflow", "mcp-server"]);

export interface SignedVersionRecord {
  itemId: string;
  kind: ItemKind;
  repo?: string;
  path?: string;
  commit?: string;
  digest: string;
  installedDigest: string;
  scanLabel: string;
  scanStatus: ScanStatus;
  criticalCount: number;
  warningCount: number;
  scannedFiles: number;
  totalFiles: number;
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
  /** SPKI PEM of the signing key; the job checks every signature against it before storing. */
  publicKeyPem: string;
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
 * Reference verifier. Returns false for any failure, including malformed input and a key that
 * is not ECDSA P-256. The envelope's keyId must equal `expectedKeyId`. Does not check blocklist
 * expiry.
 */
export function verifyRecord<T>(
  kind: SignatureKind,
  envelope: SignedEnvelope<T>,
  publicKeyPem: string,
  expectedKeyId: string,
): boolean {
  try {
    if (envelope.keyId !== expectedKeyId) return false;
    if (kind === "version") {
      const record = envelope.record as { kind?: unknown } | null;
      if (typeof record?.kind !== "string" || !ITEM_KINDS.has(record.kind)) return false;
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

/** Test signer. Production signing goes through KmsSigner. */
export class LocalSigner implements Signer {
  private readonly key: KeyObject;
  readonly publicKeyPem: string;

  constructor(
    privateKeyPem: string,
    readonly keyId: string = "local",
  ) {
    this.key = createPrivateKey(privateKeyPem);
    if (this.key.asymmetricKeyType !== "ec" || this.key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
      throw new Error("LocalSigner needs an ECDSA P-256 private key");
    }
    this.publicKeyPem = createPublicKey(this.key).export({ type: "spki", format: "pem" }).toString();
  }

  async sign(bytes: Uint8Array): Promise<Uint8Array> {
    return createSign("SHA256").update(bytes).sign({ key: this.key, dsaEncoding: "der" });
  }
}

/** CRC32C (Castagnoli), the checksum Cloud KMS uses on request and response fields. */
export function crc32c(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const CRC_TABLE = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    table.push(c >>> 0);
  }
  return table;
})();

type Int64Like = number | string | { value?: number | string | { toString(): string } | null } | null | undefined;

function int64(x: Int64Like): number | undefined {
  if (x === null || x === undefined) return undefined;
  const v = typeof x === "object" ? x.value : x;
  if (v === null || v === undefined) return undefined;
  const n = Number(String(v));
  return Number.isFinite(n) ? n : undefined;
}

/** The slice of the KMS client KmsSigner uses. */
export interface KmsClientLike {
  getPublicKey(request: { name: string }): Promise<
    [{ pem?: string | null; algorithm?: string | number | null; name?: string | null; pemCrc32c?: Int64Like }, ...unknown[]]
  >;
  asymmetricSign(request: {
    name: string;
    digest: { sha256: Uint8Array };
    digestCrc32c: { value: number };
  }): Promise<
    [
      {
        signature?: Uint8Array | string | null;
        name?: string | null;
        verifiedDigestCrc32c?: boolean | null;
        signatureCrc32c?: Int64Like;
      },
      ...unknown[],
    ]
  >;
}

const EC_SIGN_P256_SHA256 = 12;

/**
 * Signs with a Cloud KMS EC_SIGN_P256_SHA256 key version, e.g.
 * `projects/p/locations/l/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1`. Build it with
 * `KmsSigner.create`, which fetches the public key, rejects any other algorithm and checks the
 * response checksums. Every signature response is checked against its CRC32C fields too.
 */
export class KmsSigner implements Signer {
  private constructor(
    readonly keyId: string,
    readonly publicKeyPem: string,
    private readonly client: KmsClientLike,
  ) {}

  static async create(keyVersionName: string, client: KmsClientLike): Promise<KmsSigner> {
    const [key] = await client.getPublicKey({ name: keyVersionName });
    if (key.algorithm !== "EC_SIGN_P256_SHA256" && key.algorithm !== EC_SIGN_P256_SHA256) {
      throw new Error(`KMS key is not EC_SIGN_P256_SHA256: ${String(key.algorithm)}`);
    }
    if (key.name !== keyVersionName) throw new Error("KMS public key response is for a different key");
    if (!key.pem) throw new Error("KMS returned no public key");
    if (int64(key.pemCrc32c) !== crc32c(new TextEncoder().encode(key.pem))) {
      throw new Error("KMS public key checksum mismatch");
    }
    const parsed = createPublicKey(key.pem);
    if (parsed.asymmetricKeyType !== "ec" || parsed.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
      throw new Error("KMS public key is not ECDSA P-256");
    }
    return new KmsSigner(keyVersionName, key.pem, client);
  }

  async sign(bytes: Uint8Array): Promise<Uint8Array> {
    const digest = createHash("sha256").update(bytes).digest();
    const [response] = await this.client.asymmetricSign({
      name: this.keyId,
      digest: { sha256: digest },
      digestCrc32c: { value: crc32c(digest) },
    });
    if (response.name !== this.keyId) throw new Error("KMS signature response is for a different key");
    if (response.verifiedDigestCrc32c !== true) throw new Error("KMS did not confirm the digest checksum");
    const raw = response.signature;
    if (!raw || raw.length === 0) throw new Error("KMS returned no signature");
    const signature = typeof raw === "string" ? Buffer.from(raw, "base64") : raw;
    if (int64(response.signatureCrc32c) !== crc32c(signature)) throw new Error("KMS signature checksum mismatch");
    return signature;
  }
}

export interface SignJobDeps {
  repo: IndexRepository;
  signer: Signer;
  now?: () => number;
  /** Unsigned versions read per query. Default 200. */
  batchSize?: number;
}

const DEFAULT_BATCH_SIZE = 200;
const HEX_DIGEST = /^[0-9a-f]{64}$/;
const GIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Why a stored version must not be signed, or undefined when it may be. The crawler is not
 * trusted: the signed repo and path must be the ones the item id names, so a forged row
 * cannot attach a trusted item id to another repo's content.
 */
function recordProblem(item: Item, version: Version): string | undefined {
  if (!ITEM_KINDS.has(item.kind)) return "unknown item kind";
  if (version.itemId !== item.id) return "version belongs to another item";
  if (!isValidItemId(item.id)) return "invalid item id";
  if (item.id.startsWith("gh:")) {
    if (item.repo === undefined || !REPO_RE.test(item.repo)) return "repo is missing or not owner/name";
    if (item.path === "") return "path is empty";
    if (ghItemId(item.repo, item.path ?? "") !== item.id) return "item id does not match repo and path";
  } else {
    // mcp:<name> items come from the MCP Registry: an optional GitHub repo, never a path.
    if (item.path !== undefined) return "mcp item has a path";
    if (item.repo !== undefined && !REPO_RE.test(item.repo)) return "repo is not owner/name";
  }
  if (!HEX_DIGEST.test(version.digest)) return "digest is not 64 lowercase hex";
  if (!HEX_DIGEST.test(version.installedDigest)) return "installed digest is not 64 lowercase hex";
  if (version.commit !== undefined && !GIT_SHA.test(version.commit)) return "commit is not a git sha";
  return undefined;
}

/** A version the job refused to sign; its message is safe to log. */
class RecordRejected extends Error {}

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
 * Signs the blocklist first, when it changed, when none exists for this key, or when it is
 * older than a day (the app treats a blocklist past expiresAt as stale). A blocklist whose
 * signature fails self-verification throws, so the run fails and the scheduler alerts.
 * Then signs every scanned version of a listed item that has no signature for the signer's
 * key, or whose signature no longer states the stored scan's results (after a rescan), reading them `batchSize` at a time. A version whose record is inconsistent (id not
 * matching repo and path, malformed digest or commit, unknown kind) or cannot be signed is
 * skipped, logged and counted; one bad version never stops the rest. A failure reading or
 * storing versions throws after the blocklist is already stored.
 */
export async function runSignJob(deps: SignJobDeps): Promise<SignJobResult> {
  const { repo, signer } = deps;
  const now = deps.now ?? Date.now;
  const batchSize = deps.batchSize ?? DEFAULT_BATCH_SIZE;
  const result: SignJobResult = { versionsSigned: 0, versionsFailed: 0, blocklistSigned: false };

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
    if (!verifyRecord("blocklist", envelope, signer.publicKeyPem, signer.keyId)) {
      throw new Error("blocklist signature does not verify against the signer's public key");
    }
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

  // Every subject handled this run. Skipped ones stay unsigned and keep coming back at the
  // front of the listing, so each query asks for that many more rows; a row seen before
  // is never handled twice, and a batch with nothing new ends the run.
  const handled = new Set<string>();
  let skipped = 0;
  for (;;) {
    const batch = await repo.listUnsignedVersions(signer.keyId, batchSize + skipped);
    const fresh = batch.filter((u) => !handled.has(`${u.item.id}|${u.version.digest}`));
    if (fresh.length === 0) break;
    for (const unsigned of fresh) {
      const { item, version, scanLabel } = unsigned;
      const subject = `${item.id}|${version.digest}`;
      handled.add(subject);
      try {
        const problem = recordProblem(item, version);
        if (problem) throw new RecordRejected(problem);
        const scanStatus = scanStatusOf(unsigned.scanStatus);
        for (const n of [unsigned.criticalCount, unsigned.warningCount, unsigned.scannedFiles, unsigned.totalFiles]) {
          if (!Number.isSafeInteger(n) || n < 0) throw new RecordRejected("stored scan report is missing counts");
        }
        if (!scanStatus) throw new RecordRejected("stored scan report has no known status");
        const record: SignedVersionRecord = {
          itemId: item.id,
          kind: item.kind,
          ...(item.repo !== undefined ? { repo: item.repo } : {}),
          ...(item.path !== undefined ? { path: item.path } : {}),
          ...(version.commit !== undefined ? { commit: version.commit } : {}),
          digest: version.digest,
          installedDigest: version.installedDigest,
          scanLabel,
          scanStatus,
          criticalCount: unsigned.criticalCount,
          warningCount: unsigned.warningCount,
          scannedFiles: unsigned.scannedFiles,
          totalFiles: unsigned.totalFiles,
          ...(item.license !== undefined ? { license: item.license } : {}),
          signedAt: new Date(now()).toISOString(),
        };
        const envelope = await signRecord("version", record, signer);
        if (!verifyRecord("version", envelope, signer.publicKeyPem, signer.keyId)) {
          throw new RecordRejected("signature does not verify against the signer's public key");
        }
        const stored = await repo.putSignature({
          kind: "version",
          subject,
          keyId: envelope.keyId,
          payload: envelope.record,
          signature: envelope.signature,
          signedAt: record.signedAt,
        });
        // false: the item was delisted while the job ran, so nothing was stored.
        if (stored) result.versionsSigned++;
        else skipped++;
      } catch (error) {
        skipped++;
        result.versionsFailed++;
        // The id is JSON-quoted so a stored control character cannot forge a log line. Only
        // this job's own reasons are logged; other errors (KMS, database) log their name.
        const reason = error instanceof RecordRejected ? error.message : error instanceof Error ? error.name : "error";
        console.error(`version not signed: ${JSON.stringify(item.id)} ${String(version.digest).slice(0, 12)} ${reason}`);
      }
    }
  }
  return result;
}
