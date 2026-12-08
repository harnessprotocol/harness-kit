// ── Shell quoting ───────────────────────────────────────────────────────────

/** Wrap a string in single quotes with proper escaping for POSIX shells. */
export function shellQuote(s: string): string {
  if (s.length === 0) return "''";
  // Strip null bytes (would truncate shell arguments and enable injection)
  const clean = s.replace(/\0/g, '');
  // If the string contains no special characters, return as-is.
  if (!/['\s"\\$`!#&|;()<>]/.test(clean)) return clean;
  // Wrap in single quotes, escaping embedded single quotes: ' → '\''
  return "'" + clean.replace(/'/g, "'\\''") + "'";
}

// ── Permission configuration ────────────────────────────────────────────────

export type PermissionMode = "skip" | "auto" | "allowed-tools";

export type PermissionConfig =
  | { mode: "skip" }
  | { mode: "auto" }
  | { mode: "allowed-tools"; tools: string[] };

const DEFAULT_PERMISSION_CONFIG: PermissionConfig = { mode: "skip" };

/** Build the Claude CLI permission flags for a given config. */
function buildClaudePermissionFlags(config: PermissionConfig): string[] {
  switch (config.mode) {
    case "skip":
      return ["--dangerously-skip-permissions"];
    case "auto":
      return ["--permission-mode", "auto"];
    case "allowed-tools":
      // Empty list → no permission flag; Claude prompts for each tool (safest default).
      if (config.tools.length === 0) return [];
      return ["--allowedTools", config.tools.join(",")];
  }
}

// ── Harness definition type ─────────────────────────────────────────────────

export interface HarnessDefinition {
  id: string;
  name: string;
  /** CLI binary name (used for detection and display, not invocation). */
  command: string;
  /** Execution protocol (defaults to "cli" if absent). */
  protocol?: "cli" | "acp";
  /** ACP spec version supported (e.g., "1"). */
  acpVersion?: string;
  /** Build the full shell command to invoke this harness with a prompt. */
  buildCommand: (prompt: string, model?: string, config?: PermissionConfig) => string;
}

// ── Built-in harness definitions ────────────────────────────────────────────
// Verified from official docs — see plan for references.

export const BUILTIN_HARNESSES: HarnessDefinition[] = [
  {
    id: "claude",
    name: "Claude Code",
    command: "claude",
    // Claude Code does not speak ACP natively — it requires the separate
    // @zed-industries/claude-code-acp adapter package. Don't badge it as
    // ACP-compatible here; that would overstate what works out of the box.
    buildCommand: (prompt, model, config = DEFAULT_PERMISSION_CONFIG) => {
      const permFlags = buildClaudePermissionFlags(config);
      const parts = ["claude", shellQuote(prompt), ...permFlags];
      if (model) parts.push("--model", shellQuote(model));
      return parts.join(" ");
    },
  },
  {
    // The Grok Build CLI (`grok` TUI), surface id `grok-cli`. The Grok Build
    // desktop app (surface `grok-build`) has no headless binary, so it is not
    // a comparator harness. Never the generic `agent` name: other tools use it.
    id: "grok-cli",
    name: "Grok Build CLI",
    command: "grok",
    buildCommand: (prompt, model) => {
      const parts = ["grok", shellQuote(prompt)];
      if (model) parts.push("--model", shellQuote(model));
      return parts.join(" ");
    },
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    command: "copilot",
    buildCommand: (prompt, model) => {
      // Copilot uses -i for interactive mode with a prompt (not positional).
      const parts = ["copilot", "-i", shellQuote(prompt)];
      if (model) parts.push("--model", shellQuote(model));
      return parts.join(" ");
    },
  },
  {
    id: "codex",
    name: "Codex CLI",
    command: "codex",
    buildCommand: (prompt, model) => {
      const parts = ["codex", shellQuote(prompt)];
      if (model) parts.push("--model", shellQuote(model));
      return parts.join(" ");
    },
  },
  {
    id: "opencode",
    name: "OpenCode",
    command: "opencode",
    buildCommand: (prompt, model) => {
      const parts = ["opencode", shellQuote(prompt)];
      if (model) parts.push("--model", shellQuote(model));
      return parts.join(" ");
    },
  },
  {
    id: "goose",
    name: "Goose",
    command: "goose",
    buildCommand: (prompt, model) => {
      const parts = ["goose", "run", "--with-stdin", shellQuote(prompt)];
      if (model) parts.push("--provider", shellQuote(model));
      return parts.join(" ");
    },
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    command: "gemini",
    // Gemini CLI implements the Agent Client Protocol natively (unlike
    // Claude Code, which needs a separate third-party adapter package).
    protocol: "acp" as const,
    acpVersion: "1",
    buildCommand: (prompt, model) => {
      const parts = ["gemini", shellQuote(prompt)];
      if (model) parts.push("--model", shellQuote(model));
      return parts.join(" ");
    },
  },
  {
    id: "aider",
    name: "Aider",
    command: "aider",
    buildCommand: (prompt, model) => {
      // --message sends a prompt non-interactively; --no-auto-commits avoids side effects
      const parts = ["aider", "--message", shellQuote(prompt), "--no-auto-commits"];
      if (model) parts.push("--model", shellQuote(model));
      return parts.join(" ");
    },
  },
  {
    id: "amazon-q",
    name: "Amazon Q",
    command: "q",
    buildCommand: (prompt, _model) => {
      // Amazon Q uses `q chat` for interactive sessions
      return ["q", "chat", "--message", shellQuote(prompt)].join(" ");
    },
  },
  {
    id: "open-interpreter",
    name: "Open Interpreter",
    command: "interpreter",
    buildCommand: (prompt, model) => {
      const parts = ["interpreter", "--message", shellQuote(prompt)];
      if (model) parts.push("--model", shellQuote(model));
      return parts.join(" ");
    },
  },
];

// ── Lookup + command builder ────────────────────────────────────────────────

const harnessMap = new Map(BUILTIN_HARNESSES.map((h) => [h.id, h]));

/**
 * Harness ids that were renamed. Staged agents and per-harness permission
 * overrides may still carry an old id; their readers resolve it here (the
 * stored value is left as is). Comparator history in SQLite keeps the raw id,
 * so its stats show old and new ids apart.
 */
export const LEGACY_HARNESS_IDS: Readonly<Record<string, string>> = {
  "cursor-agent": "grok-cli",
  // The CLI briefly used the desktop app's surface id.
  "grok-build": "grok-cli",
};

/** The current id for a harness id read from storage; unknown ids pass through. */
export function resolveHarnessId(id: string): string {
  return Object.prototype.hasOwnProperty.call(LEGACY_HARNESS_IDS, id) ? LEGACY_HARNESS_IDS[id] : id;
}

/**
 * Build the shell command string for a given harness invocation.
 * Returns `null` if the harness ID is unknown (caller should handle custom commands).
 * Permission config applies to Claude Code only — other harnesses ignore it.
 */
export function buildInvokeCommand(
  harnessId: string,
  prompt: string,
  model?: string,
  config?: PermissionConfig,
): string | null {
  const def = harnessMap.get(resolveHarnessId(harnessId));
  if (!def) return null;
  return def.buildCommand(prompt, model, config);
}

export function getHarness(id: string): HarnessDefinition | undefined {
  return harnessMap.get(resolveHarnessId(id));
}

export function getAllHarnesses(): HarnessDefinition[] {
  return [...BUILTIN_HARNESSES];
}
