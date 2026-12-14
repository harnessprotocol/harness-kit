/**
 * Signed marketplace index records: the shapes and the exact bytes that are signed. Pure, so
 * the browser-safe entry can export it; signature checks live in verify.ts (node:crypto).
 *
 * The desktop app verifies the same signatures (Rust, compiled-in public key), so the signed
 * bytes must be reproducible from the record alone:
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
 */

export type SignedKind = "version" | "blocklist";

export type IndexItemKind = "plugin" | "skill" | "workflow" | "mcp-server";

export type ScanStatus = "no-findings" | "warnings" | "critical" | "not-scanned";

export const SIGNING_PREFIX: Record<SignedKind, string> = {
  version: "harness-kit-index/v1/version\n",
  blocklist: "harness-kit-index/v1/blocklist\n",
};

export interface SignedVersionRecord {
  itemId: string;
  kind: IndexItemKind;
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

export interface BlocklistEntry {
  itemId: string;
  /** Absent: every version of the item is blocked. */
  digest?: string;
  reason: string;
  at: string;
}

export interface BlocklistPayload {
  entries: BlocklistEntry[];
  signedAt: string;
  /** signedAt + 7 days. The client enforces it; verifyRecord does not. */
  expiresAt: string;
}

export interface SignedEnvelope<T> {
  record: T;
  /** Base64 DER ECDSA signature. */
  signature: string;
  keyId: string;
}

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
  const keys = Object.keys(value as object).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const parts: string[] = [];
  for (const key of keys) {
    if (!ASCII_KEY.test(key)) throw new Error("canonicalJson: non-ASCII key");
    if (key === "__proto__") throw new Error("canonicalJson: __proto__ key");
    parts.push(`${write(key, depth + 1)}:${write((value as Record<string, unknown>)[key], depth + 1)}`);
  }
  return `{${parts.join(",")}}`;
}

export function signedBytes(kind: SignedKind, record: unknown): Uint8Array {
  return new TextEncoder().encode(SIGNING_PREFIX[kind] + canonicalJson(record));
}
