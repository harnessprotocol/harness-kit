import type { EnvDeclaration, HarnessConfig } from "../types.js";
import { stableSerialize } from "./resource-model.js";

export interface SecretSanitizationFinding {
  path: string;
  variable: string;
}

export interface SecretSanitizationResult {
  config: HarnessConfig;
  findings: SecretSanitizationFinding[];
}

// Substring patterns for compound names (api_key, apiKey, client-secret, …)
// plus token-boundary patterns for short bare words (key, pat, auth,
// credential) that would over-match as substrings (KEYSPACE, path, author).
// The token boundary is "start/end or a non-alphanumeric" — `\b` treats `_`
// as a word character, so it would miss MY_KEY.
export const SENSITIVE_KEY = /(?:authorization|token|api[-_]?key|access[-_]?key|client[-_]?secret|password|passwd|private[-_]?key|secret|(?:^|[^a-z0-9])(?:key|pat|auth|credentials?)(?:[^a-z0-9]|$))/i;
/** Shared by capsule.ts and native-extensions.ts. Accepts `$X`, `${X}`, `${env:X}`, `env:X`, `secret://…`. */
export const SECRET_REFERENCE = /^(?:\$[A-Za-z_][A-Za-z0-9_]*|\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}|env:[A-Za-z_][A-Za-z0-9_]*|secret:\/\/[^\s]+)$/;
/** An auth header that is a scheme and a `${NAME}`, such as `Bearer ${TOKEN}`. It names a variable and holds no secret. */
const SCHEME_REFERENCE = /^(?:Bearer|Basic|Token)\s+\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}$/i;
const REFERENCE = { test: (value: string): boolean => SECRET_REFERENCE.test(value) || SCHEME_REFERENCE.test(value) };
const CREDENTIAL_VALUE = /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bsk-[A-Za-z0-9_-]{16,}|\bAKIA[A-Z0-9]{16}\b|:\/\/[^\s/:]+:[^\s/@]+@|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b|\bxox[baprs]-[A-Za-z0-9-]{10,})/;
const SENSITIVE_FLAG = /^--?(?:authorization|token|auth[-_]?token|api[-_]?key|access[-_]?token|access[-_]?key|client[-_]?secret|password|passwd|private[-_]?key|secret)$/i;
const INLINE_SENSITIVE_FLAG = /^(--?(?:authorization|token|auth[-_]?token|api[-_]?key|access[-_]?token|access[-_]?key|client[-_]?secret|password|passwd|private[-_]?key|secret)=)(.+)$/i;

/** Is this value an env/secret reference (`$X`, `${X}`, `${env:X}`, `env:X`, `secret://…`) rather than secret material? */
export function isSecretReference(value: string): boolean {
  return REFERENCE.test(value);
}

/**
 * Value-level secret heuristic, shared with observe/normalize.ts: does this
 * key/value pair look like credential material? Reuses the same key-name and
 * value-shape patterns sanitizeCapturedSecrets applies during capture. A
 * value that is already an env/secret REFERENCE contains no secret material
 * and its identity is semantic, so it is never treated as a secret.
 */
export function looksLikeSecret(key: string, value: string): boolean {
  if (value.length === 0 || REFERENCE.test(value)) return false;
  return SENSITIVE_KEY.test(key) || CREDENTIAL_VALUE.test(value);
}

/**
 * Sanitize a command's argument list against the same patterns
 * sanitizeCapturedSecrets applies to arrays, but with a caller-chosen
 * placeholder instead of env-var references (observe/normalize.ts uses the
 * fixed "<secret>" placeholder so secret rotations never change a digest):
 * - inline sensitive flags (`--api-key=VALUE`) keep the flag name, replace
 *   the value — a flag RENAME still diffs;
 * - a bare sensitive flag (`--token`) placeholders the NEXT element;
 * - an element matching a credential value shape is placeholdered.
 * Order is preserved; values that are already REFERENCEs stay verbatim.
 * Additive helper — sanitizeCapturedSecrets behavior is unchanged.
 */
