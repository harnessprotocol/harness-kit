import { parseErrorMessage } from "../portability/redact.js";
import { parse as parseToml } from "smol-toml";
import type { McpServer } from "../types.js";
import { isRecord } from "../utils/is-record.js";
import type { MarketplaceValue, PluginStoreValue } from "./plugin-shapes.js";

/**
 * READ-ONLY codec for Codex's `~/.codex/config.toml` MCP tables
 * (design.md §3, D2 — `toml-codex` is an irregular format handled by code,
 * not the generic JSON executors). Pure string → data: file IO and
 * provenance stamping live in observe/read-store.ts.
 *
 * The write side (M2, AC-14) edits a *managed region* rather than
 * re-serializing the document: HarnessKit owns only the `[mcp_servers.*]`
 * tables it manages, so user comments, formatting, and unrelated tables
 * survive byte-for-byte (design open question 2).
 */

/**
 * MCP value of a `[mcp_servers.NAME]` table.
 *
 * Codex expands no `${NAME}` in any field (checked against codex-cli 0.180: the
 * server gets the literal text). It takes variable NAMES in fields of their
 * own instead, which the codec maps to and from the portable spelling:
 *
 * | portable                               | Codex                             |
 * |----------------------------------------|-----------------------------------|
 * | env `NAME: "${NAME}"`                  | `env_vars = ["NAME"]`             |
 * | header `Authorization: "Bearer ${NAME}"` | `bearer_token_env_var = "NAME"` |
 * | header `X: "${NAME}"`                  | `env_http_headers = { X = "NAME" }` |
 * | header `X: "text"`                     | `http_headers = { X = "text" }`   |
 *
 * `bearerTokenEnvVar` is still written when a caller passes it; reads use the
 * Authorization header, so the server works when copied to another tool.
 */
export type CodexMcpValue = McpServer & {
  bearerTokenEnvVar?: string;
  /**
   * Fields that hold a `${NAME}` Codex passes on as text. Read only. Harness
   * Kit 0.21 and earlier wrote these, so without it a server that cannot sign
   * in looks the same as the working copy it came from.
   */
  unexpandedReferences?: string[];
};

export interface CodexMcpReadResult {
  entries: Array<{ name: string; value: CodexMcpValue }>;
  skipped: Array<{ reason: string }>;
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return `a ${typeof value}`;
}

/**
 * Coercion policy (pinned): TOML authors write `PORT = 8080` meaning the
 * string "8080" — primitive values (string/number/boolean) are coerced to
 * their string representation, losslessly preserving intent. Structural
 * junk (tables, arrays, dates in a string position) is NOT guessed at —
 * it skips the whole entry with a reason naming the field. Fields are
 * never silently dropped.
 */
function coercePrimitive(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return null;
}

/**
 * `env_vars` names as portable `${NAME}` references: a string, or a table with
 * a `name`. Null when an entry has neither.
 */
function readEnvVars(list: unknown[]): Record<string, string> | null {
  const env: Record<string, string> = {};
  for (const item of list) {
    const name = isRecord(item) ? item.name : item;
    if (typeof name !== "string") return null;
    env[name] = `\${${name}}`;
  }
  return env;
}

/** The three header fields as one portable map, or the name of the field that is not a string map. */
function readHttpHeaders(raw: Record<string, unknown>): Record<string, string> | string {
  const headers: Record<string, string> = {};
  for (const field of ["http_headers", "env_http_headers"] as const) {
    const table = raw[field];
    if (table === undefined) continue;
    if (!isRecord(table)) return field;
    for (const [key, item] of Object.entries(table)) {
      const text = coercePrimitive(item);
      if (text === null) return field;
      headers[key] = field === "http_headers" ? text : `\${${text}}`;
    }
  }
  if (typeof raw.bearer_token_env_var === "string") {
    headers.Authorization = `Bearer \${${raw.bearer_token_env_var}}`;
  }
  return headers;
}

/**
 * Parse `[mcp_servers.NAME]` tables out of a Codex config.toml:
 * `command`/`args`/`env`/`env_vars` → stdio; `url` and the header fields →
 * network http. Degraded, never thrown: a
 * whole-file parse failure becomes a single skipped with the parse error,
 * and per-entry junk becomes skipped-with-reason.
 */
