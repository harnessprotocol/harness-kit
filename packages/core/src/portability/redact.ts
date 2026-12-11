/**
 * Redaction for values that are about to be PRINTED. Command output lands in
 * terminals, CI logs and agent transcripts, so this errs on the side of hiding:
 * every literal in an env or header map is hidden, whatever its name.
 *
 * Display only. Never write redacted output to a file; use
 * sanitizeCapturedSecrets for content that is persisted.
 */
import { getNodeValue, parseTree } from "jsonc-parser";
import type { Node as JsonNode, ParseError } from "jsonc-parser";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { sanitizeCommandArgs, SENSITIVE_KEY } from "./secrets.js";

export const REDACTED = "<redacted>";

/** Maps whose every value is hidden. `env` as an ARRAY is harness.yaml's declaration list, not one of these. */
const SECRET_MAP = /^(?:env|envs|environment|headers|http_headers)$/i;
/** Names SENSITIVE_KEY leaves out. Too broad for deciding what to persist, right for what to print. */
const DISPLAY_SENSITIVE = /(?:^|[-_])(?:pass|pwd|cookie|session|refresh|bearer)(?:$|[-_])|[-_]headers$/i;
/** Keys that name the env var holding a secret, not the secret. */
const ENV_VAR_NAME_KEY = /env[-_]?(?:var|key)$/i;

