import { NAV, type LabsFlags, type LabsKey } from "../nav";
import { resolveHarnessId } from "./harness-definitions";

// ── Constants ────────────────────────────────────────────────

export const FONT_SIZE_MIN = 11;
export const FONT_SIZE_MAX = 18;
export const FONT_SIZE_DEFAULT = 13;

export const SIDEBAR_WIDTH_MIN = 160;
export const SIDEBAR_WIDTH_MAX = 320;
export const SIDEBAR_WIDTH_DEFAULT = 208;

// ── Storage keys ─────────────────────────────────────────────

const KEY_FONT_SIZE = "harness-kit-font-size";
const KEY_DENSITY = "harness-kit-density";
const KEY_DEFAULT_SECTION = "harness-kit-default-section";
const KEY_MARKDOWN_FONT = "harness-kit-markdown-font";
const KEY_SIDEBAR_WIDTH = "harness-kit-sidebar-width";
const KEY_CONFIRM_SAVE = "harness-kit-confirm-save";

export const FILE_EXPLORER_WIDTH_MIN = 140;
export const FILE_EXPLORER_WIDTH_MAX = 360;
export const FILE_EXPLORER_WIDTH_DEFAULT = 200;

const KEY_FILE_EXPLORER_WIDTH = "harness-kit-file-explorer-width";

// ── Helpers ──────────────────────────────────────────────────

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

// ── Font Size ────────────────────────────────────────────────

export function getFontSize(): number {
  const raw = localStorage.getItem(KEY_FONT_SIZE);
  if (raw === null) return FONT_SIZE_DEFAULT;
  return clamp(Number(raw), FONT_SIZE_MIN, FONT_SIZE_MAX);
}

export function setFontSize(size: number) {
  const clamped = clamp(size, FONT_SIZE_MIN, FONT_SIZE_MAX);
  localStorage.setItem(KEY_FONT_SIZE, String(clamped));
  // Use zoom on #root — scales everything (text, spacing, icons) uniformly,
  // even when components use hardcoded px in inline styles.
  const root = document.getElementById("root");
  if (root) root.style.zoom = String(clamped / FONT_SIZE_DEFAULT);
}

// ── Density ──────────────────────────────────────────────────

export type Density = "comfortable" | "compact";

export function getDensity(): Density {
  const raw = localStorage.getItem(KEY_DENSITY);
  return raw === "compact" ? "compact" : "comfortable";
}

export function setDensity(density: Density) {
  localStorage.setItem(KEY_DENSITY, density);
  document.documentElement.setAttribute("data-density", density);
}

// ── Default Section ──────────────────────────────────────────

export function getDefaultSection(): string {
  const stored = localStorage.getItem(KEY_DEFAULT_SECTION);
  if (!stored) return "/machine";
  // NAV.some(entry => entry.path === stored) alone only checks top-level
  // paths. A previously-valid deep-linked default (e.g. /harness/mcp, a
  // Claude Code child) would otherwise silently reset to /machine just
  // because it isn't a top-level entry — check children too so it sticks.
  const isKnownPath = NAV.some(
    (entry) => entry.path === stored || entry.children?.some((child) => child.path === stored),
  );
  return isKnownPath ? stored : "/machine";
}

export function setDefaultSection(path: string) {
  localStorage.setItem(KEY_DEFAULT_SECTION, path);
}

// ── Markdown Font ────────────────────────────────────────────

export type MarkdownFont = "sans" | "mono";

export function getMarkdownFont(): MarkdownFont {
  const raw = localStorage.getItem(KEY_MARKDOWN_FONT);
  return raw === "mono" ? "mono" : "sans";
}

export function setMarkdownFont(font: MarkdownFont) {
  localStorage.setItem(KEY_MARKDOWN_FONT, font);
  window.dispatchEvent(new CustomEvent("harness-kit-prefs-changed"));
}

// ── Confirm Save ────────────────────────────────────────────

export function getConfirmSave(): boolean {
  const raw = localStorage.getItem(KEY_CONFIRM_SAVE);
  return raw === "false" ? false : true;
}

export function setConfirmSave(confirm: boolean) {
  localStorage.setItem(KEY_CONFIRM_SAVE, String(confirm));
}

// ── Sidebar Width ────────────────────────────────────────────

export function getSidebarWidth(): number {
  const raw = localStorage.getItem(KEY_SIDEBAR_WIDTH);
  if (raw === null) return SIDEBAR_WIDTH_DEFAULT;
  return clamp(Number(raw), SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX);
}