export function readCodexMcp(content: string): CodexMcpReadResult {
  let doc: unknown;
  try {
    doc = parseToml(content);
  } catch (error) {
    const message = parseErrorMessage(error);
    return { entries: [], skipped: [{ reason: `invalid TOML: ${message}` }] };
  }

  const entries: CodexMcpReadResult["entries"] = [];
  const skipped: CodexMcpReadResult["skipped"] = [];

  const tables = isRecord(doc) ? doc.mcp_servers : undefined;
  if (tables === undefined) {
    // No mcp_servers table at all — not configured, not an error.
    return { entries, skipped };
  }
  if (!isRecord(tables)) {
    skipped.push({ reason: `mcp_servers is not a table (got ${describe(tables)}) — skipped.` });
    return { entries, skipped };
  }

  for (const [name, raw] of Object.entries(tables)) {
    if (!isRecord(raw)) {
      skipped.push({
        reason: `mcp server '${name}' is not a table (got ${describe(raw)}) — skipped, not observed.`,
      });
      continue;
    }

    if (typeof raw.command === "string") {
      let args: string[] | undefined;
      if (raw.args !== undefined) {
        if (!Array.isArray(raw.args)) {
          skipped.push({
            reason: `mcp server '${name}' has an 'args' that is not an array (got ${describe(raw.args)}) — skipped, not observed.`,
          });
          continue;
        }
        const coerced: string[] = [];
        let junk: unknown;
        let hasJunk = false;
        for (const item of raw.args) {
          const text = coercePrimitive(item);
          if (text === null) {
            junk = item;
            hasJunk = true;
            break;
          }
          coerced.push(text);
        }
        if (hasJunk) {
          skipped.push({
            reason: `mcp server '${name}' has a non-primitive 'args' element (got ${describe(junk)}) — skipped, not observed.`,
          });
          continue;
        }
        args = coerced;
      }

      // `env_vars` is a list of names; a table there is an old spelling of `env`.
      const forwarded = Array.isArray(raw.env_vars) ? readEnvVars(raw.env_vars) : {};
      if (forwarded === null) {
        skipped.push({
          reason: `mcp server '${name}' has an 'env_vars' entry without a name — skipped, not observed.`,
        });
        continue;
      }
      const envField =
        raw.env !== undefined
          ? "env"
          : raw.env_vars !== undefined && !Array.isArray(raw.env_vars)
            ? "env_vars"
            : null;
      let env: Record<string, string> | undefined;
      if (envField !== null) {
        const envRaw = raw[envField];
        if (!isRecord(envRaw)) {
          skipped.push({
            reason: `mcp server '${name}' has an '${envField}' that is not a table (got ${describe(envRaw)}) — skipped, not observed.`,
          });
          continue;
        }
        const coercedEnv: Record<string, string> = {};
        let junkKey: string | null = null;
        for (const [key, item] of Object.entries(envRaw)) {
          const text = coercePrimitive(item);
          if (text === null) {
            junkKey = key;
            break;
          }
          coercedEnv[key] = text;
        }
        if (junkKey !== null) {
          skipped.push({
            reason: `mcp server '${name}' has a non-primitive '${envField}' value for '${junkKey}' — skipped, not observed.`,
          });
          continue;
        }
        env = coercedEnv;
      }
      if (Object.keys(forwarded).length > 0) env = { ...forwarded, ...env };

      entries.push({
        name,
        value: {
          transport: "stdio",
          command: raw.command,
          ...(args && args.length > 0 ? { args } : {}),
          ...(env ? { env } : {}),
          ...unexpandedReferences(raw),
        },
      });
      continue;
    }

    if (typeof raw.url === "string") {
      const headers = readHttpHeaders(raw);
      if (typeof headers === "string") {
        skipped.push({
          reason: `mcp server '${name}' has a non-primitive '${headers}' — skipped, not observed.`,
        });
        continue;
      }
      entries.push({
        name,
        value: {
          transport: "http",
          url: raw.url,
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
          ...unexpandedReferences(raw),
        },
      });
      continue;
    }

    skipped.push({
      reason: `mcp server '${name}' has neither 'command' nor 'url' — skipped, not observed.`,
    });
  }

  return { entries, skipped };
}


