import { isRecord } from "../utils/is-record.js";
import { isSecretReference, isSensitiveQueryParam, looksLikeSecret, type SecretSanitizationFinding } from "./secret-patterns.js";

/** Credential shapes, matched inside any token. */
export const CREDENTIAL_SHAPES = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/g,
  /\bwhsec_[A-Za-z0-9]{16,}/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{35}\b/g,
  /\bya29\.[A-Za-z0-9_-]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
];
export const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
/** Webhook URLs whose secret is a path segment: [host+path prefix, secret segment index after it]. */
const WEBHOOK_PATHS: Array<RegExp> = [
  /^(https?:\/\/hooks\.slack\.com\/services\/[^/]+\/[^/]+\/)([^/?#\s]+)/i,
  /^(https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/[^/]+\/)([^/?#\s]+)/i,
  /^(https?:\/\/api\.telegram\.org\/bot)([^/?#\s]+)/i,
];

/** Final words that make a name (env key, flag, header, query param) a credential. */
const SENSITIVE_LAST_WORDS = new Set([
  "token", "secret", "secrets", "password", "passwords", "passwd", "pwd", "apikey", "key", "keys",
  "pat", "pass", "passphrase", "auth", "authorization", "credential", "credentials", "cookie", "signature", "sig", "bearer",
]);

/** Replace credentials in prose with `<secret>`. Only values that look like one on their own, so that examples stay readable. */
export function maskProse(text: string): string {
  let out = text.replace(PRIVATE_KEY_BLOCK, MASK).replace(/(:\/\/[^\s/:@]*:)([^\s/@]+)@/g, (whole, before: string, password: string) =>
    isSecretReference(password) || password === MASK ? whole : `${before}${MASK}@`);
  out = out.replace(/\b(Bearer\s+)([A-Za-z0-9._~+/=-]{8,})/g, (whole, before: string, value: string) =>
    credentialLike(value) ? `${before}${MASK}` : whole);
  out = out.replace(/(?<![A-Za-z0-9_-])([A-Za-z_][A-Za-z0-9_-]*)(=["']?)([A-Za-z0-9+_-][A-Za-z0-9+/=._~-]{15,})/g,
    (whole, name: string, sign: string, value: string) =>
      sensitiveName(name) && credentialLike(value) && !/^your/i.test(value) ? `${name}${sign}${MASK}` : whole);
  for (const shape of CREDENTIAL_SHAPES) out = out.replace(shape, MASK);
  return out;
}

const MASK = "<secret>";

/**
 * Does a script or config file hold a credential? Stricter than prose: short
 * values count, and so do flags, labels and URL parameters. A value with `$` is
 * left alone, because scripts pass variables that way.
 */
export function fileHoldsSecret(text: string): boolean {
  if (maskProse(text) !== text) return true;
  const literal = (value: string): boolean => credentialLike(value) && !/[$<(]/.test(value);
  const pairs: Array<[RegExp, (name: string) => boolean]> = [
    [/(?<![A-Za-z0-9_-])([A-Za-z_][A-Za-z0-9_-]*)["']?[ \t]*[:=][ \t]*["']?([^\s"'`,;)}\]]+)/g, sensitiveName],
    [/(?<![A-Za-z0-9_-])(--?[A-Za-z][A-Za-z0-9-]*)[ \t]+["']?([^\s"'`]+)/g, sensitiveName],
    [/[?&]([^=&#?\s]+)=([^&#\s"'`]+)/g, isSensitiveQueryParam],
  ];
  return pairs.some(([pattern, sensitive]) =>
    [...text.matchAll(pattern)].some((match) => sensitive(match[1]) && literal(match[2])));
}

/** Split a name into lowercase words at punctuation and camelCase boundaries. */
function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

/**
 * A name is sensitive when its LAST word is a credential word: GITHUB_TOKEN,
 * X-API-Key, --db-password, clientSecret. Judged by the last word so the
 * names that only mention one are left alone: MAX_TOKENS, tokenizer,
 * --key-file, --auth-provider, --token-url.
 */
function sensitiveName(name: string): boolean {
  const all = words(name);
  return all.length > 0 && SENSITIVE_LAST_WORDS.has(all[all.length - 1]);
}

/** Looks like secret material rather than a word: long, no spaces, letters and digits. */
export function credentialLike(value: string): boolean {
  return value.length >= 8 && !/\s/.test(value) && /[0-9]/.test(value) && /[A-Za-z]/.test(value);
}

const FLAG = /^--?[A-Za-z][A-Za-z0-9-]*$/;
const INLINE_FLAG = /^(--?[A-Za-z][A-Za-z0-9-]*)=(.*)$/s;
const KEY_ASSIGN = /^([A-Za-z_][A-Za-z0-9_.-]*)=(.*)$/s;
/** A flag whose next argument is a credential: `--github-token`, but not `--no-auth`. */
function secretFlag(text: string): boolean {
  return FLAG.test(text) && sensitiveName(text) && !/^--(?:no|skip|disable|without)-/.test(text);
}
const HEADER_NAME = /^([A-Za-z][A-Za-z0-9-]*):$/;
const AUTH_SCHEMES = new Set(["basic", "bearer", "token", "digest"]);
const OPEN_QUOTE = /^['"`]/;

export interface ScrubberOptions {
  /** The variable for a secret at this field path. */
  name: (path: string[]) => string;
  /**
   * The values are commands and settings, not prose: whatever follows a
   * credential header or `Bearer` is the credential, even a plain word.
   */
  commands?: boolean;
}

/** Replaces credentials inside strings with `${NAME}`, keeping the text around them. */
export class Scrubber {
  readonly findings: SecretSanitizationFinding[] = [];

  constructor(private readonly options: ScrubberOptions) {}

  private ref(path: string[], hint?: string): string {
    const parts = hint === undefined ? path : [...path, hint];
    const variable = this.options.name(parts);
    this.findings.push({ path: parts.join("."), variable });
    return `\${${variable}}`;
  }

  /** The whole value is a reference, a command's output or a wildcard: nothing to hide. */
  private kept(value: string): boolean {
    return value.length === 0 || value === "*" || value.startsWith("$(") || isSecretReference(value) || /^\$\{HARNESS_[A-Za-z0-9_]+\}$/.test(value);
  }

  private shapes(text: string, path: string[]): string {
    let out = text.replace(PRIVATE_KEY_BLOCK, () => this.ref(path, "private_key"));
    for (const shape of CREDENTIAL_SHAPES) out = out.replace(shape, () => this.ref(path));
    return out;
  }

  private url(url: string, path: string[]): string {
    for (const webhook of WEBHOOK_PATHS) {
      const match = url.match(webhook);
      if (match && !this.kept(match[2])) url = `${match[1]}${this.ref(path, "webhook")}${url.slice(match[0].length)}`;
    }
    // Userinfo: a password after `:` always; a bare user only when it is
    // itself a credential (`https://ghp_…@host`), never `git@` or `alice@`.
    let out = url.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/\s?#]*)@/i, (whole, scheme: string, info: string) => {
      const colon = info.indexOf(":");
      if (colon !== -1) {
        const password = info.slice(colon + 1);
        return this.kept(password) || password.length === 0
          ? whole
          : `${scheme}${info.slice(0, colon)}:${this.ref(path, "password")}@`;
      }
      return this.kept(info) || !(info.length >= 20 && credentialLike(info)) && this.shapes(info, path) === info
        ? whole
        : `${scheme}${this.ref(path, "userinfo")}@`;
    });
    out = out.replace(/([?#&])([^=&#?]+)=([^&#]*)/g, (whole, sep: string, name: string, raw: string) => {
      let decoded = raw;
      try {
        decoded = decodeURIComponent(raw);
      } catch {
        // Malformed escapes: judge the raw text.
      }
      if (this.kept(decoded)) return whole;
      if (isSensitiveQueryParam(name) || sensitiveName(name) || looksLikeSecret(name, decoded)) {
        return `${sep}${name}=${this.ref(path, name)}`;
      }
      return whole;
    });
    return out;
  }

  /** One whitespace-free piece of text, without surrounding quotes or punctuation. */
  private core(core: string, path: string[]): string {
    if (this.kept(core)) return core;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(core)) return this.shapes(this.url(core, path), path);
    const inline = core.match(INLINE_FLAG);
    if (inline) {
      if (sensitiveName(inline[1])) return this.kept(inline[2]) ? core : `${inline[1]}=${this.ref(path, inline[1])}`;
      return `${inline[1]}=${this.core(inline[2], path)}`;
    }
    const assign = core.match(KEY_ASSIGN);
    if (assign) {
      if (sensitiveName(assign[1])) {
        return assign[2].length === 0 || this.kept(assign[2]) ? core : `${assign[1]}=${this.ref(path, assign[1])}`;
      }
      return `${assign[1]}=${this.core(assign[2], path)}`;
    }
    // A reference glued to other text: judge the rest on its own.
    if (core.includes("${")) {
      return core
        .split(/(\$\{[A-Za-z_][A-Za-z0-9_]*\})/)
        .map((part) => (part.startsWith("${") || part.length === 0 ? part : credentialLike(part) ? this.ref(path) : this.shapes(part, path)))
        .join("");
    }
    return this.shapes(core, path);
  }

  private text(value: string, path: string[]): string {
    if (this.kept(value.trim())) return value;
    const trimmed = value.trim();
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try {
        const inner = JSON.parse(trimmed) as unknown;
        const cleaned = this.walk(inner, path);
        return JSON.stringify(cleaned) === JSON.stringify(inner) ? value : JSON.stringify(cleaned);
      } catch {
        // Not JSON after all.
      }
    }
    const pieces = value.replace(PRIVATE_KEY_BLOCK, () => this.ref(path, "private_key")).split(/(\s+)/);
    // What the previous tokens said the next one is: a header's value, or
    // the rest of a quoted secret.
    let expect: "header" | "credential" | null = null;
    let closing: string | null = null;
    for (let i = 0; i < pieces.length; i += 1) {
      const piece = pieces[i];
      if (piece.length === 0 || /^\s+$/.test(piece)) continue;
      if (closing !== null) {
        // Inside a quoted secret: replace up to and including the closing quote.
        const end = piece.indexOf(closing);
        pieces[i] = end === -1 ? "" : piece.slice(end);
        if (end !== -1) closing = null;
        pieces[i - 1] = "";
        continue;
      }
      const lead = piece.match(/^['"`(<[]*/)![0];
      const trail = piece.slice(lead.length).match(/['"`)>\],;.!?]*$/)![0];
      const body = piece.slice(lead.length, piece.length - trail.length);

      if (expect !== null) {
        const current = expect;
        expect = null;
        if (current === "header" && AUTH_SCHEMES.has(body.toLowerCase())) {
          expect = "credential";
          continue;
        }
        if (!body.startsWith("-") && (this.options.commands ? body.length > 0 : credentialLike(body)) && !this.kept(body)) {
          pieces[i] = `${lead}${this.ref(path, current)}${trail}`;
          continue;
        }
      }
      const header = body.match(HEADER_NAME);
      if (header && (sensitiveName(header[1]) || /^(?:proxy-)?authorization$/i.test(header[1]))) {
        expect = "header";
        continue;
      }
      if (/^bearer$/i.test(body) || (trail === "" && secretFlag(body))) {
        expect = "credential";
        continue;
      }
      // `KEY="a quoted secret with spaces"`: the value runs to its closing quote.
      const assign = body.match(KEY_ASSIGN) ?? `${body}${trail}`.match(KEY_ASSIGN);
      if (assign && sensitiveName(assign[1]) && OPEN_QUOTE.test(assign[2])) {
        const quote = assign[2][0];
        const rest = `${body}${trail}`.slice(assign[1].length + 2);
        const closes = rest.indexOf(quote);
        if (closes !== -1 && this.kept(rest.slice(0, closes))) continue;
        pieces[i] = `${lead}${assign[1]}=${quote}${this.ref(path, assign[1])}${closes === -1 ? "" : rest.slice(closes)}`;
        if (closes === -1) closing = quote;
        continue;
      }
      // `--header=X-Api-Key:` followed by its value.
      const inlineHeader = body.match(/^--?[A-Za-z][A-Za-z0-9-]*=([A-Za-z][A-Za-z0-9-]*):$/);
      if (inlineHeader && sensitiveName(inlineHeader[1])) {
        expect = "header";
        continue;
      }
      pieces[i] = `${lead}${this.core(body, path)}${trail}`;
    }
    return pieces.join("");
  }

  walk(value: unknown, path: string[] = []): unknown {
    if (typeof value === "string") return this.text(value, path);
    if (Array.isArray(value)) {
      return value.map((item, index) => {
        const itemPath = [...path, String(index)];
        const previous = index > 0 ? value[index - 1] : undefined;
        if (
          typeof item === "string" &&
          typeof previous === "string" &&
          secretFlag(previous) &&
          !item.startsWith("-") &&
          !this.kept(item)
        ) {
          return this.ref(itemPath);
        }
        return this.walk(item, itemPath);
      });
    }
    if (isRecord(value)) {
      return Object.fromEntries(
        Object.entries(value).map(([key, child]) => [key, sensitiveName(key) ? this.secretValue(child, [...path, key]) : this.walk(child, [...path, key])]),
      );
    }
    return value;
  }

  /** Everything under a sensitive key: strings, numbers and lists of them. */
  private secretValue(value: unknown, path: string[]): unknown {
    if (typeof value === "string") return this.kept(value) ? value : this.ref(path);
    if (typeof value === "number" || typeof value === "bigint") return this.ref(path);
    if (Array.isArray(value)) return value.map((item, index) => this.secretValue(item, [...path, String(index)]));
    return this.walk(value, path);
  }
}