export function setSidebarWidth(width: number) {
  const clamped = clamp(width, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX);
  localStorage.setItem(KEY_SIDEBAR_WIDTH, String(clamped));
  document.documentElement.style.setProperty("--sidebar-width", `${clamped}px`);
}

// ── File Explorer Panel Width ──────────────────────────────────

export function getFileExplorerWidth(): number {
  const raw = localStorage.getItem(KEY_FILE_EXPLORER_WIDTH);
  if (raw === null) return FILE_EXPLORER_WIDTH_DEFAULT;
  return clamp(Number(raw), FILE_EXPLORER_WIDTH_MIN, FILE_EXPLORER_WIDTH_MAX);
}

export function setFileExplorerWidth(width: number) {
  const clamped = clamp(width, FILE_EXPLORER_WIDTH_MIN, FILE_EXPLORER_WIDTH_MAX);
  localStorage.setItem(KEY_FILE_EXPLORER_WIDTH, String(clamped));
}

// ── Config Files Detail Level ─────────────────────────────────

export type ConfigFilesDetailLevel = "essentials" | "text-files" | "all";

const VALID_DETAIL_LEVELS = new Set<ConfigFilesDetailLevel>(["essentials", "text-files", "all"]);
const KEY_CONFIG_FILES_DETAIL = "harness-kit-config-files-detail";

export function getConfigFilesDetailLevel(): ConfigFilesDetailLevel {
  const raw = localStorage.getItem(KEY_CONFIG_FILES_DETAIL);
  return VALID_DETAIL_LEVELS.has(raw as ConfigFilesDetailLevel)
    ? (raw as ConfigFilesDetailLevel)
    : "text-files";
}

export function setConfigFilesDetailLevel(level: ConfigFilesDetailLevel) {
  localStorage.setItem(KEY_CONFIG_FILES_DETAIL, level);
}

// ── Labs ─────────────────────────────────────────────────────

const KEY_LABS_PREFIX = "harness-kit-labs-";
const LABS_DEFAULTS: LabsFlags = { comparator: false };

export function getLabs(): LabsFlags {
  const flags = { ...LABS_DEFAULTS };
  for (const key of Object.keys(flags) as LabsKey[]) {
    flags[key] = localStorage.getItem(KEY_LABS_PREFIX + key) === "true";
  }
  return flags;
}

export function setLab(key: LabsKey, on: boolean) {
  localStorage.setItem(KEY_LABS_PREFIX + key, String(on));
  window.dispatchEvent(new CustomEvent("harness-kit-prefs-changed"));
}

// The reconciliation ledger's internals (layers, conflicts, capability
// totals, rollback points) are a Labs view, off by default. It is not a nav
// entry, so it stays out of LabsFlags.
const KEY_LABS_LEDGER = KEY_LABS_PREFIX + "ledger";

export function getLedgerLab(): boolean {
  return localStorage.getItem(KEY_LABS_LEDGER) === "true";
}

export function setLedgerLab(on: boolean) {
  localStorage.setItem(KEY_LABS_LEDGER, String(on));
}

// ── Permission Mode ───────────────────────────────────────────

export type PermissionMode = "skip" | "auto" | "allowed-tools";

const KEY_PERMISSION_MODE = "harness-kit-permission-mode";
const KEY_ALLOWED_TOOLS = "harness-kit-allowed-tools";
const KEY_HARNESS_PERMISSION_OVERRIDES = "harness-kit-harness-permission-overrides";
const KEY_AUTO_MODE_UNLOCKED = "harness-kit-auto-mode-unlocked";

export const DEFAULT_ALLOWED_TOOLS: string[] = ["Read", "Grep", "Glob"];

export function getPermissionMode(): PermissionMode {
  const raw = localStorage.getItem(KEY_PERMISSION_MODE);
  if (raw === "auto" || raw === "allowed-tools") return raw;
  return "skip";
}

export function setPermissionMode(mode: PermissionMode) {
  localStorage.setItem(KEY_PERMISSION_MODE, mode);
}