export function sanitizeCommandArgs(args: string[], placeholder: string): string[] {
  return args.map((arg, index) => {
    const inline = arg.match(INLINE_SENSITIVE_FLAG);
    if (inline && !REFERENCE.test(inline[2])) return `${inline[1]}${placeholder}`;
    const followsSensitiveFlag = index > 0 && SENSITIVE_FLAG.test(args[index - 1]);
    if ((followsSensitiveFlag || CREDENTIAL_VALUE.test(arg)) && arg.length > 0 && !REFERENCE.test(arg)) {
      return placeholder;
    }
    return arg;
  });
}

/**
 * Longest base name before a `_N` clash suffix. Every variable deriver shares
 * it, and it leaves room for the suffix under the 120-character name limit.
 */
export const MAX_VARIABLE_NAME_LENGTH = 116;

/** `HARNESS_` + the uppercased parts joined by `_`, truncated to the shared limit. */
export function variableBase(parts: string[]): string {
  const normalized = trimUnderscores(parts.join("_").replace(/[^A-Za-z0-9]+/g, "_")).toUpperCase();
  return `HARNESS_${normalized || "SECRET"}`.slice(0, MAX_VARIABLE_NAME_LENGTH);
}

/**
 * Strip leading and trailing `_` in one linear pass. A `/_+$/` regex is
 * quadratic on a long run of `_` (each start position rescans the run), and
 * the parts come from config files other tools write.
 */
function trimUnderscores(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === "_") start += 1;
  while (end > start && value[end - 1] === "_") end -= 1;
  return value.slice(start, end);
}

/** Return `base`, or `base_2`, `base_3`… when taken, and record the result in `taken`. */
export function uniqueVariableName(base: string, taken: Set<string>): string {
  let variable = base;
  for (let n = 2; taken.has(variable); n += 1) variable = `${base}_${n}`;
  taken.add(variable);
  return variable;
}

const DECLARATION_PREFIX = "Local credential for captured field ";
const DECLARATION_SUFFIX = ".";

/** The description a capture writes on a variable it declares; `declaredField` reads it back. */
function declarationDescription(path: string): string {
  return `${DECLARATION_PREFIX}${path}${DECLARATION_SUFFIX}`;
}

/** The captured field path a declaration description names, or undefined for any other text. */
function declaredField(description: string | undefined): string | undefined {
  if (
    description === undefined ||
    !description.startsWith(DECLARATION_PREFIX) ||
    !description.endsWith(DECLARATION_SUFFIX) ||
    description.length <= DECLARATION_PREFIX.length + DECLARATION_SUFFIX.length
  ) {
    return undefined;
  }
  return description.slice(DECLARATION_PREFIX.length, description.length - DECLARATION_SUFFIX.length);
}

/**
 * The variable for a captured field. A field already declared by an earlier
 * capture (its declaration description names the path) keeps that variable, so
 * re-capture is stable; any other field gets a name no declaration or earlier
 * finding uses.
 */
function nameFor(path: string[], taken: Set<string>, known: Map<string, string>): string {
  const existing = known.get(path.join("."));
  if (existing !== undefined) {
    taken.add(existing);
    return existing;
  }
  return uniqueVariableName(variableBase(path), taken);
}

function isSecretPath(path: string[]): boolean {
  const key = path.at(-1) ?? "";
  return SENSITIVE_KEY.test(key) || path.some((segment) => segment.toLowerCase() === "headers");
}

