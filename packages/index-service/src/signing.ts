/**
 * Signing for the index: the Cloud KMS and local signers and the sign job. The record shapes,
 * the signed bytes and the verifier live in core (packages/core/src/index-records), shared with
 * the clients that check these signatures.
 */
import { createHash, createPrivateKey, createPublicKey, createSign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { canonicalJson, signedBytes } from "@harness-kit/core";
import type { BlocklistPayload, ScanStatus, SignedEnvelope, SignedVersionRecord } from "@harness-kit/core";
import { verifyRecord } from "@harness-kit/core/node";
import { itemId as ghItemId } from "./crawl/items.js";
import { isValidItemId } from "./ids.js";
import type { IndexRepository } from "./repository.js";
import { REPO_RE } from "./sources/common.js";
import type { BlockEntry, Item, ItemKind, SignatureKind, Version } from "./types.js";

export { SIGNING_PREFIX, canonicalJson, signedBytes } from "@harness-kit/core";
export type { BlocklistPayload, ScanStatus, SignedEnvelope, SignedVersionRecord } from "@harness-kit/core";
export { verifyRecord };

export const BLOCKLIST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** The signer job re-signs an unchanged blocklist once it is this old. */
export const BLOCKLIST_RESIGN_MS = 24 * 60 * 60 * 1000;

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

export interface Signer {
  keyId: string;
  /** SPKI PEM of the signing key; the job checks every signature against it before storing. */
  publicKeyPem: string;
  /** Signs `bytes` with ECDSA P-256 / SHA-256 and returns the DER signature. */
  sign(bytes: Uint8Array): Promise<Uint8Array>;
}

export async function signRecord<T>(kind: SignatureKind, record: T, signer: Signer): Promise<SignedEnvelope<T>> {
  const der = await signer.sign(signedBytes(kind, record));
  return { record, signature: Buffer.from(der).toString("base64"), keyId: signer.keyId };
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