// ── plugins and marketplaces (AC-4) ─────────────────────────────

export interface CodexPluginsReadResult {
  entries: Array<{ name: string; value: PluginStoreValue }>;
  skipped: Array<{ reason: string }>;
}

export interface CodexMarketplacesReadResult {
  entries: MarketplaceValue[];
  skipped: Array<{ reason: string }>;
}

/**
 * Split `"<name>@<marketplace>"` on the LAST `@` — same convention Claude
 * Code uses in `installed_plugins.json`, which is what lets one plugin
 * installed on both surfaces join onto a single grid row.
 */
function splitPluginIdentity(key: string): { name: string; marketplace: string } | null {
  const at = key.lastIndexOf("@");
  if (at <= 0 || at === key.length - 1) return null;
  return { name: key.slice(0, at), marketplace: key.slice(at + 1) };
}

function parseDocument(content: string): { doc: Record<string, unknown> } | { reason: string } {
  let parsed: unknown;
  try {
    parsed = parseToml(content);
  } catch (error) {
    const message = parseErrorMessage(error);
    return { reason: `is not valid TOML (${message})` };
  }
  if (!isRecord(parsed)) return { reason: "root is not a TOML table" };
  return { doc: parsed };
}

/**
 * Parse `[plugins."NAME@MARKETPLACE"]` tables. Codex records only an
 * `enabled` flag per plugin — no version, no revision — so those fields stay
 * absent rather than being invented. Degraded, never thrown.
 */
export function readCodexPlugins(content: string): CodexPluginsReadResult {
  const parsed = parseDocument(content);
  if ("reason" in parsed) return { entries: [], skipped: [{ reason: parsed.reason }] };

  const plugins = parsed.doc.plugins;
  if (plugins === undefined) return { entries: [], skipped: [] };
  if (!isRecord(plugins)) {
    return { entries: [], skipped: [{ reason: "'plugins' is not a TOML table" }] };
  }

  const entries: Array<{ name: string; value: PluginStoreValue }> = [];
  const skipped: Array<{ reason: string }> = [];
  for (const key of Object.keys(plugins).sort()) {
    const identity = splitPluginIdentity(key);
    if (!identity) {
      skipped.push({ reason: `plugin '${key}' is not in '<name>@<marketplace>' form` });
      continue;
    }
    const table = plugins[key];
    if (!isRecord(table)) {
      skipped.push({ reason: `plugin '${key}' is ${describe(table)}, not a table` });
      continue;
    }
    // Absent `enabled` means enabled: Codex writes the flag explicitly today,
    // but a table's mere presence is the install record.
    const enabled = table.enabled === undefined ? true : table.enabled === true;
    entries.push({
      name: key,
      value: { marketplace: identity.marketplace, name: identity.name, enabled },
    });
  }
  return { entries, skipped };
}

/**
 * Parse `[marketplaces.ID]` tables: `source_type` (`git` / `local` / …) and
 * `source` (a URL or a filesystem path). Codex genuinely writes absolute
 * home paths for its bundled marketplaces — home-relativizing them is the
 * caller's job (observe/read-store.ts), not this pure parser's.
 */
export function readCodexMarketplaces(content: string): CodexMarketplacesReadResult {
  const parsed = parseDocument(content);
  if ("reason" in parsed) return { entries: [], skipped: [{ reason: parsed.reason }] };

  const marketplaces = parsed.doc.marketplaces;
  if (marketplaces === undefined) return { entries: [], skipped: [] };
  if (!isRecord(marketplaces)) {
    return { entries: [], skipped: [{ reason: "'marketplaces' is not a TOML table" }] };
  }

  const entries: MarketplaceValue[] = [];
  const skipped: Array<{ reason: string }> = [];
  for (const id of Object.keys(marketplaces).sort()) {
    const table = marketplaces[id];
    if (!isRecord(table)) {
      skipped.push({ reason: `marketplace '${id}' is ${describe(table)}, not a table` });
      continue;
    }
    const sourceType = typeof table.source_type === "string" ? table.source_type : undefined;
    const source = typeof table.source === "string" ? table.source : undefined;
    entries.push({
      id,
      ...(sourceType !== undefined ? { sourceType } : {}),
      ...(source !== undefined ? { source } : {}),
    });
  }
  return { entries, skipped };
}