function sanitizeValue(
  value: unknown,
  path: string[],
  findings: SecretSanitizationFinding[],
  taken: Set<string>,
  known: Map<string, string>,
  forceSensitive = false,
): unknown {
  if (typeof value === "string") {
    const inline = value.match(INLINE_SENSITIVE_FLAG);
    if (inline && !REFERENCE.test(inline[2])) {
      const variable = nameFor(path, taken, known);
      findings.push({ path: path.join("."), variable });
      return `${inline[1]}\${${variable}}`;
    }
    if ((forceSensitive || isSecretPath(path) || CREDENTIAL_VALUE.test(value)) && value.length > 0 && !REFERENCE.test(value)) {
      const variable = nameFor(path, taken, known);
      findings.push({ path: path.join("."), variable });
      return `\${${variable}}`;
    }
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => sanitizeValue(
      item,
      [...path, String(index)],
      findings,
      taken,
      known,
      index > 0 && typeof value[index - 1] === "string" && SENSITIVE_FLAG.test(value[index - 1]),
    ));
  }
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    const sensitiveEnvDeclaration =
      typeof object.name === "string" &&
      object.sensitive !== false &&
      Object.hasOwn(object, "default");
    if (sensitiveEnvDeclaration) {
      taken.add(object.name as string);
      findings.push({ path: [...path, "default"].join("."), variable: object.name as string });
    }
    return Object.fromEntries(
      Object.entries(object)
        .filter(([key]) => !(sensitiveEnvDeclaration && key === "default"))
        .map(([key, child]) => [
          key,
          sanitizeValue(child, [...path, key], findings, taken, known),
        ]),
    );
  }
  return value;
}

/** Replace captured credential values with local variable declarations. */
export function sanitizeCapturedSecrets(config: HarnessConfig): SecretSanitizationResult {
  const findings: SecretSanitizationFinding[] = [];
  // Names declared for a different field are taken; a field's own prior declaration is reused.
  const taken = new Set((config.env ?? []).map((entry) => entry.name));
  const known = new Map<string, string>();
  for (const entry of config.env ?? []) {
    const field = declaredField(entry.description);
    if (field !== undefined && !known.has(field)) known.set(field, entry.name);
  }
  const sanitized = sanitizeValue(config, [], findings, taken, known) as HarnessConfig;
  const declarations = new Map<string, EnvDeclaration>(
    (sanitized.env ?? []).map((entry) => [entry.name, entry]),
  );
  for (const finding of findings) {
    if (!declarations.has(finding.variable)) {
      declarations.set(finding.variable, {
        name: finding.variable,
        description: declarationDescription(finding.path),
        required: true,
        sensitive: true,
      });
    }
  }
  if (declarations.size > 0) sanitized.env = [...declarations.values()];
  return { config: sanitized, findings };
}

/** Where the sanitizer hid a literal, use the reference `known` has at the same place. */
function adoptReferences(sanitized: unknown, raw: unknown, known: unknown): unknown {
  if (typeof sanitized === "string") {
    if (sanitized === raw || typeof known !== "string") return sanitized;
    const flag = sanitized.match(INLINE_SENSITIVE_FLAG)?.[1];
    const reference = flag === undefined ? known : known.startsWith(flag) ? known.slice(flag.length) : "";
    return REFERENCE.test(reference) ? known : sanitized;
  }
  if (Array.isArray(sanitized)) {
    return sanitized.map((item, index) => adoptReferences(
      item,
      (raw as unknown[])[index],
      Array.isArray(known) ? known[index] : undefined,
    ));
  }
  if (sanitized && typeof sanitized === "object") {
    const other = (known && typeof known === "object" ? known : {}) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(sanitized).map(([key, child]) => [
      key,
      adoptReferences(child, (raw as Record<string, unknown>)[key], Object.hasOwn(other, key) ? other[key] : undefined),
    ]));
  }
  return sanitized;
}

export interface NativeSecretReferences {
  config: HarnessConfig;
  /** Every variable that stands for a literal in a tool's file. */
  variables: string[];
  /** The ones declared here because no profile declares them. */
  added: string[];
}