export function getAllowedTools(): string[] {
  const raw = localStorage.getItem(KEY_ALLOWED_TOOLS);
  if (!raw) return [...DEFAULT_ALLOWED_TOOLS];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_ALLOWED_TOOLS];
    // Validate each entry: ToolName or ToolName(scope) — no shell metacharacters.
    const valid = /^[A-Za-z]+(\([^)]+\))?$/;
    return parsed.filter((t): t is string => typeof t === "string" && valid.test(t));
  } catch {
    return [...DEFAULT_ALLOWED_TOOLS];
  }
}

export function setAllowedTools(tools: string[]) {
  localStorage.setItem(KEY_ALLOWED_TOOLS, JSON.stringify(tools));
}

export interface HarnessPermissionOverride {
  mode?: PermissionMode;
  allowedTools?: string[];
}

export function getHarnessPermissionOverrides(): Record<string, HarnessPermissionOverride> {
  const raw = localStorage.getItem(KEY_HARNESS_PERMISSION_OVERRIDES);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    // Overrides saved under a since-renamed harness id (cursor-agent, grok-build) are read
    // under the current id; the stored value is rewritten on the next save.
    const out: Record<string, HarnessPermissionOverride> = {};
    for (const [id, override] of Object.entries(parsed as Record<string, HarnessPermissionOverride>)) {
      const current = resolveHarnessId(id);
      // A current-id entry wins over a legacy one.
      if (current !== id && current in parsed) continue;
      out[current] = override;
    }
    return out;
  } catch {
    return {};
  }
}

export function setHarnessPermissionOverrides(overrides: Record<string, HarnessPermissionOverride>) {
  localStorage.setItem(KEY_HARNESS_PERMISSION_OVERRIDES, JSON.stringify(overrides));
}

/** Clear allowed tools list, first-run ack, and per-harness overrides back to defaults.
 *  Does NOT change the selected permission mode — the user keeps their choice. */
export function resetPermissionDefaults() {
  localStorage.removeItem(KEY_ALLOWED_TOOLS);
  // Legacy key cleanup: the first-run ack modal was removed with the settings page.
  localStorage.removeItem("harness-kit-permission-mode-acked");
  localStorage.removeItem(KEY_HARNESS_PERMISSION_OVERRIDES);
}

// ── Welcome Screen ───────────────────────────────────────────

const KEY_WELCOME_SEEN = "hk-welcome-seen";

export function getWelcomeSeen(): boolean {
  return localStorage.getItem(KEY_WELCOME_SEEN) === "true";
}

/** Window event fired when first-launch setup finishes (see TelemetryBanner). */
export const WELCOME_SEEN_EVENT = "hk-welcome-seen";

export function setWelcomeSeen(): void {
  localStorage.setItem(KEY_WELCOME_SEEN, "true");
  window.dispatchEvent(new Event(WELCOME_SEEN_EVENT));
}

/** Whether the user has confirmed they have a qualifying plan for Auto mode. */
export function getAutoModeUnlocked(): boolean {
  return localStorage.getItem(KEY_AUTO_MODE_UNLOCKED) === "true";
}

export function setAutoModeUnlocked(unlocked: boolean) {
  if (unlocked) {
    localStorage.setItem(KEY_AUTO_MODE_UNLOCKED, "true");
  } else {
    localStorage.removeItem(KEY_AUTO_MODE_UNLOCKED);
  }
}

// ── Budget Guard ─────────────────────────────────────────────

export interface BudgetGuardConfig {
  enabled: boolean;
  dailyTokenLimit?: number;
  dailyEstimatedCostUSD?: number;
}

const BUDGET_GUARD_KEY = "harness-kit-budget-guard";

const BUDGET_GUARD_DEFAULT: BudgetGuardConfig = { enabled: false };

export function getBudgetGuard(): BudgetGuardConfig {
  const raw = localStorage.getItem(BUDGET_GUARD_KEY);
  if (!raw) return { ...BUDGET_GUARD_DEFAULT };
  try {
    return JSON.parse(raw) as BudgetGuardConfig;
  } catch {
    return { ...BUDGET_GUARD_DEFAULT };
  }
}

export function setBudgetGuard(config: BudgetGuardConfig): void {
  localStorage.setItem(BUDGET_GUARD_KEY, JSON.stringify(config));
  window.dispatchEvent(new CustomEvent("harness-kit-prefs-changed"));
}

// ── Init ─────────────────────────────────────────────────────

/** Apply all stored preferences on boot. Call once at app startup. */
export function initPreferences() {
  setFontSize(getFontSize());
  setDensity(getDensity());
  setSidebarWidth(getSidebarWidth());
}