// ── write side (AC-14) ──────────────────────────────────────────

/** Edit to apply. Exactly one of upsert/remove. */
export interface CodexMcpWrite {
  upsert?: { name: string; value: CodexMcpValue };
  remove?: string;
}

/** TOML basic-string escaping. */
export function tomlString(value: string): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

/** A bare key where TOML allows one, else a quoted key. */
export function tomlKey(name: string): string {
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : tomlString(name);
}

/** `[root.segments.NAME]`, each segment a literal key (quoted when it has dots). */
export function tableHeader(root: string[], name: string): string {
  return `[${[...root, name].map(tomlKey).join(".")}]`;
}

/** `${NAME}`, or the start of `${NAME:-default}`, anywhere in a string. Stops at `:-` so a long value stays linear. */
const ENV_REFERENCE = /\$\{[A-Za-z_][A-Za-z0-9_]*(?:\}|:-)/;

/** Codex would pass the reference on as text, so refuse rather than write a server that cannot sign in. */
function refuseReference(field: string, value: string, instead: string): void {
  if (!ENV_REFERENCE.test(value)) return;
  throw new Error(
    `Codex does not expand \${NAME} references, and '${field}' holds one that would be passed on as text — ${instead}`,
  );
}

/** See `CodexMcpValue.unexpandedReferences`. Takes the table as written, before `env_vars` and the like become references. */
function unexpandedReferences(raw: Record<string, unknown>): { unexpandedReferences?: string[] } {
  const fields: string[] = [];
  // Not `args`: `sh -c 'echo ${X}'` is meant to arrive as text.
  for (const field of ["env", "http_headers"]) {
    const table = raw[field];
    for (const [key, item] of isRecord(table) ? Object.entries(table) : []) {
      if (typeof item === "string" && ENV_REFERENCE.test(item)) fields.push(`${field}.${key}`);
    }
  }
  return fields.length > 0 ? { unexpandedReferences: fields } : {};
}

/** `{ "a" = "b" }` on one line. An inline table keeps the managed region contiguous. */
function inlineTable(entries: Array<[string, string]>): string {
  return `{ ${entries.map(([key, item]) => `${tomlKey(key)} = ${tomlString(item)}`).join(", ")} }`;
}

/** Render one `[mcp_servers.NAME]` table as a contiguous block of lines. */
function renderTable(name: string, value: CodexMcpValue): string[] {
  const lines = [tableHeader(["mcp_servers"], name)];
  if (value.transport === "stdio") {
    refuseReference("command", value.command, "write the full command.");
    lines.push(`command = ${tomlString(value.command)}`);
    for (const [index, arg] of (value.args ?? []).entries()) {
      refuseReference(`args[${index}]`, arg, "pass the value through the server's environment.");
    }
    if (value.args && value.args.length > 0) {
      lines.push(`args = [${value.args.map(tomlString).join(", ")}]`);
    }
    const literal: Array<[string, string]> = [];
    const forwarded: string[] = [];
    for (const [key, item] of Object.entries(value.env ?? {})) {
      if (item === `\${${key}}`) {
        forwarded.push(key);
        continue;
      }
      refuseReference(`env.${key}`, item, "it can only forward a variable under its own name.");
      literal.push([key, item]);
    }
    if (literal.length > 0) lines.push(`env = ${inlineTable(literal)}`);
    if (forwarded.length > 0) lines.push(`env_vars = [${forwarded.map(tomlString).join(", ")}]`);
    return lines;
  }
  if (value.transport === "sse") throw new Error("Codex does not support sse MCP servers.");
  refuseReference("url", value.url, "write the full URL.");
  lines.push(`url = ${tomlString(value.url)}`);
  let bearer = value.bearerTokenEnvVar;
  const literal: Array<[string, string]> = [];
  const fromEnv: Array<[string, string]> = [];
  for (const [key, item] of Object.entries(value.headers ?? {})) {
    const token = key.toLowerCase() === "authorization" ? /^Bearer \$\{([A-Za-z_][A-Za-z0-9_]*)\}$/i.exec(item) : null;
    const whole = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(item);
    if (token) bearer = token[1]!;
    else if (whole) fromEnv.push([key, whole[1]!]);
    else {
      refuseReference(`headers.${key}`, item, "only a whole header value or a bearer token can come from a variable.");
      literal.push([key, item]);
    }
  }
  if (bearer) lines.push(`bearer_token_env_var = ${tomlString(bearer)}`);
  if (literal.length > 0) lines.push(`http_headers = ${inlineTable(literal)}`);
  if (fromEnv.length > 0) lines.push(`env_http_headers = ${inlineTable(fromEnv)}`);
  return lines;
}

