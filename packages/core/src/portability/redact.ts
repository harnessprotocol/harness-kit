/**
 * Redaction for values that are about to be PRINTED. Command output lands in
 * terminals, CI logs and agent transcripts, so this errs on the side of hiding:
 * every literal in an env or header map is hidden, whatever its name.
 *
 * Display only. Never write redacted output to a file; use
 * sanitizeCapturedSecrets for content that is persisted.
 */
import { parseTree } from "jsonc-parser";
import type { Node as JsonNode, ParseError } from "jsonc-parser";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { sanitizeCommandArgs, sanitizeUrl, SENSITIVE_KEY } from "./secrets.js";

export const REDACTED = "<redacted>";

/** Maps whose every value is hidden. `env` as an ARRAY is harness.yaml's declaration list, not one of these. */
const SECRET_MAP = /^(?:env|environment|headers|http_headers)$/i;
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
const LABELLED = /(?<![A-Za-z0-9_-])([A-Za-z_][A-Za-z0-9_-]*)(["']?:[ \t]*["']?)([^\s"'`,;<>${}()[\]]{8,})/g;

/** Is there no literal here beyond env/secret references and an auth scheme word? */
function isReferenceOnly(value: string): boolean {
  return value.replace(REFERENCES, "").replace(/\b(?:Bearer|Basic|Token)\b/gi, "").trim() === "";
}

function hide(value: string): string {
  return isReferenceOnly(value) ? value : REDACTED;
}

function isSensitiveName(name: string): boolean {
  return SENSITIVE_KEY.test(name) && !ENV_VAR_NAME_KEY.test(name);
}

/** Hide credential-shaped substrings and sensitive `name=value` pairs in free text. */
export function redactText(text: string): string {
  return text
    .replace(PRIVATE_KEY, REDACTED)
    .replace(URL_IN_TEXT, (url) => sanitizeUrl(url, REDACTED))
    .replace(BEARER, `$1${REDACTED}`)
    .replace(TOKENS, REDACTED)
    .replace(ASSIGNED, (match, name: string, separator: string) =>
      isSensitiveName(name) ? `${name}${separator}${REDACTED}` : match)
    .replace(LABELLED, (match, name: string, separator: string, value: string) =>
      isSensitiveName(name) && /\d/.test(value) ? `${name}${separator}${REDACTED}` : match);
}

/** `--header "Name: value"` and `-e NAME=value` carry the same maps on a command line. */
function redactArgs(args: string[]): string[] {
  return sanitizeCommandArgs(args, REDACTED).map((arg, index) => {
    const previous = index > 0 ? args[index - 1] : "";
    // The value takes the rest of the string, newlines included. Spaces are trimmed
    // outside the pattern: a `\s*` beside it backtracks polynomially.
    const header = /^(?:-H|--header)$/.test(previous) ? arg.match(/^([^:=]+[:=])([\s\S]+)$/) : null;
    if (header) {
      const value = header[2].trimStart();
      return `${header[1]}${header[2].slice(0, header[2].length - value.length)}${hide(value)}`;
    }
    const assignment = /^(?:-e|--env)$/.test(previous) ? arg.match(/^([^=]+=)([\s\S]+)$/) : null;
    if (assignment) return `${assignment[1]}${hide(assignment[2])}`;
    // Wider than SENSITIVE_FLAG: any flag whose name reads as a credential.
    if (previous.startsWith("-") && !previous.includes("=") && isSensitiveName(previous) && !arg.startsWith("-")) {
      return hide(arg);
    }
    return redactText(arg);
  });
}

/** `key` is the property the value sits under; `hidden` is set inside an env or header map. */
function redactNode(value: unknown, key: string, hidden: boolean): unknown {
  const sensitive = hidden || isSensitiveName(key);
  if (typeof value === "string") return sensitive ? hide(value) : redactText(value);
  if (typeof value === "number") return hidden ? REDACTED : value;
  if (Array.isArray(value)) {
    if (!sensitive && value.every((item) => typeof item === "string")) return redactArgs(value as string[]);
    // Objects in a list start fresh: `env` as a list is not an env map.
    return value.map((item) => redactNode(item, item !== null && typeof item === "object" ? "" : key, hidden));
  }
  if (value === null || typeof value !== "object") return value;

  const object = value as Record<string, unknown>;
  const inMap = hidden || SECRET_MAP.test(key);
  const secretDefault = typeof object.name === "string" && object.sensitive !== false;
  return Object.fromEntries(Object.entries(object).map(([childKey, child]) => {
    if (childKey === "default" && secretDefault && typeof child === "string") return [childKey, hide(child)];
    // A captured native file: redact by its own format.
    if (childKey === "content" && typeof child === "string" && typeof object.path === "string") {
      return [childKey, redactFileContent(object.path, child)];
    }
    return [childKey, redactNode(child, childKey, inMap)];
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
  return redactNode(value, key, segments.some((segment) => SECRET_MAP.test(segment)));
}

function redactJson(content: string): string | null {
  const errors: ParseError[] = [];
  const tree = parseTree(content, errors, { allowTrailingComma: true });
  if (!tree || errors.length > 0) return null;
  const edits: Array<{ node: JsonNode; value: unknown }> = [];

  const visit = (node: JsonNode, key: string, hidden: boolean): void => {
    if (node.type === "object") {
      const inMap = hidden || SECRET_MAP.test(key);
      for (const property of node.children ?? []) {
        const [name, child] = property.children ?? [];
        if (child) visit(child, String(name.value), inMap);
      }
      return;
    }
    if (node.type === "array") {
      const items = node.children ?? [];
      if (!hidden && !isSensitiveName(key) && items.every((item) => item.type === "string")) {
        const redacted = redactArgs(items.map((item) => item.value as string));
        items.forEach((item, index) => {
          if (redacted[index] !== item.value) edits.push({ node: item, value: redacted[index] });
        });
        return;
      }
      for (const item of items) visit(item, item.type === "object" ? "" : key, hidden);
      return;
    }
    const redacted = redactNode(node.value, key, hidden);
    if (redacted !== node.value) edits.push({ node, value: redacted });
  };
  visit(tree, "", false);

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