/** Names of the variables a value refers to. */
export function variableNames(value: unknown): Set<string> {
  const text = JSON.stringify(value) ?? "";
  return new Set([...text.matchAll(/\$\{?(?:env:)?([A-Za-z_][A-Za-z0-9_]*)|"env:([A-Za-z_][A-Za-z0-9_]*)/g)]
    .map((match) => match[1] ?? match[2]));
}

/**
 * Replace literal credentials in MCP servers read from a tool's own files, so
 * that reconciling them never copies a secret into harness.yaml or another
 * tool. A literal where a known server has a reference becomes that reference:
 * the two then count as the same server. A server that already equals a known
 * one is left alone, literal included, because nothing is copied.
 */
export function referenceNativeSecrets(
  native: HarnessConfig,
  known: { servers: Array<{ name: string; value: unknown }>; env: EnvDeclaration[] },
): NativeSecretReferences {
  const servers = native["mcp-servers"];
  if (!servers) return { config: native, variables: [], added: [] };
  const nativeEnv = native.env ?? [];
  const declared = new Set([...known.env, ...nativeEnv].map((entry) => entry.name));
  const sanitized = sanitizeCapturedSecrets({
    version: native.version,
    "mcp-servers": servers,
    env: [...known.env, ...nativeEnv],
  });
  const chosen = Object.fromEntries(Object.entries(servers).map(([name, raw]) => {
    const matches = known.servers.filter((server) => server.name === name).map((server) => server.value);
    if (matches.some((value) => stableSerialize(value) === stableSerialize(raw))) return [name, raw];
    const clean = sanitized.config["mcp-servers"]![name];
    const adopted = matches.map((value) => ({ value, result: adoptReferences(clean, raw, value) }));
    const same = adopted.find((entry) => stableSerialize(entry.value) === stableSerialize(entry.result));
    return [name, (same ?? adopted.at(-1))?.result ?? clean];
  })) as typeof servers;
  const variables = new Set<string>();
  for (const [name, server] of Object.entries(chosen)) {
    const before = variableNames(servers[name]);
    for (const variable of variableNames(server)) if (!before.has(variable)) variables.add(variable);
  }
  const added = (sanitized.config.env ?? []).filter((entry) =>
    !declared.has(entry.name) && variables.has(entry.name));
  return {
    config: {
      ...native,
      "mcp-servers": chosen,
      ...(nativeEnv.length + added.length > 0 ? { env: [...nativeEnv, ...added] } : {}),
    },
    variables: [...variables],
    added: added.map((entry) => entry.name),
  };
}

// ── URL sanitization ────────────────────────────────────────────

const SENSITIVE_QUERY_TOKENS = new Set([
  "key",
  "apikey",
  "token",
  "accesstoken",
  "secret",
  "signature",
  "sig",
  "password",
  "auth",
  "bearer",
]);

export function isSensitiveQueryParam(name: string): boolean {
  return name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((token) => SENSITIVE_QUERY_TOKENS.has(token));
}

/**
 * Sanitize a URL's embedded secrets while keeping everything semantic:
 * - userinfo (`scheme://user[:pass]@host`) → `scheme://<secret>@host`;
 * - query values whose param NAME is sensitive, or whose value matches the
 *   credential-shape heuristics, → `<secret>`.
 * Param names stay verbatim (a param rename must still diff), and host +
 * path stay verbatim — deliberately narrower than running looksLikeSecret
 * over the whole URL, which would hide host/path changes.
 */
export function sanitizeUrl(url: string, placeholder: string): string {
  // Userinfo: `?`/`#` excluded (userinfo cannot legally contain them, so a
  // `@` inside a query/fragment never matches); `@` allowed inside with
  // greedy matching so an invalid unencoded `@` in the password fails safe
  // (whole userinfo placeholdered, nothing leaks past the last `@` before
  // host).
  const withUserinfo = url.replace(/(:\/\/)[^/\s?#]*@/, `$1${placeholder}@`);
  const queryIndex = withUserinfo.indexOf("?");
  if (queryIndex === -1) return withUserinfo;
  const base = withUserinfo.slice(0, queryIndex);
  const query = withUserinfo
    .slice(queryIndex + 1)
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=");
      if (eq === -1) return pair;
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (value.length === 0) return pair;
      if (isSensitiveQueryParam(name) || looksLikeSecret(name, value)) {
        return `${name}=${placeholder}`;
      }
      return pair;
    })
    .join("&");
  return `${base}?${query}`;
}