/** Any table header line, e.g. `[a]`, `[[a]]`, `  [a.b]  # note`. */
const TABLE_HEADER = /^\s*\[\[?([^\]]*)\]\]?\s*(#.*)?$/;

/** The two multi-line string delimiters TOML allows. */
const MULTILINE_DELIMITERS = ['"'.repeat(3), "'".repeat(3)] as const;

/** Parse a header's dotted key path into its segments, unquoting as needed. */
function headerSegments(header: string): string[] | null {
  const segments: string[] = [];
  let rest = header.trim();
  while (rest.length > 0) {
    if (rest.startsWith('"') || rest.startsWith("'")) {
      const quote = rest[0]!;
      let index = 1;
      let literal = "";
      while (index < rest.length && rest[index] !== quote) {
        if (quote === '"' && rest[index] === "\\") {
          index += 1;
          const escape = rest[index];
          literal +=
            escape === "n" ? "\n" : escape === "t" ? "\t" : escape === "r" ? "\r" : (escape ?? "");
        } else {
          literal += rest[index];
        }
        index += 1;
      }
      if (index >= rest.length) return null;
      segments.push(literal);
      rest = rest.slice(index + 1).trim();
    } else {
      const dot = rest.indexOf(".");
      const segment = dot === -1 ? rest : rest.slice(0, dot);
      segments.push(segment.trim());
      rest = dot === -1 ? "" : rest.slice(dot + 1).trim();
    }
    if (rest.startsWith(".")) rest = rest.slice(1).trim();
  }
  return segments;
}

/**
 * Line indices that sit inside a multi-line string.
 *
 * Without this, a `[mcp_servers.x]` written as prose inside a triple-quoted
 * block reads as a real table header, and the editor splices from the middle
 * of the user's string — deleting their text and emitting unparseable TOML.
 */
function multilineStringLines(lines: string[]): Set<number> {
  const inside = new Set<number>();
  let open: string | null = null;
  for (const [index, line] of lines.entries()) {
    if (open !== null) {
      inside.add(index);
      if (line.includes(open)) open = null;
      continue;
    }
    for (const delimiter of MULTILINE_DELIMITERS) {
      // An odd number of delimiters on a line leaves a block open.
      if ((line.split(delimiter).length - 1) % 2 === 1) {
        open = delimiter;
        break;
      }
    }
  }
  return inside;
}

/** Header key path for a line, or null when the line is not a header. */
function headerAt(lines: string[], index: number, insideString: Set<number>): string[] | null {
  if (insideString.has(index)) return null;
  const match = TABLE_HEADER.exec(lines[index] ?? "");
  if (!match) return null;
  return headerSegments(match[1] ?? "");
}

/**
 * Every line span belonging to `[mcp_servers.NAME]` and its sub-tables.
 *
 * Returns a list, because a sub-table is legal anywhere in the file rather
 * than only adjacent to its parent. Leaving a distant `[mcp_servers.x.env]`
 * behind orphaned the server on remove (a table with no command, which the
 * reader then skips as malformed) and produced a duplicate-key parse error
 * on upsert.
 */
function findRegions(
  lines: string[],
  root: string[],
  name: string,
  insideString: Set<number>,
): Array<{ start: number; end: number; isParent: boolean }> {
  const regions: Array<{ start: number; end: number; isParent: boolean }> = [];
  let current: { start: number; isParent: boolean } | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const segments = headerAt(lines, index, insideString);
    if (!segments) continue;
    if (current) {
      regions.push({ ...current, end: index });
      current = null;
    }
    const depth = root.length + 1;
    if (
      segments.length >= depth &&
      root.every((segment, at) => segments[at] === segment) &&
      segments[root.length] === name
    ) {
      current = { start: index, isParent: segments.length === depth };
    }
  }
  if (current) regions.push({ ...current, end: lines.length });
  return regions;
}

