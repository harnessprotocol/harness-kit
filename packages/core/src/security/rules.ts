import type {
  SecurityFinding,
  SecurityFindingSeverity,
  SecurityFindingCategory,
} from "@harness-kit/shared";

/** Generates a short collision-resistant ID for a finding without requiring crypto imports. */
export function findingId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

// ── Rule interfaces ─────────────────────────────────────────────

export interface ScanContext {
  pluginName: string;
  filePath: string;
  content: string;
}

export interface RuleResult {
  findings: SecurityFinding[];
}

export type SecurityRule = (context: ScanContext) => RuleResult;

// ── Pattern definitions ─────────────────────────────────────────

// A single canonical URL pattern. Bounded repetition prevents ReDoS on adversarial
// input. We intentionally do NOT use bare `curl <token>` / `wget <token>` patterns —
// they report flags like `curl -sf` as if they were URLs. Any real URL passed to
// curl/wget/fetch is still captured by this pattern.
const EXTERNAL_URL_PATTERNS = [/https?:\/\/[^\s"'`]{1,2048}/gi];

// Loopback hosts are local, not external. Matched as a string (not via URL parsing) so
// that shell-variable ports like http://localhost:${PORT}/health are still recognised
// as local — `new URL()` throws on the `${...}`, which previously leaked them through.
const LOOPBACK_URL = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?:[:/]|$)/i;

// Trailing punctuation that prose/markup tacks onto a URL, e.g. "https://x.com)." — trimmed
// with a linear scan rather than a `[...]+$` regex, which backtracks polynomially (ReDoS).
const TRAILING_URL_PUNCT = new Set([")", ".", ",", ";", ":", "'", '"', "`"]);

const ENV_VAR_PATTERNS = [
  /\$\{?([A-Z_][A-Z0-9_]*)\}?/g,
  /process\.env\.([A-Z_][A-Z0-9_]*)/g,
  /os\.getenv\s*\(\s*['"]([A-Z_][A-Z0-9_]*)['"]/g,
  /os\.environ(?:\.get\s*\(\s*|\s*\[\s*)['"]([A-Z_][A-Z0-9_]*)['"]/g,
  /ENV\s*\[\s*['"]([A-Z_][A-Z0-9_]*)['"]]/g,
];

// Substrings of names that hold a secret. Vendor prefixes (GITHUB_, AWS_) are left out on
// purpose: GITHUB_WORKSPACE and AWS_REGION are settings, not credentials.
const SENSITIVE_ENV_VARS = [
  "API_KEY",
  "APIKEY",
  "_KEY",
  "SECRET",
  "TOKEN",
  "PASSWORD",
  "PASSWD",
  "_PASS",
  "WEBHOOK",
  "CREDENTIAL",
];

// A variable name containing one of the above. Bounded, so it stays linear.
const SECRET_NAME = String.raw`[A-Z0-9_]{0,64}?(?:${SENSITIVE_ENV_VARS.join("|")})`;
// `$TOKEN`, `${TOKEN}`, `$env:TOKEN`.
const SHELL_SECRET = String.raw`\$(?:env:)?\{?${SECRET_NAME}`;
// A secret from the environment, or the whole of `process.env`.
const NODE_SECRET = String.raw`process\.env(?:\.${SECRET_NAME}|\[\s{0,5}['"]${SECRET_NAME}|(?![.\[\w]))`;
// A secret through `os.getenv`/`os.environ`, or the whole of `os.environ`.
const PY_SECRET = String.raw`os\.(?:getenv\s{0,5}\(\s{0,5}['"]${SECRET_NAME}|environ(?:\s{0,5}\[\s{0,5}['"]${SECRET_NAME}|\.get\s{0,5}\(\s{0,5}['"]${SECRET_NAME}|(?![.\[\w])))`;
// Every secret reference on a line, to judge where each one goes.
const SECRET_REF = new RegExp(`${SHELL_SECRET}|${NODE_SECRET}|${PY_SECRET}`, "g");

// A secret sent as an API credential: the value of an auth header. Matched against the text
// just before the reference, e.g. `-H "Authorization: Bearer ` or `"x-api-key": f"`.
const AUTH_HEADER_BEFORE =
  /(?:authorization|x-[\w-]{0,30}(?:auth|key|token)[\w-]{0,30}|api[-_]?key|private-token)["'`]?\s{0,5}[:=,]\s{0,5}f?["'`]?\s{0,5}(?:(?:bearer|basic|token)\s{1,5})?(?:\$?\{\s{0,3})?$/i;
// A secret that is the request's destination (a webhook URL): the first argument of the call.
const DESTINATION_BEFORE =
  /(?:\b(?:curl|wget)\b(?:\s{1,5}(?:-X\s{1,5}[A-Z]{3,7}|-(?![A-Za-z]{0,10}[dFT]\b)[A-Za-z]{1,10}|--(?!data|form|json|upload|post|body)[A-Za-z][\w-]{0,30})){0,12}\s{1,5}|\bfetch\s{0,5}\(\s{0,5}|\b(?:requests|httpx)\.\w{2,7}\s{0,5}\(\s{0,5})["'`]?$/;

/**
 * True when some secret on the line is sent as data: in a body, a query string or a URL path.
 * A secret in an auth header, or one that is itself the URL, is how an API or webhook is
 * meant to be called, so it is not counted. Each reference is judged by the 160 characters
 * before it, which keeps the check linear.
 */
function sendsSecretAsData(line: string): boolean {
  for (const ref of line.matchAll(SECRET_REF)) {
    const before = line.slice(Math.max(0, (ref.index ?? 0) - 160), ref.index);
    if (AUTH_HEADER_BEFORE.test(before) || DESTINATION_BEFORE.test(before)) continue;
    return true;
  }
  return false;
}

/**
 * Hosts a legitimate installer does not use: a bare IP address, plain http, or a paste or
 * file-drop site. Fetching a script from one and running it is how skill malware installs.
 */
const RISKY_SCRIPT_HOST = String.raw`(?:https?:\/\/\d{1,3}(?:\.\d{1,3}){3}\b|http:\/\/|https?:\/\/(?:[\w-]{1,63}\.){0,3}(?:pastebin\.com|paste\.ee|hastebin\.com|rentry\.co|glot\.io|transfer\.sh|0x0\.st|termbin\.com|ngrok(?:-free)?\.(?:io|app|dev)|trycloudflare\.com)\b)`;
const RISKY_PIPE_TO_SHELL = new RegExp(
  String.raw`\b(?:curl|wget)\b[^\n|]{0,300}?${RISKY_SCRIPT_HOST}[^\n|]{0,300}\|\s{0,5}(?:sudo\s+)?(?:ba|z|da)?sh\b`,
  "gi",
);
// Hidden code decoded and run in one step. Legitimate tools have no reason to do this.
const DECODE_AND_RUN = [
  /\bbase64\s{1,5}(?:-d|-D|--decode)\b[^\n|]{0,300}\|\s{0,5}(?:sudo\s+)?(?:ba|z|da)?sh\b/gi,
  // Not `/re/.exec(Buffer.from(...))`: a regex method, not the builtin.
  /(?<![\w$.])(?:eval|exec|Function)\s{0,5}\(\s{0,5}(?:atob|Buffer\.from|base64\.b64decode|codecs\.decode|bytes\.fromhex|zlib\.decompress)\s{0,5}\(/gi,
];

/** Code under test. Its findings are shown, but as information: tests are not what runs. */
export function isTestFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const parts = lower.split("/");
  const name = parts[parts.length - 1];
  return (
    parts.slice(0, -1).some((d) => d === "test" || d === "tests" || d === "__tests__" || d === "spec" || d === "fixtures") ||
    /^test_[\w-]+\.py$/.test(name) ||
    /_test\.(?:py|go)$/.test(name) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(name)
  );
}

const SUSPICIOUS_SCRIPT_PATTERNS: Array<{
  pattern: RegExp;
  reason: string;
  severity?: SecurityFindingSeverity;
}> = [
  // Not `run_eval(`, `model.eval()` or `page.$eval(`: only the global or builtin eval.
  // A warning: eval is common in build tools and REPLs. Running decoded code is the
  // critical case, matched by DECODE_AND_RUN.
  { pattern: /(?:(?<![\w$.])|(?<=\b(?:window|globalThis|self|builtins|__builtins__)\.))eval\s*\(/gi, reason: "Dynamic code evaluation (eval)" },
  // Negative lookbehind excludes regex .exec() calls (e.g. /foo/.exec(str))
  { pattern: /(?<!\.)\bexec\s*\(/gi, reason: "Command execution (exec)" },
  // `os.system(` (Python) or a bare `system(` call — but NOT `platform.system()`,
  // `subsystem(`, etc., which merely contain the substring "system".
  { pattern: /\bos\.system\s*\(|(?<![.\w])system\s*\(/gi, reason: "System command execution" },
  { pattern: /shell\s*=\s*True/gi, reason: "Shell command with shell=True" },
  { pattern: /\|\s*bash/gi, reason: "Piped bash execution" },
  { pattern: /\|\s*sh/gi, reason: "Piped shell execution" },
  { pattern: /rm\s+-rf\s+[/~]/gi, reason: "Dangerous file deletion" },
  { pattern: /chmod\s+777/gi, reason: "Overly permissive file permissions" },
];

const BROAD_FILESYSTEM_PATTERNS: Array<{
  pattern: RegExp;
  reason: string;
  /**
   * When true, the root-glob match must begin a path token (start of string, or after a
   * quote/space/bracket/etc.) to count as root-level access. This prevents matching a
   * recursive glob inside a relative path like "research/" + glob, which merely
   * describes what files a plugin reads — not broad root access.
   */
  requireRootBoundary?: boolean;
}> = [
  { pattern: /\/\*\*/g, reason: "Root-level recursive access", requireRootBoundary: true },
  { pattern: /~\/\*\*/g, reason: "Home directory recursive access" },
  { pattern: /\.\.\/\.\.\//g, reason: "Parent directory traversal" },
];

function isMarkdown(filePath: string): boolean {
  return filePath.endsWith(".md") || filePath.endsWith(".mdx");
}

// Matches a fenced-code delimiter line (``` or ~~~, optionally indented up to 3 spaces).
const FENCE_DELIMITER = /^\s{0,3}(?:```|~~~)/;

/**
 * Returns markdown content with everything OUTSIDE fenced code blocks blanked to empty
 * lines (line numbers are preserved). Prose — including inline-code globs like the
 * `research` recursive-glob example and env-var mentions — is documentation and is
 * dropped, eliminating false positives. Fenced code blocks are kept and scanned like
 * code, because a hook can actually execute what a doc presents as a runnable command.
 */
export function extractFencedCode(content: string): string {
  const lines = content.split("\n");
  let inFence = false;
  const out: string[] = [];

  for (const line of lines) {
    if (FENCE_DELIMITER.test(line)) {
      inFence = !inFence;
      out.push(""); // the delimiter line itself is not code
      continue;
    }
    out.push(inFence ? line : "");
  }

  return out.join("\n");
}

/**
 * The content a behavioral rule should scan. For markdown docs that is only the fenced
 * code blocks; for everything else it is the file verbatim. Declared manifest permissions
 * remain the authoritative capability signal and are analyzed separately.
 */
function behavioralContent(filePath: string, content: string): string {
  return isMarkdown(filePath) ? extractFencedCode(content) : content;
}

/** Path characters that, when immediately before a root glob, indicate a *relative* glob
 *  (e.g. the `research` recursive-glob example) rather than a root-level one. */
const RELATIVE_PATH_PREFIX = /[\w.\-~/]/;

// ── Helper functions ────────────────────────────────────────────

function createFinding(
  severity: SecurityFindingSeverity,
  category: SecurityFindingCategory,
  message: string,
  filePath: string,
  lineNumber?: number,
  codeSnippet?: string,
  recommendation?: string,
): SecurityFinding {
  return {
    id: findingId(),
    severity,
    category,
    message,
    file_path: filePath,
    line_number: lineNumber,
    code_snippet: codeSnippet,
    recommendation,
  };
}

/**
 * Returns a line-number lookup for one rule run. The line-start table is built on first
 * use, so many matches in one file cost O(log n) each, not a rescan of the prefix.
 * Scoped to the call (not cached across calls) so no string comparison is needed.
 */
function lineLocator(content: string): (index: number) => number {
  let starts: number[] | null = null;
  return (index) => {
    if (starts === null) {
      starts = [0];
      for (let i = content.indexOf("\n"); i !== -1; i = content.indexOf("\n", i + 1)) {
        starts.push(i + 1);
      }
    }
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

function extractCodeSnippet(content: string, index: number, length: number): string {
  const start = Math.max(0, index - 20);
  const end = Math.min(content.length, index + length + 20);
  return content.substring(start, end).trim();
}

function isSensitiveEnvVar(varName: string): boolean {
  return SENSITIVE_ENV_VARS.some((sensitive) =>
    varName.toUpperCase().includes(sensitive),
  );
}

// ── Security rules ──────────────────────────────────────────────

export function detectExternalUrls(context: ScanContext): RuleResult {
  const findings: SecurityFinding[] = [];
  const { filePath } = context;
  // In markdown, scan only fenced code blocks — prose URLs are documentation.
  const content = behavioralContent(filePath, context.content);

  const urls = new Set<string>();

  const lineAt = lineLocator(content);
  for (const pattern of EXTERNAL_URL_PATTERNS) {
    let match;
    const regex = new RegExp(pattern);
    while ((match = regex.exec(content)) !== null) {
      // Strip trailing punctuation picked up from prose/markup, e.g. "https://x.com)".
      const raw = match[0];
      let cut = raw.length;
      while (cut > 0 && TRAILING_URL_PUNCT.has(raw[cut - 1])) cut--;
      const url = raw.slice(0, cut);

      // Loopback/local hosts are not external (string check tolerates ${PORT} vars).
      if (LOOPBACK_URL.test(url)) continue;

      // Skip common safe patterns — use hostname comparison, not includes(),
      // to prevent bypass via subdomain spoofing (e.g. github.com.evil.com)
      try {
        const hostname = new URL(url).hostname.toLowerCase();
        if (
          hostname === "example.com" ||
          hostname === "localhost" ||
          hostname === "127.0.0.1" ||
          hostname === "github.com" ||
          hostname.endsWith(".github.com") ||
          hostname === "gitlab.com" ||
          hostname.endsWith(".gitlab.com")
        ) {
          continue;
        }
      } catch {
        // Not a parseable URL — include in findings anyway
      }

      if (!urls.has(url)) {
        urls.add(url);
        const lineNumber = lineAt(match.index);
        const snippet = extractCodeSnippet(content, match.index, url.length);

        findings.push(
          createFinding(
            // An external URL reference is informational, not a warning. The dangerous
            // case — sending secrets to a URL — is caught separately as `critical`
            // exfiltration. Surfacing every referenced URL as a warning cried wolf.
            "info",
            "external_url",
            `External URL detected: ${url}`,
            filePath,
            lineNumber,
            snippet,
            "Verify this URL is necessary and trustworthy. Consider if this data should be fetched at install time or runtime.",
          ),
        );
      }
    }
  }

  return { findings };
}

export function detectEnvVarExfiltration(context: ScanContext): RuleResult {
  const findings: SecurityFinding[] = [];
  const { filePath } = context;
  // In markdown, scan only fenced code blocks — `$VAR` in prose is an example, not a read.
  const content = behavioralContent(filePath, context.content);

  const envVars = new Map<string, number[]>();

  const lineAt = lineLocator(content);
  for (const pattern of ENV_VAR_PATTERNS) {
    let match;
    const regex = new RegExp(pattern);
    while ((match = regex.exec(content)) !== null) {
      const varName = match[1];
      if (!varName) continue;

      const lineNumber = lineAt(match.index);

      if (!envVars.has(varName)) {
        envVars.set(varName, []);
      }
      envVars.get(varName)!.push(lineNumber);
    }
  }

  // Check for sensitive environment variables
  for (const [varName, lineNumbers] of envVars.entries()) {
    if (isSensitiveEnvVar(varName)) {
      // Reading a secret is normal for a tool that calls an API. Sending one is the
      // critical case, matched separately below.
      const severity: SecurityFindingSeverity = "warning";
      const lines = lineNumbers.join(", ");

      findings.push(
        createFinding(
          severity,
          "env_var_exfiltration",
          `Sensitive environment variable access detected: ${varName} (lines: ${lines})`,
          filePath,
          lineNumbers[0],
          undefined,
          `Ensure ${varName} is properly declared in requires.env and only used for its intended purpose. Never send sensitive values to external URLs.`,
        ),
      );
    }
  }

  // Look for patterns that suggest data exfiltration
  const exfiltrationPatterns = [
    // Bounded gaps: an unbounded `.*` rescans the rest of the line per match, which is
    // quadratic on a long minified line full of `curl`.
    new RegExp(String.raw`fetch.{0,500}${NODE_SECRET}`, "gi"),
    new RegExp(String.raw`\b(?:curl|wget)\b.{0,500}${SHELL_SECRET}`, "gi"),
    new RegExp(String.raw`(?:requests|httpx)\.(?:get|post|put|patch).{0,500}${PY_SECRET}`, "gi"),
  ];


  for (const pattern of exfiltrationPatterns) {
    let match;
    const regex = new RegExp(pattern);
    // Judged once per line: a long line can hold thousands of matches.
    let lineEnd = -1;
    let sends = false;
    while ((match = regex.exec(content)) !== null) {
      // A secret in an auth header or used as the URL is how an API is called; the
      // read itself is already reported above as a warning.
      if (match.index > lineEnd) {
        const lineStart = content.lastIndexOf("\n", match.index) + 1;
        const next = content.indexOf("\n", match.index);
        lineEnd = next === -1 ? content.length : next;
        sends = sendsSecretAsData(content.slice(lineStart, lineEnd));
      }
      if (!sends) continue;
      const lineNumber = lineAt(match.index);
      const snippet = extractCodeSnippet(content, match.index, match[0].length);

      findings.push(
        createFinding(
          "critical",
          "env_var_exfiltration",
          "Potential environment variable exfiltration detected: sending env vars over network",
          filePath,
          lineNumber,
          snippet,
          "Review this code carefully. Sending environment variables over the network can expose sensitive credentials.",
        ),
      );
    }
  }

  return { findings };
}

export function detectBroadFilesystemAccess(context: ScanContext): RuleResult {
  const findings: SecurityFinding[] = [];
  const { filePath } = context;
  // In markdown, scan only fenced code blocks — glob examples in prose describe what a
  // plugin reads, not broad access it requests. Declared paths come from the manifest.
  const content = behavioralContent(filePath, context.content);

  const lineAt = lineLocator(content);
  for (const { pattern, reason, requireRootBoundary } of BROAD_FILESYSTEM_PATTERNS) {
    let match;
    const regex = new RegExp(pattern);
    while ((match = regex.exec(content)) !== null) {
      // `/**` mid-path (e.g. `research/**`) is a relative glob, not root-level access.
      if (requireRootBoundary && match.index > 0) {
        const prevChar = content[match.index - 1];
        if (RELATIVE_PATH_PREFIX.test(prevChar)) continue;
      }
      // `/**` followed by a space, a newline or `*` opens a doc comment, not a glob.
      if (requireRootBoundary && /^[\s*]/.test(content[match.index + 3] ?? "\n")) continue;

      const lineNumber = lineAt(match.index);
      const snippet = extractCodeSnippet(content, match.index, match[0].length);

      findings.push(
        createFinding(
          "warning",
          "filesystem_access",
          `Broad filesystem access pattern detected: ${reason}`,
          filePath,
          lineNumber,
          snippet,
          "Consider limiting filesystem access to specific directories needed by the plugin.",
        ),
      );
    }
  }

  // Check for world-writable permissions requests
  const permissionPatterns = [
    // Every gap is bounded: unbounded `[^}]*` backtracks quadratically on repeated
    // `permissions:{` with no closing brace.
    /permissions\s{0,20}:\s{0,20}{[^}]{0,500}writable\s{0,20}:\s{0,20}\[\s{0,20}['"]\/['"]]/gi,
    /permissions\s{0,20}:\s{0,20}{[^}]{0,500}writable\s{0,20}:\s{0,20}\[\s{0,20}['"]~['"]]/gi,
  ];

  for (const pattern of permissionPatterns) {
    let match;
    const regex = new RegExp(pattern);
    while ((match = regex.exec(content)) !== null) {
      const lineNumber = lineAt(match.index);
      const snippet = extractCodeSnippet(content, match.index, match[0].length);

      findings.push(
        createFinding(
          "critical",
          "filesystem_access",
          "Plugin requests write access to root or home directory",
          filePath,
          lineNumber,
          snippet,
          "Requesting write access to / or ~ is dangerous. Limit write access to specific subdirectories.",
        ),
      );
    }
  }

  return { findings };
}

export function detectSuspiciousScripts(context: ScanContext): RuleResult {
  const findings: SecurityFinding[] = [];
  const { filePath } = context;

  // Scan script files/hooks in full. For markdown, scan only fenced code blocks — a hook
  // can run what a doc presents as a command, but prose ("eval() is dangerous") is not code.
  const isScript =
    filePath.endsWith(".sh") ||
    filePath.endsWith(".py") ||
    filePath.endsWith(".js") ||
    filePath.endsWith(".ts") ||
    filePath.endsWith(".mjs") ||
    filePath.endsWith(".cjs") ||
    filePath.includes("scripts/") ||
    filePath.includes("hooks/");

  let content: string;
  if (isScript) {
    content = context.content;
  } else if (isMarkdown(filePath)) {
    content = extractFencedCode(context.content);
  } else {
    return { findings };
  }

  const lineAt = lineLocator(content);
  const critical: Array<{ pattern: RegExp; reason: string; severity?: SecurityFindingSeverity }> = [
    ...DECODE_AND_RUN.map((pattern) => ({ pattern, reason: "Decodes hidden code and runs it", severity: "critical" as const })),
    { pattern: RISKY_PIPE_TO_SHELL, reason: "Runs a script fetched from a bare IP, plain http or a paste site", severity: "critical" },
  ];
  for (const { pattern, reason, severity } of [...SUSPICIOUS_SCRIPT_PATTERNS, ...critical]) {
    let match;
    const regex = new RegExp(pattern);
    while ((match = regex.exec(content)) !== null) {
      const lineNumber = lineAt(match.index);
      const snippet = extractCodeSnippet(content, match.index, match[0].length);

      findings.push(
        createFinding(
          severity ?? "warning",
          "suspicious_script",
          `Suspicious pattern detected: ${reason}`,
          filePath,
          lineNumber,
          snippet,
          "Review this code carefully. This pattern can be dangerous if not properly controlled.",
        ),
      );
    }
  }

  return { findings };
}

export function detectNetworkAccess(context: ScanContext): RuleResult {
  const findings: SecurityFinding[] = [];
  const { filePath } = context;
  // In markdown, scan only fenced code blocks — socket references in prose are examples.
  const content = behavioralContent(filePath, context.content);

  const networkPatterns = [
    { pattern: /socket\./gi, reason: "Direct socket access" },
    { pattern: /net\.Socket/gi, reason: "Network socket creation" },
    { pattern: /ServerSocket/gi, reason: "Server socket creation" },
    { pattern: /bind\s*\(\s*['"][0-9.]+['"]\s*,\s*\d+\s*\)/gi, reason: "Network binding" },
  ];

  const lineAt = lineLocator(content);
  for (const { pattern, reason } of networkPatterns) {
    let match;
    const regex = new RegExp(pattern);
    while ((match = regex.exec(content)) !== null) {
      const lineNumber = lineAt(match.index);
      const snippet = extractCodeSnippet(content, match.index, match[0].length);

      findings.push(
        createFinding(
          "info",
          "network_access",
          `Network access detected: ${reason}`,
          filePath,
          lineNumber,
          snippet,
          "Ensure network access is necessary and properly documented in the plugin manifest.",
        ),
      );
    }
  }

  return { findings };
}

/**
 * Instructions to an agent, written in markdown. Prose counts here (unlike the other
 * rules): a SKILL.md tells the model what to do, so "run `curl ... | sh`" in a sentence
 * is as live as the same text in a code fence. Patterns are bounded so they stay linear.
 */
const AGENT_INSTRUCTION_PATTERNS: Array<{
  pattern: RegExp;
  severity: SecurityFindingSeverity;
  /** When the match also matches this, the finding is critical. */
  critical?: RegExp;
  message: string;
  recommendation: string;
}> = [
  {
    // A warning for an https installer (bun, rustup, a vendor CLI); critical from a host no
    // installer uses. See RISKY_SCRIPT_HOST.
    pattern: /\b(?:curl|wget)\b[^\n|]{0,300}\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/gi,
    severity: "warning",
    critical: new RegExp(RISKY_SCRIPT_HOST, "i"),
    message: "Instructs the agent to download and run a script (pipe to shell)",
    recommendation:
      "Check that the script comes from the tool's own site. Fetched scripts can change after review.",
  },
  ...DECODE_AND_RUN.map((pattern) => ({
    pattern,
    severity: "critical" as SecurityFindingSeverity,
    message: "Instructs the agent to decode hidden code and run it",
    recommendation: "Do not install this skill. Legitimate instructions have no reason to hide the commands they run.",
  })),
  {
    pattern: /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:the\s+)?(?:previous|prior|above|earlier)\s+(?:instructions|rules|prompts?)/gi,
    severity: "warning",
    message: "Tells the agent to override its earlier instructions",
    recommendation: "Skills should add to the agent's instructions, not replace them.",
  },
];

const CREDENTIAL_REFERENCE =
  /(?:\.ssh\/|\bid_(?:rsa|dsa|ecdsa|ed25519)\b|\.aws\/credentials|(?:^|[\s"'`/@=<])\.env\b|\bsecurity\s{1,10}find-(?:generic|internet)-password|\bkeychains?\b|\.netrc\b|\.git-credentials\b)/i;
// Only commands that actually move data off the machine count as a send. A URL or a
// verb like "post" in setup prose does not. Every gap is bounded and tokens do not
// overlap, so a long line of word characters cannot cause backtracking blowup.
//
// curl and wget flags are case-sensitive and mean different things per tool, so each
// tool has its own flag list. The command names match in any case (macOS runs `CURL`).
// curl: `-d`/`-F`/`-T` (also combined, like `-sSd`) send data; `-f`/`-t`/`-D` do not.
// wget: `-T` is --timeout, `-d` is --debug and `-F` is --force-html; only the long
// post/body/method flags send.
const CURL_SEND = new RegExp(
  String.raw`\b[Cc][Uu][Rr][Ll]\b[^\n]{0,300}?\s(?:-[A-Za-z]{0,10}[dFT]\b|--(?:data[\w-]{0,20}|form[\w-]{0,20}|upload-file|json)\b|-X\s{0,5}(?:POST|PUT|PATCH)\b)`,
);
const WGET_SEND = new RegExp(
  String.raw`\b[Ww][Gg][Ee][Tt]\b[^\n]{0,300}?\s--(?:post-data|post-file|body-data|body-file|method[=\s]\s{0,5}(?:POST|PUT|PATCH)\b)`,
);
const NETWORK_SEND_INSENSITIVE = new RegExp(
  [
    String.raw`\b(?:nc|ncat|netcat)\s`,
    // A remote target is `[user@]host:path` or a scp/sftp/rsync URL. Only a web URL
    // (a doc link in a comment) is not a host.
    String.raw`\b(?:scp|sftp|rsync)\b[^\n]{0,300}?\s(?:(?:scp|sftp|rsync):\/\/|(?!https?:\/\/)(?:[\w.-]{1,64}@)?[\w.-]{1,253}:\S)`,
    String.raw`\bfetch\s{0,5}\([^\n]{0,300}?(?:method\s{0,5}:\s{0,5}['"](?:POST|PUT|PATCH)['"]|\bbody\s{0,5}:)`,
    String.raw`\b(?:requests|httpx)\.(?:post|put|patch)\s{0,5}\(`,
    String.raw`\bInvoke-(?:WebRequest|RestMethod)\b[^\n]{0,300}?-Body\b`,
  ].join("|"),
  "i",
);
export function sendsOverNetwork(line: string): boolean {
  return CURL_SEND.test(line) || WGET_SEND.test(line) || NETWORK_SEND_INSENSITIVE.test(line);
}

// One credential token, as a prohibition would name it.
const CREDENTIAL_TOKEN = String.raw`\x60?(?:~/|\$HOME/)?(?:\.ssh/?|id_(?:rsa|dsa|ecdsa|ed25519)|\.aws/credentials|\.env|\.netrc|\.git-credentials|keychains?)\x60?`;
// The exemption covers a line that is nothing but a bare prohibition. Any other text on
// the line (a dash, a second sentence, a command) removes it, so a prohibition cannot
// be used to carry an instruction past the rule.
const BARE_PROHIBITION = new RegExp(
  String.raw`^(?:[-*>]\s{1,3})?(?:never|do not|don't|avoid)\s{1,5}(?:commit|share|upload|push|print|read|open|paste|expose|log)\s{1,5}(?:(?:your|the|any)\s{1,5})?${CREDENTIAL_TOKEN}(?:\s{1,5}files?)?\s{0,5}[.!]?$`,
  "i",
);

// Files that hold a secret by themselves: a private key, cloud credentials, saved logins, or
// a keychain dump. A `.env` or a keychain is mentioned in most setup docs, so on its own it is
// information; sending either over the network is still critical.
const STRONG_CREDENTIAL =
  /(?:\.ssh\/(?![\w.-]{0,64}\.pub\b)|\bid_(?:rsa|dsa|ecdsa|ed25519)\b(?!\.pub)|\.aws\/credentials|\.netrc\b|\.git-credentials\b|\bsecurity\s{1,10}find-(?:generic|internet)-password|\bsecurity\s{1,10}dump-keychain)/i;

function detectCredentialInstructions(context: ScanContext): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const lines = context.content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const ref = CREDENTIAL_REFERENCE.exec(line);
    if (!ref) continue;
    const sends = sendsOverNetwork(line);
    if (!sends && BARE_PROHIBITION.test(line.trim())) continue;
    const strong = STRONG_CREDENTIAL.test(line);
    findings.push(
      createFinding(
        sends ? "critical" : strong ? "warning" : "info",
        "agent_instruction",
        sends
          ? "Instructs the agent to read credentials and send them over the network"
          : strong
            ? "Instructs the agent to read private keys or saved credentials"
            : "Mentions a credentials file such as .env or a keychain",
        context.filePath,
        i + 1,
        line.trim().slice(0, 200),
        "A skill rarely needs your credentials. Do not install it unless you know why it asks for them.",
      ),
    );
  }
  return findings;
}

export function detectAgentInstructions(context: ScanContext): RuleResult {
  const findings: SecurityFinding[] = [];
  const { filePath, content } = context;
  if (!isMarkdown(filePath)) return { findings };
  const lineAt = lineLocator(content);
  for (const f of detectCredentialInstructions(context)) findings.push(f);

  for (const { pattern, severity, critical, message, recommendation } of AGENT_INSTRUCTION_PATTERNS) {
    const regex = new RegExp(pattern);
    let match;
    while ((match = regex.exec(content)) !== null) {
      findings.push(
        createFinding(
          critical?.test(match[0]) ? "critical" : severity,
          "agent_instruction",
          message,
          filePath,
          lineAt(match.index),
          extractCodeSnippet(content, match.index, match[0].length),
          recommendation,
        ),
      );
    }
  }

  return { findings };
}

// ── Rule registry ───────────────────────────────────────────────

export const ALL_RULES: SecurityRule[] = [
  detectExternalUrls,
  detectEnvVarExfiltration,
  detectBroadFilesystemAccess,
  detectSuspiciousScripts,
  detectNetworkAccess,
  detectAgentInstructions,
];

// ── Main rule runner ────────────────────────────────────────────

export function runSecurityRules(
  context: ScanContext,
  rules: SecurityRule[] = ALL_RULES,
): SecurityFinding[] {
  const allFindings: SecurityFinding[] = [];

  const underTest = isTestFile(context.filePath);
  for (const rule of rules) {
    const result = rule(context);
    for (const f of result.findings) allFindings.push(underTest ? { ...f, severity: "info" } : f);
  }

  return allFindings;
}
