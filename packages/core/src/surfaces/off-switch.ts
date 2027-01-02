import type { SurfaceId } from "./types.js";

/**
 * How each tool turns one skill or MCP server off without deleting it, for
 * the tools whose own documentation or source gives a setting for it. A server's
 * switch inside its own entry (`enabled: false`) is in the MCP dialects, not
 * here. A tool with neither is handled by setting the resource aside (see
 * write/plan-off-switch.ts).
 */
export type SettingSwitch =
  /** A list of switched-off names. */
  | { shape: "names"; file: string; path: string[] }
  /** A name → state map; `off` is the state that hides the resource. */
  | { shape: "states"; file: string; path: string[]; off: string }
  /** Codex's `[[skills.config]]` rules, keyed by the SKILL.md path. */
  | { shape: "codex-rules"; file: string };

type SwitchTable = Partial<Record<SurfaceId, SettingSwitch>>;

export const SKILL_SWITCHES: SwitchTable = {
  // https://code.claude.com/docs/en/skills ("skillOverrides")
  "claude-code": { shape: "states", file: ".claude/settings.json", path: ["skillOverrides"], off: "off" },
  // https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference
  "copilot-cli": { shape: "names", file: ".copilot/settings.json", path: ["disabledSkills"] },
  // openai/codex codex-rs/config/src/skills_config.rs
  codex: { shape: "codex-rules", file: ".codex/config.toml" },
  // google-gemini/gemini-cli docs/reference/configuration.md
  gemini: { shape: "names", file: ".gemini/settings.json", path: ["skills", "disabled"] },
};

export const SERVER_SWITCHES: SwitchTable = {
  "copilot-cli": { shape: "names", file: ".copilot/settings.json", path: ["disabledMcpServers"] },
  gemini: { shape: "names", file: ".gemini/settings.json", path: ["mcp", "excluded"] },
  // QwenLM/qwen-code docs/users/configuration/settings.md
  qwen: { shape: "names", file: ".qwen/settings.json", path: ["mcp", "excluded"] },
};

/**
 * Where entries of switched-off servers are kept for tools that have no switch.
 * Home-relative. Holds entries verbatim, credentials included, so it is
 * written owner-only like the backups.
 */
export const OFF_SERVERS_FILE = ".harness/off/servers.json";

/** The name a switched-off skill's SKILL.md gets, for tools that have no switch. */
export const OFF_SKILL_FILE = "SKILL.md.off";

/**
 * Settings files that hold far more than a switch (hooks, permissions). The app
 * may change only these top-level keys in them, and the Rust write command
 * checks that (generated/settings-keys.json).
 */
export const SETTINGS_KEYS: Readonly<Record<string, readonly string[]>> = {
  ".claude/settings.json": ["skillOverrides"],
  ".copilot/settings.json": ["disabledMcpServers", "disabledSkills"],
};