/**
 * Pull a region's end back off the comment block introducing the NEXT table.
 *
 * A region runs to the following header, which sweeps up the comment lines
 * written immediately above it. Those belong to the next table, and deleting
 * them contradicts this file's entire reason for existing.
 */
function trimTrailingPreamble(lines: string[], start: number, end: number): number {
  let cut = end;
  while (cut > start) {
    const line = (lines[cut - 1] ?? "").trim();
    if (line.startsWith("#") || line.length === 0) cut -= 1;
    else break;
  }
  // Keep one blank line as the separator the region already had.
  if (cut < end && (lines[cut] ?? "").trim().length === 0) cut += 1;
  return cut;
}

/**
 * Splice one table (and its sub-tables) under `root` in a TOML document,
 * preserving everything outside the managed region byte-for-byte.
 * `rendered` is the replacement table lines, or null to remove.
 *
 * Throws rather than guessing when the file cannot be parsed, or when the
 * root is an inline table this line-based editor cannot splice safely —
 * writing garbage into a user's config is the worse failure.
 */
export function writeTomlManagedTable(
  content: string,
  root: string[],
  name: string,
  rendered: string[] | null,
  options: { dropSeparatorAtEof?: boolean } = {},
): string {
  let doc: unknown;
  try {
    doc = parseToml(content);
  } catch (error) {
    const message = parseErrorMessage(error);
    throw new Error(`refusing to edit invalid TOML: ${message}`);
  }

  let rootTable: unknown = doc;
  for (const segment of root) rootTable = isRecord(rootTable) ? rootTable[segment] : undefined;

  const lines = content.split("\n");
  const hasTrailingNewline = lines.length > 0 && lines.at(-1) === "";
  const body = hasTrailingNewline ? lines.slice(0, -1) : lines;

  if (isRecord(rootTable) && Object.keys(rootTable).length > 0) {
    // Values exist but no `[root.*]` header does ⇒ inline form.
    const stringLines = multilineStringLines(body);
    const anyHeader = body.some((_line, index) => {
      const segments = headerAt(body, index, stringLines);
      return segments !== null && root.every((segment, at) => segments[at] === segment);
    });
    if (!anyHeader) {
      throw new Error(
        `refusing to edit an inline ${root.join(".")} table — rewrite it as [${root.join(".")}.NAME] tables first`,
      );
    }
  }

  const insideString = multilineStringLines(body);
  const regions = findRegions(body, root, name, insideString).map((region) => ({
    ...region,
    end: trimTrailingPreamble(body, region.start, region.end),
  }));

  if (regions.length === 0) {
    if (rendered === null) return content;
    const needsBlank = body.length > 0 && body.at(-1)?.trim() !== "";
    return `${[...body, ...(needsBlank ? [""] : []), ...rendered].join("\n")}\n`;
  }

  // Splice every region out, re-inserting the rendered table where the parent
  // table was, so a sub-table elsewhere in the file cannot survive its parent.
  const replacement = rendered ?? [];
  const parentIndex = regions.findIndex((region) => region.isParent);
  const insertAt = parentIndex === -1 ? 0 : parentIndex;
  const next: string[] = [];
  let cursor = 0;
  for (const [index, region] of regions.entries()) {
    next.push(...body.slice(cursor, region.start));
    if (index === insertAt) next.push(...replacement);
    cursor = region.end;
  }
  next.push(...body.slice(cursor));
  // Removing the last table in the file leaves the blank line that separated
  // it from the one before; callers that want add-then-remove to round-trip
  // opt in to dropping it. Codex does not, so its output bytes stay as they were.
  if (
    options.dropSeparatorAtEof &&
    rendered === null &&
    regions.at(-1)!.end === body.length
  ) {
    while (next.length > 0 && next.at(-1)!.trim() === "") next.pop();
  }
  return `${next.join("\n")}${hasTrailingNewline && (next.length > 0 || !options.dropSeparatorAtEof) ? "\n" : ""}`;
}

