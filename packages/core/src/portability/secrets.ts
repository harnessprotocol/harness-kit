import type { EnvDeclaration, HarnessConfig, HarnessInstructions, HarnessPermissions } from "../types.js";
import { stableSerialize } from "./resource-model.js";
import {
  CREDENTIAL_VALUE,
  INLINE_SENSITIVE_FLAG,
  REFERENCE,
  SENSITIVE_FLAG,
  SENSITIVE_KEY,
  isSensitiveQueryParam,
  looksLikeSecret,
  type SecretSanitizationFinding,
} from "./secret-patterns.js";
import { Scrubber, maskProse } from "./secret-scrubber.js";

export { maskProse } from "./secret-scrubber.js";

export {
  SECRET_REFERENCE,
  SENSITIVE_KEY,
  isSecretReference,
  isSensitiveQueryParam,
  looksLikeSecret,
  sanitizeCommandArgs,
  type SecretSanitizationFinding,
} from "./secret-patterns.js";

/** A secret taken out where harness.yaml cannot hold a variable. */
export interface RemovedSecret {
  path: string;
  /** The rule or server was left out, or the secret in the text was masked. */
  action: "omitted" | "masked";
}

export interface SecretSanitizationResult {
  config: HarnessConfig;
  findings: SecretSanitizationFinding[];
  /** Secrets in permission rules, instructions and server URLs, where harness.yaml cannot hold a variable. */
  removed: RemovedSecret[];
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
 * Takes secrets out of permission rules, which are saved with the command that
 * was allowed. Nothing expands a variable there. An allow rule is left out, so
 * the tool asks again; any other rule gets a wildcard, which only makes it stricter.
 */
function cleanPermissions(permissions: HarnessPermissions, removed: RemovedSecret[]): HarnessPermissions {
  if (!permissions.tools) return permissions;
  const scrubber = new Scrubber({ name: () => "HARNESS_SECRET", commands: true });
  const tools = Object.fromEntries(Object.entries(permissions.tools).map(([list, rules]) => [
    list,
    !Array.isArray(rules) ? rules : rules.flatMap((rule, index) => {
      if (typeof rule !== "string") return [rule];
      // `Tool(specifier)`: judge the specifier on its own.
      const open = rule.endsWith(")") ? rule.indexOf("(") + 1 : 0;
      const end = open > 0 ? rule.length - 1 : rule.length;
      const inner = rule.slice(open, end);
      const clean = scrubber.walk(inner) as string;
      if (clean === inner) return [rule];
      const path = `permissions.tools.${list}.${index}`;
      removed.push({ path, action: list === "allow" ? "omitted" : "masked" });
      return list === "allow" ? [] : [rule.slice(0, open) + clean.replaceAll("${HARNESS_SECRET}", "*") + rule.slice(end)];
    }),
  ]));
  return { ...permissions, tools };
}

function cleanInstructions(instructions: HarnessInstructions, removed: RemovedSecret[]): HarnessInstructions {
  return Object.fromEntries(Object.entries(instructions).map(([slot, text]) => {
    if (typeof text !== "string") return [slot, text];
    const clean = maskProse(text);
    if (clean !== text) removed.push({ path: `instructions.${slot}`, action: "masked" });
    return [slot, clean];
  }));
}

/**
 * The variable for a captured field. A field already declared by an earlier
 * capture (its declaration description names the path) keeps that variable, so
 * re-capture is stable; any other field gets a name no declaration or earlier
 * finding uses.
 */
function nameFor(path: string[], taken: Set<string>, known: Map<string, string[]>): string {
  // Each declaration is used once: one string can hold two secrets.
  const existing = known.get(path.join("."))?.shift();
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
  known: Map<string, string[]>,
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

/** The schema takes only a plain URI as a server's `url`, so a credential in one has no variable form. */
function hasSecretUrl(server: unknown): boolean {
  const url = (server as { url?: unknown } | null)?.url;
  if (typeof url !== "string") return false;
  return sanitizeValue(url, ["url"], [], new Set(), new Map()) !== url ||
    new Scrubber({ name: () => "HARNESS_SECRET", commands: true }).walk(url) !== url;
}

/**
 * Replace captured credential values with local variable declarations. A server
 * with a credential in its `url` is left out, unless `keepSecretUrls` asks for
 * a variable there, for output that is not checked against the schema.
 */
export function sanitizeCapturedSecrets(
  config: HarnessConfig,
  options: { keepSecretUrls?: boolean } = {},
): SecretSanitizationResult {
  const findings: SecretSanitizationFinding[] = [];
  // Names declared for a different field are taken; a field's own prior declaration is reused.
  const taken = new Set((config.env ?? []).map((entry) => entry.name));
  const known = new Map<string, string[]>();
  for (const entry of config.env ?? []) {
    const field = declaredField(entry.description);
    if (field !== undefined) known.set(field, [...(known.get(field) ?? []), entry.name]);
  }
  const removed: RemovedSecret[] = [];
  const { instructions, permissions, ...rest } = config;
  const servers = rest["mcp-servers"];
  if (servers && !options.keepSecretUrls) {
    const secretUrls = Object.keys(servers).filter((name) => hasSecretUrl(servers[name]));
    if (secretUrls.length > 0) {
      rest["mcp-servers"] = Object.fromEntries(Object.entries(servers).filter(([name]) => !secretUrls.includes(name)));
      removed.push(...secretUrls.map((name) => ({ path: `mcp-servers.${name}.url`, action: "omitted" as const })));
    }
  }
  const clean = sanitizeValue(rest, [], findings, taken, known) as HarnessConfig;
  if (clean["mcp-servers"]) {
    // Commands, arguments and URLs can hold a secret next to other text.
    const scrubber = new Scrubber({ name: (path) => nameFor(path, taken, known), commands: true });
    clean["mcp-servers"] = scrubber.walk(clean["mcp-servers"], ["mcp-servers"]) as HarnessConfig["mcp-servers"];
    findings.push(...scrubber.findings);
  }
  const replaced: Partial<HarnessConfig> = {
    ...(instructions ? { instructions: cleanInstructions(instructions, removed) } : {}),
    ...(permissions ? { permissions: cleanPermissions(permissions, removed) } : {}),
  };
  // Keep the key order of the input.
  const sanitized = Object.fromEntries(Object.entries(config)
    .map(([key, value]) => [key, { [key]: value, ...clean, ...replaced }[key]])) as unknown as HarnessConfig;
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
  return { config: sanitized, findings, removed };
}

/** The text with every `${NAME}` blanked, to compare two strings apart from their variable names. */
function maskReferences(text: string): string {
  return text.replace(/\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}/g, "${}");
}

/** Where the sanitizer hid a literal, use the reference `known` has at the same place. */
function adoptReferences(sanitized: unknown, raw: unknown, known: unknown): unknown {
  if (typeof sanitized === "string") {
    if (sanitized === raw || typeof known !== "string") return sanitized;
    if (maskReferences(sanitized) === maskReferences(known)) return known;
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
  removed: RemovedSecret[];
  /** Servers kept as they are, with a credential in their URL. Comparing them is fine; copying them is not. */
  secretUrls: string[];
}

/** Names of the variables a value refers to. */
export function variableNames(value: unknown): Set<string> {
  const text = JSON.stringify(value) ?? "";
  return new Set([...text.matchAll(/\$\{?(?:env:)?([A-Za-z_][A-Za-z0-9_]*)|"env:([A-Za-z_][A-Za-z0-9_]*)/g)]
    .map((match) => match[1] ?? match[2]));
}

/**
 * Take literal credentials out of what was read from a tool's own files, so
 * that reconciling never copies a secret into harness.yaml or another tool. A
 * literal where a known server has a reference becomes that reference: the two
 * then count as the same server. Anything that already equals a known value is
 * left alone, literal included, because nothing is copied.
 */
export function referenceNativeSecrets(
  native: HarnessConfig,
  known: {
    servers: Array<{ name: string; value: unknown }>;
    env: EnvDeclaration[];
    /** Known `instructions` and `permissions` values. */
    other?: unknown[];
  },
): NativeSecretReferences {
  const nativeEnv = native.env ?? [];
  const servers = native["mcp-servers"];
  const declared = new Set([...known.env, ...nativeEnv].map((entry) => entry.name));
  // Without a server of the same name there is nothing to compare it with, so it is left out.
  const secretUrls = Object.keys(servers ?? {}).filter((name) =>
    hasSecretUrl(servers![name]) && known.servers.some((server) => server.name === name));
  const isKnown = (value: unknown): boolean =>
    (known.other ?? []).some((entry) => stableSerialize(entry) === stableSerialize(value));
  const sanitized = sanitizeCapturedSecrets({
    version: native.version,
    ...(servers ? { "mcp-servers": servers } : {}),
    ...(native.instructions && !isKnown(native.instructions) ? { instructions: native.instructions } : {}),
    ...(native.permissions && !isKnown(native.permissions) ? { permissions: native.permissions } : {}),
    env: [...known.env, ...nativeEnv],
  });
  const cleanServers = sanitized.config["mcp-servers"] ?? {};
  const kept = Object.entries(servers ?? {}).filter(([name]) => Object.hasOwn(cleanServers, name) || secretUrls.includes(name));
  const chosen = Object.fromEntries(kept.map(([name, raw]) => {
    if (secretUrls.includes(name)) return [name, raw];
    const matches = known.servers.filter((server) => server.name === name).map((server) => server.value);
    if (matches.some((value) => stableSerialize(value) === stableSerialize(raw))) return [name, raw];
    const clean = cleanServers[name];
    const adopted = matches.map((value) => ({ value, result: adoptReferences(clean, raw, value) }));
    const same = adopted.find((entry) => stableSerialize(entry.value) === stableSerialize(entry.result));
    return [name, (same ?? adopted.at(-1))?.result ?? clean];
  })) as NonNullable<HarnessConfig["mcp-servers"]>;
  const variables = new Set<string>();
  for (const [name, server] of Object.entries(chosen)) {
    const before = variableNames(servers![name]);
    for (const variable of variableNames(server)) if (!before.has(variable)) variables.add(variable);
  }
  const added = (sanitized.config.env ?? []).filter((entry) =>
    !declared.has(entry.name) && variables.has(entry.name));
  const { instructions, permissions } = sanitized.config;
  return {
    config: {
      ...native,
      ...(servers ? { "mcp-servers": chosen } : {}),
      ...(instructions ? { instructions } : {}),
      ...(permissions ? { permissions } : {}),
      ...(nativeEnv.length + added.length > 0 ? { env: [...nativeEnv, ...added] } : {}),
    },
    variables: [...variables],
    added: added.map((entry) => entry.name),
    removed: sanitized.removed.filter((entry) => !secretUrls.some((name) => entry.path === `mcp-servers.${name}.url`)),
    secretUrls,
  };
}

/** One sentence per secret that `sanitizeCapturedSecrets` took out, without its value. */
export function describeRemovedSecrets(removed: RemovedSecret[]): string[] {
  return removed.map(({ path, action }) => path.startsWith("mcp-servers.")
    ? `${path} holds a password or key, so the server was left out of harness.yaml. To include it, send the key in a header instead.`
    : action === "omitted"
    ? `${path} holds a password or key, so the rule was left out. Your tool asks again before it runs that command.`
    : `${path} holds a password or key, so the value was replaced.`);
}

// ── URL sanitization ────────────────────────────────────────────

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
