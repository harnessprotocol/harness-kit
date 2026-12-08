import { parse as parseJsonc, printParseErrorCode } from "jsonc-parser";
import type { ParseError } from "jsonc-parser";
import type { McpServer } from "../types.js";
import { isRecord } from "../utils/is-record.js";
import {
  OPENCODE_V1_DIALECT,
  OPENCODE_V2_DIALECT,
  fromDialect,
  isEntryDisabled,
} from "../surfaces/mcp-dialects.js";
import type { McpDialect } from "../surfaces/mcp-dialects.js";

/**
 * Codec for OpenCode's merged `opencode.json` / `opencode.jsonc` `mcp` key
 * (design.md §3, D2 and C5 — `json-opencode` is an irregular format handled by
 * code). OpenCode 2 nests servers under `mcp.servers`; 1.x put the names
 * directly under `mcp`. Which one a FILE uses is decided from the file itself
 * (`detectOpencodeShape`), which static dialect data cannot express, so this
 * format stays code while the entry shapes are `OPENCODE_V1_DIALECT` /
 * `OPENCODE_V2_DIALECT`. Pure string → data: file IO and provenance stamping
 * live in observe/read-store.ts and write/write-store.ts. Files are read as
 * JSONC (comments and trailing commas), which OpenCode accepts in both names.
 */

/** `empty`: no server entries yet, so a write picks V2. */
export type OpencodeShape = "v1" | "v2" | "empty";

function isOpencodeEntry(value: unknown): boolean {
  return isRecord(value) && (value.type === "local" || value.type === "remote");
}

/**
 * Which `mcp` shape a parsed document holds. `v2` when `mcp.servers` is an
 * object of servers; `v1` when `mcp` itself holds an entry with `type`
 * local/remote (a V1 server may be named "servers", so an object whose own
 * `type` is local/remote is a V1 entry, not the V2 map); otherwise `empty`.
 */
export function detectOpencodeShape(doc: unknown): OpencodeShape {
  const mcp = isRecord(doc) ? doc.mcp : undefined;
  if (!isRecord(mcp)) return "empty";
  const servers = mcp.servers;
  if (isRecord(servers) && !isOpencodeEntry(servers)) return "v2";
  if (Object.values(mcp).some(isOpencodeEntry)) return "v1";
  return "empty";
}

/** The dialect a write targets for a detected shape: V1 stays V1, everything else is V2. */
export function opencodeDialectFor(shape: OpencodeShape): McpDialect {
  return shape === "v1" ? OPENCODE_V1_DIALECT : OPENCODE_V2_DIALECT;
}

/** Parse JSONC text; the error text, or the document. */
export function parseOpencodeDocument(text: string): { doc: unknown; error?: string } {
  if (text.trim() === "") return { doc: {} };
  const errors: ParseError[] = [];
  const doc = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    const first = errors[0]!;
    return { doc: undefined, error: `${printParseErrorCode(first.error)} at offset ${first.offset}` };
  }
  return { doc };
}

/**
 * MCP value read from an opencode.json entry. Pinned behavior: a server with
 * `enabled: false` IS included — observation reports what exists on disk —
 * with the flag carried on the value; the flag is absent for active servers.
 */
export type OpenCodeMcpValue = McpServer & { enabled?: false };

export interface OpenCodeMcpReadResult {
  entries: Array<{ name: string; value: OpenCodeMcpValue }>;
  skipped: Array<{ reason: string }>;
}

/**
 * Parse the `mcp` key of an opencode.json document. Degraded, never thrown:
 * a whole-file parse failure becomes a single skipped with the parse error,
 * and untranslatable entries become skipped-with-reason.
 */
export function readOpenCodeMcpConfig(content: string): OpenCodeMcpReadResult {
  const parsed = parseOpencodeDocument(content);
  if (parsed.error !== undefined) {
    return { entries: [], skipped: [{ reason: `invalid JSON: ${parsed.error}` }] };
  }
  const doc = parsed.doc;

  const entries: OpenCodeMcpReadResult["entries"] = [];
  const skipped: OpenCodeMcpReadResult["skipped"] = [];

  if (!isRecord(doc)) {
    skipped.push({ reason: "expected a JSON object at the top level — skipped." });
    return { entries, skipped };
  }

  const mcp = doc.mcp;
  if (mcp === undefined) {
    // No mcp key at all — not configured, not an error.
    return { entries, skipped };
  }
  if (!isRecord(mcp)) {
    skipped.push({ reason: "'mcp' is not an object — skipped." });
    return { entries, skipped };
  }

  const dialect = detectOpencodeShape(doc) === "v2" ? OPENCODE_V2_DIALECT : OPENCODE_V1_DIALECT;
  const map = dialect === OPENCODE_V2_DIALECT ? (mcp.servers as Record<string, unknown>) : mcp;

  for (const [name, raw] of Object.entries(map)) {
    if (!isRecord(raw)) {
      skipped.push({ reason: `mcp server '${name}' is not an object — skipped, not observed.` });
      continue;
    }
    const reversed = fromDialect(raw, dialect);
    if (!reversed) {
      skipped.push({
        reason: `mcp server '${name}' has an unrecognized or incomplete shape (type: ${String(raw.type)}) — skipped, not observed.`,
      });
      continue;
    }
    entries.push({
      name,
      value: { ...reversed, ...(isEntryDisabled(raw, dialect) ? { enabled: false as const } : {}) },
    });
  }

  return { entries, skipped };
}