/** Apply one MCP edit to a Codex config (`[mcp_servers.NAME]` tables). */
export function writeCodexMcp(content: string, edit: CodexMcpWrite): string {
  const name = edit.upsert?.name ?? edit.remove;
  if (name === undefined) throw new Error("writeCodexMcp requires an upsert or a remove");
  const rendered =
    edit.remove !== undefined ? null : renderTable(edit.upsert!.name, edit.upsert!.value);
  return writeTomlManagedTable(content, ["mcp_servers"], name, rendered);
}

// ── on/off (the Machine grid's switch) ──────────────────────────

const ENABLED_LINE = /^(\s*enabled\s*=\s*)(?:true|false)(\s*(?:#.*)?)$/;

/** Whether `[mcp_servers.NAME]` says `enabled = false`. Unparseable or absent reads as on. */
export function isCodexMcpOff(content: string, name: string): boolean {
  const parsed = parseDocument(content);
  if ("reason" in parsed || !isRecord(parsed.doc.mcp_servers)) return false;
  const table = parsed.doc.mcp_servers[name];
  return isRecord(table) && table.enabled === false;
}

/**
 * Set `enabled` in `[mcp_servers.NAME]`, changing that one line. Throws when
 * the server has no table of its own to put it in.
 */
export function setCodexMcpEnabled(content: string, name: string, enabled: boolean): string {
  const lines = content.split("\n");
  const insideString = multilineStringLines(lines);
  const region = findRegions(lines, ["mcp_servers"], name, insideString).find((r) => r.isParent);
  if (!region) throw new Error(`refusing to edit '${name}': it has no [mcp_servers] table of its own`);
  const at = lines.findIndex(
    (line, index) => index > region.start && index < region.end && !insideString.has(index) && ENABLED_LINE.test(line),
  );
  if (at === -1) lines.splice(region.start + 1, 0, `enabled = ${enabled}`);
  else lines[at] = lines[at]!.replace(ENABLED_LINE, `$1${enabled}$2`);
  return lines.join("\n");
}

/** SKILL.md paths and skill names Codex's `[[skills.config]]` rules turn off; a later rule wins. */
export function readCodexSkillsOff(content: string): { paths: Set<string>; names: Set<string> } {
  const paths = new Set<string>();
  const names = new Set<string>();
  const parsed = parseDocument(content);
  const skills = "doc" in parsed ? parsed.doc.skills : undefined;
  const rules = isRecord(skills) && Array.isArray(skills.config) ? skills.config : [];
  for (const rule of rules) {
    if (!isRecord(rule)) continue;
    const [set, key] = typeof rule.path === "string" ? [paths, rule.path] : [names, rule.name];
    if (typeof key !== "string") continue;
    if (rule.enabled === false) set.add(key);
    else set.delete(key);
  }
  return { paths, names };
}

/**
 * Turn one skill off by adding a `[[skills.config]]` rule for its SKILL.md, or
 * on by removing that path's rules.
 */
export function setCodexSkillEnabled(content: string, skillPath: string, enabled: boolean): string {
  const parsed = parseDocument(content);
  if ("reason" in parsed) throw new Error(`refusing to edit Codex config: it ${parsed.reason}`);
  const lines = content.split("\n");
  const insideString = multilineStringLines(lines);
  const starts = lines.flatMap((_line, index) => (headerAt(lines, index, insideString) ? [index] : []));
  const keep = lines.map(() => true);
  for (const [nth, start] of starts.entries()) {
    const header = headerAt(lines, start, insideString)!;
    if (!lines[start]!.trim().startsWith("[[") || header.join(".") !== "skills.config") continue;
    const end = trimTrailingPreamble(lines, start, starts[nth + 1] ?? lines.length);
    const rule = parseDocument(lines.slice(start, end).join("\n"));
    const table = "doc" in rule && isRecord(rule.doc.skills) ? rule.doc.skills.config : undefined;
    if (Array.isArray(table) && isRecord(table[0]) && table[0].path === skillPath) keep.fill(false, start, end);
  }
  let next = lines.filter((_line, index) => keep[index]).join("\n");
  if (!enabled) {
    const lead = next === "" ? "" : next.endsWith("\n\n") ? "" : next.endsWith("\n") ? "\n" : "\n\n";
    next += `${lead}[[skills.config]]\npath = ${tomlString(skillPath)}\nenabled = false\n`;
  }
  return next;
}