const REFERENCES = /\$\{(?:env:|input:)?[A-Za-z_][A-Za-z0-9_]*\}|\{env:[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*|secret:\/\/\S+|^env:[A-Za-z_][A-Za-z0-9_]*$/g;

// The base64 body of a key holds no "-", so this stays linear.
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[^-]*(?:-----END [A-Z ]*PRIVATE KEY-----)?/g;
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const TOKENS = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|[rs]k_(?:live|test)_[A-Za-z0-9]{16,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,}|npm_[A-Za-z0-9]{30,}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g;
const URL_IN_TEXT = /(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'`<>)\]]+/g;
// The lookbehinds anchor each match at the start of a name, keeping both scans linear.
const ASSIGNED = /(?<![A-Za-z0-9_-])([A-Za-z_][A-Za-z0-9_-]*)(=["']?)([^\s"'`,;&<>${}()[\]]{3,})/g;
const BASIC_AUTH_FLAG = /((?:^|\s)(?:-u|--user)[ \t=]+["']?[^\s:"']+:)([^\s"'$<]+)/g;
const FENCED_JSON = /(```jsonc?[ \t]*\n)([^`]*)(```)/g;
const LABELLED = /(?<![A-Za-z0-9_-])([A-Za-z_][A-Za-z0-9_-]*)(["']?[ \t]*[:=][ \t]*["']?)([^\s"'`,;<>${}()[\]]{8,})/g;

/** Is there no literal here beyond env/secret references and an auth scheme word? */
function isReferenceOnly(value: string): boolean {
  return value.replace(REFERENCES, "").replace(/\b(?:Bearer|Basic|Token)\b/gi, "").trim() === "";
}

function hide(value: string): string {
  return isReferenceOnly(value) ? value : REDACTED;
}

function isSensitiveName(name: string): boolean {
  return (SENSITIVE_KEY.test(name) || DISPLAY_SENSITIVE.test(name)) && !ENV_VAR_NAME_KEY.test(name);
}

/** A path segment that reads as a key or token rather than a route. */
function looksGenerated(segment: string): boolean {
  return segment.length >= 16 && /^[A-Za-z0-9_~-]+$/.test(segment) && /\d/.test(segment) && /[A-Za-z]/.test(segment);
}

/** Keep scheme, host and route; hide userinfo, every query value and token-like path segments. */
function displayUrl(url: string): string {
  const withoutUser = url.replace(/(:\/\/)[^/\s?#]*@/, `$1${REDACTED}@`);
  const cut = withoutUser.search(/[?#]/);
  const base = cut === -1 ? withoutUser : withoutUser.slice(0, cut);
  const rest = cut === -1 ? "" : withoutUser.slice(cut);
  const authorityEnd = base.indexOf("/", base.indexOf("://") + 3);
  const route = authorityEnd === -1
    ? base
    : base.slice(0, authorityEnd) +
      base.slice(authorityEnd).split("/").map((segment) => (looksGenerated(segment) ? REDACTED : segment)).join("/");
  return route + rest.replace(/([=#])([^&#=]+)/g, (_match, mark: string, value: string) => `${mark}${hide(value)}`);
}

/** The first line of a parser error without the source text some parsers quote. */
export function parseErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactText(dropQuotedSource(message).split("\n")[0]);
}

/** Cut `, "…source…" is not valid JSON`, which can span lines. A regex for it backtracks polynomially. */
function dropQuotedSource(message: string): string {
  const open = /, (?:\.\.\.)?"/.exec(message);
  const suffix = '" is not valid JSON';
  const end = message.lastIndexOf(suffix);
  if (!open || end < open.index + open[0].length) return message;
  return message.slice(0, open.index) + message.slice(end + suffix.length);
}

/** Hide credential-shaped substrings and sensitive `name=value` pairs in free text. */
export function redactText(text: string): string {
  return text
    .replace(FENCED_JSON, (match, open: string, body: string, close: string) => {
      const redacted = redactJson(body);
      return redacted === null ? match : `${open}${redacted}${close}`;
    })
    .replace(PRIVATE_KEY, REDACTED)
    .replace(URL_IN_TEXT, displayUrl)
    .replace(BASIC_AUTH_FLAG, `$1${REDACTED}`)
    .replace(BEARER, `$1${REDACTED}`)
    .replace(TOKENS, REDACTED)
    .replace(ASSIGNED, (match, name: string, separator: string) =>
      isSensitiveName(name) ? `${name}${separator}${REDACTED}` : match)
    .replace(LABELLED, (match, name: string, separator: string, value: string) =>
      // Prose uses these labels too, so require something that reads as a value.
      isSensitiveName(name) && (/\d/.test(value) || value.length >= 12) ? `${name}${separator}${REDACTED}` : match);
}

/** `--header "Name: value"` and `-e NAME=value` carry the same maps on a command line. */
/**
 * `Name: value` or `NAME=value` with the value hidden, or null when it is neither.
 * The value takes the rest of the string, newlines included. Spaces are trimmed
 * outside the pattern: a `\s*` beside it backtracks polynomially.
 */
function hidePair(text: string, separator = /^([^:=]+[:=])([\s\S]+)$/): string | null {
  const pair = text.match(separator);
  if (!pair) return null;
  const value = pair[2].trimStart();
  return `${pair[1]}${pair[2].slice(0, pair[2].length - value.length)}${hide(value)}`;
}

function redactArgs(args: string[]): string[] {
  return sanitizeCommandArgs(args, REDACTED).map((arg, index) => {
    // `--flag=value`, including `--env=NAME=value` and the attached `-eNAME=value`.
    const inline = arg.match(/^(--[^=\s]+=|-e(?=[A-Za-z_]\w*=))(.*)$/s);
    if (inline) {
      const [, flag, rest] = inline;
      const pair = /^(?:--env=|--header=|-e)$/.test(flag) ? hidePair(rest) : null;
      if (pair !== null) return `${flag}${pair}`;
      if (isSensitiveName(flag.slice(0, -1))) return `${flag}${hide(rest)}`;
    }
    const previous = index > 0 ? args[index - 1] : "";
    const header = /^(?:-H|--header)$/.test(previous) ? hidePair(arg) : null;
    if (header !== null) return header;
    const assignment = /^(?:-e|--env)$/.test(previous) ? hidePair(arg, /^([^=]+=)([\s\S]+)$/) : null;
    if (assignment !== null) return assignment;
    // Wider than SENSITIVE_FLAG: any flag whose name reads as a credential.
    if (previous.startsWith("-") && !previous.includes("=") && isSensitiveName(previous) && !arg.startsWith("-")) {
      return hide(arg);
    }
    return redactText(arg);
  });
}

/** One item of an env or header list: `"NAME=value"` or `{ name, value }`. */
function redactEntry(item: unknown): unknown {
  if (typeof item === "string") return hidePair(item) ?? item;
  if (item === null || typeof item !== "object") return item;
  return Object.fromEntries(Object.entries(item as Record<string, unknown>).map(([key, child]) =>
    [key, (key === "value" || key === "default") && typeof child === "string" ? hide(child) : redactNode(child, key, false)]));
}

/** `key` is the property the value sits under; `hidden` is set inside an env or header map. */
function redactNode(value: unknown, key: string, hidden: boolean): unknown {
  const sensitive = hidden || isSensitiveName(key);
  if (typeof value === "string") return sensitive ? hide(value) : redactText(value);
  if (typeof value === "number") return hidden ? REDACTED : value;
  if (Array.isArray(value)) {
    if (SECRET_MAP.test(key)) return value.map((item) => redactEntry(item));
    if (!sensitive && value.every((item) => typeof item === "string")) return redactArgs(value as string[]);
    // Objects in a list start fresh: `env` as a list is not an env map.
    return value.map((item) => redactNode(item, item !== null && typeof item === "object" ? "" : key, hidden));
  }
  if (value === null || typeof value !== "object") return value;

  const object = value as Record<string, unknown>;
  const inMap = hidden || SECRET_MAP.test(key);
  const secretDefault =
    object.password === true || (typeof object.name === "string" && object.sensitive !== false);
  return Object.fromEntries(Object.entries(object).map(([childKey, child]) => {
    if (childKey === "default" && secretDefault && typeof child === "string") return [childKey, hide(child)];
    // A captured native file: redact by its own format.
    if (childKey === "content" && typeof child === "string" && typeof object.path === "string") {
      return [childKey, redactFileContent(object.path, child)];
    }
    // Codex's shell_environment_policy keeps its env map under `set`.
    const childMap = inMap || (key === "shell_environment_policy" && childKey === "set");
    return [childKey, redactNode(child, childKey, childMap)];
  }));
}

/** A copy of a parsed config value that is safe to print. */
export function redactForDisplay<T>(value: T): T {
  return redactNode(value, "", false) as T;
}

/** Redact one value found at a dotted field path, such as a diff delta's `env.NAME`. */
export function redactFieldForDisplay(path: string, value: unknown): unknown {
  const segments = path.split(/[.[\]]+/).filter(Boolean);
  const key = segments.pop() ?? "";
  // A lone argument has lost the flag before it, so only flag names are shown.
  if (segments.at(-1) === "args" && /^\d+$/.test(key) && typeof value === "string") {
    return value.startsWith("-") ? redactArgs([value])[0] : hide(value);
  }
  return redactNode(value, key, segments.some((segment) => SECRET_MAP.test(segment)));
}

function redactJson(content: string): string | null {
  const errors: ParseError[] = [];
  const tree = parseTree(content, errors, { allowTrailingComma: true });
  if (!tree || errors.length > 0) return null;
  const edits: Array<{ node: JsonNode; value: unknown }> = [];

  // Redact the parsed value with the same rules, then write back only the leaves that changed.
  const visit = (node: JsonNode, redacted: unknown): void => {
    if (node.type === "object") {
      const object = redacted as Record<string, unknown>;
      for (const property of node.children ?? []) {
        const [name, child] = property.children ?? [];
        if (child) visit(child, object[String(name.value)]);
      }
    } else if (node.type === "array") {
      (node.children ?? []).forEach((child, index) => visit(child, (redacted as unknown[])[index]));
    } else if (redacted !== node.value) {
      edits.push({ node, value: redacted });
    }
  };
  visit(tree, redactForDisplay(getNodeValue(tree)));

  let result = content;
  for (const { node, value } of edits.sort((a, b) => b.node.offset - a.node.offset)) {
    result = result.slice(0, node.offset) + JSON.stringify(value) + result.slice(node.offset + node.length);
  }
  // The second pass covers comments, which the tree does not hold.
  return redactText(result);
}

/**
 * A copy of a config or instruction file that is safe to print. A structured
 * file that cannot be parsed is withheld rather than guessed at.
 */
export function redactFileContent(path: string, content: string): string {
  const withheld = `(content hidden: ${path} could not be parsed, so it cannot be redacted)`;
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (content.trim() === "") return content;
  try {
    if (extension === "json" || extension === "jsonc") return redactJson(content) ?? withheld;
    if (extension === "toml") return stringifyToml(redactForDisplay(parseToml(content)));
    if (extension === "yaml" || extension === "yml") {
      return stringifyYaml(redactForDisplay(parseYaml(content)), { lineWidth: 0 });
    }
  } catch {
    return withheld;
  }
  return redactText(content);
}
