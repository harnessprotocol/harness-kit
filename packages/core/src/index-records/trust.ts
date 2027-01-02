// What makes one marketplace version installable, apart from the signature check itself, which
// node (verify.ts) and the browser (verify-web.ts) do with their own crypto. Pure.
import type { BlocklistPayload, SignedVersionRecord } from "./records.js";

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

export const DEFAULT_INDEX_URL = "https://index-api-4w223y4jzq-uc.a.run.app";

export const SIGNED_ITEM_KINDS: ReadonlySet<string> = new Set(["plugin", "skill", "workflow", "mcp-server"]);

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

/** The verdict, given each record only if its signature held (null otherwise). */
export function judgeIndexedVersion(
  request: Pick<TrustRequest, "itemId" | "digest" | "now">,
  record: SignedVersionRecord | null,
  blocklist: BlocklistPayload | null,
): TrustResult {
  const { itemId, digest } = request;
  const now = request.now ?? Date.now();
  if (!itemId || !DIGEST_PREFIX.test(digest)) return { ok: false, reason: "bad-request" };
  if (!record || !DIGEST.test(record.digest)) return { ok: false, reason: "version-unverified" };
  if (record.itemId !== itemId) return { ok: false, reason: "wrong-item" };
  if (!record.digest.startsWith(digest)) return { ok: false, reason: "wrong-version" };

  if (!blocklist || !Array.isArray(blocklist.entries)) return { ok: false, reason: "blocklist-unverified" };
  const expires = Date.parse(blocklist.expiresAt);
  // An old list may be missing a takedown, so it counts as no list.
  if (Number.isNaN(expires) || now >= expires) return { ok: false, reason: "blocklist-expired" };
  const entry = blocklist.entries.find((b) => b.itemId === itemId && (b.digest === undefined || b.digest === record.digest));
  if (entry) return { ok: false, reason: "blocked", detail: String(entry.reason) };

  return { ok: true, record };
}
