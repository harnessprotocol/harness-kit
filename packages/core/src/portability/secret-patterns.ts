/** What a credential looks like, by name and by value. */

export interface SecretSanitizationFinding {
  path: string;
  variable: string;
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
export const REFERENCE = { test: (value: string): boolean => SECRET_REFERENCE.test(value) || SCHEME_REFERENCE.test(value) };
export const CREDENTIAL_VALUE = /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bsk-[A-Za-z0-9_-]{16,}|\bAKIA[A-Z0-9]{16}\b|:\/\/[^\s/:]+:[^\s/@]+@|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b|\bxox[baprs]-[A-Za-z0-9-]{10,})/;
export const SENSITIVE_FLAG = /^--?(?:authorization|token|auth[-_]?token|api[-_]?key|access[-_]?token|access[-_]?key|client[-_]?secret|password|passwd|private[-_]?key|secret)$/i;
export const INLINE_SENSITIVE_FLAG = /^(--?(?:authorization|token|auth[-_]?token|api[-_]?key|access[-_]?token|access[-_]?key|client[-_]?secret|password|passwd|private[-_]?key|secret)=)(.+)$/i;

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
