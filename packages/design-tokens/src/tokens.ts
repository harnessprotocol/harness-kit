/**
 * Canonical Harness Kit design tokens — the single source of truth for the
 * shared color identity. Both the desktop app (apps/desktop/src/app.css) and
 * the website (website/app/global.css) consume these via generated CSS variable
 * blocks. Run `pnpm --filter @harness-kit/design-tokens generate` after editing.
 *
 * Identity: "Field", shared with harnesskit.ai (website/DESIGN.md). Pine ink on
 * cool paper in light, a near-black pine ground in dark, a green accent and
 * lime on dark. Elevation via `--bg-base` -> `--bg-surface` -> `--bg-elevated`.
 * Borders are near-invisible alpha overlays; borderless is the default.
 * Status colors (success/warning/danger) are intentionally NOT part of the
 * accent block; they stay distinct from the brand accent.
 */

export interface ModeTokens {
  bgBase: string;
  bgSurface: string;
  bgElevated: string;
  bgSidebar: string;
  bgSidebarSolid: string;
  fgBase: string;
  fgMuted: string;
  fgSubtle: string;
  fgPlaceholder: string;
  borderBase: string;
  borderStrong: string;
  borderSubtle: string;
  separator: string;
  accent: string;
  accentLight: string;
  accentFg: string;
  accentText: string;
  accentGlow: string;
  /** Fill behind white text (primary button): AA, unlike `accent`. */
  accentFill: string;
  /** Status colors as TEXT on their own tint over any surface (AA). */
  successText: string;
  warningText: string;
  dangerText: string;
  /** Modal backdrop behind dialogs and palettes. */
  scrim: string;
  /** Brand mark (Rail): pine tile, paper tool tiles, lime rail (the `Cursor` token); the same in both themes. */
  brandMarkBg: string;
  brandMarkFg: string;
  brandMarkCursor: string;
  /** Categorical data-series colours (charts, timelines), distinct hues. */
  chart1: string;
  chart2: string;
  chart3: string;
  chart4: string;
  chart5: string;
  chart6: string;
  chart7: string;
  chart8: string;
  /** File-type icon colours in the plugin explorer. */
  fileFolder: string;
  fileMd: string;
  filePy: string;
  fileSh: string;
  fileJson: string;
  fileYaml: string;
  fileHtml: string;
  fileTs: string;
  fileJs: string;
  fileCss: string;
  fileToml: string;
  fileTxt: string;
  fileDefault: string;
}

export interface Palette {
  light: ModeTokens;
  dark: ModeTokens;
}

export const palette: Palette = {
  light: {
    bgBase: "#F2F5F0",
    bgSurface: "#FFFFFF",
    bgElevated: "#E6ECE3",
    bgSidebar: "rgba(242, 245, 240, 0.85)",
    bgSidebarSolid: "#FFFFFF",
    fgBase: "#0F1F15",
    fgMuted: "#43544A",
    fgSubtle: "#526359",
    fgPlaceholder: "#5B6B61",
    borderBase: "rgba(15, 31, 21, 0.06)",
    borderStrong: "rgba(15, 31, 21, 0.10)",
    borderSubtle: "rgba(15, 31, 21, 0.03)",
    separator: "rgba(15, 31, 21, 0.06)",
    accent: "#0F7A45",
    accentLight: "rgba(15, 122, 69, 0.10)",
    accentFg: "#0B6537",
    accentText: "#0B6537",
    accentGlow: "rgba(15, 122, 69, 0.25)",
    accentFill: "#0F7A45",
    successText: "#1B6F47",
    warningText: "#7A5000",
    dangerText: "#B3262C",
    scrim: "rgba(20, 15, 10, 0.45)",
    brandMarkBg: "#0f1f15",
    brandMarkFg: "#eaf3e6",
    brandMarkCursor: "#c6f06a",
    chart1: "#0F7A45",
    chart2: "#0891B2",
    chart3: "#D97706",
    chart4: "#DC2626",
    chart5: "#65A30D",
    chart6: "#BE185D",
    chart7: "#7C3AED",
    chart8: "#EA580C",
    fileFolder: "#B45309",
    fileMd: "#3B82F6",
    filePy: "#16A34A",
    fileSh: "#9333EA",
    fileJson: "#EA580C",
    fileYaml: "#DB2777",
    fileHtml: "#DC2626",
    fileTs: "#2563EB",
    fileJs: "#CA8A04",
    fileCss: "#0891B2",
    fileToml: "#EA580C",
    fileTxt: "#6B7280",
    fileDefault: "#6B7280",
  },
  dark: {
    bgBase: "#070E0A",
    bgSurface: "#0D1812",
    bgElevated: "#17261D",
    bgSidebar: "rgba(13, 24, 18, 0.85)",
    bgSidebarSolid: "#0D1812",
    fgBase: "#EAF3E6",
    fgMuted: "#A9BCAE",
    fgSubtle: "#93A89A",
    fgPlaceholder: "#829789",
    borderBase: "rgba(255, 255, 255, 0.05)",
    borderStrong: "rgba(255, 255, 255, 0.09)",
    borderSubtle: "rgba(255, 255, 255, 0.03)",
    separator: "rgba(255, 255, 255, 0.05)",
    accent: "#A6D94F",
    accentLight: "rgba(198, 240, 106, 0.12)",
    accentFg: "#C6F06A",
    accentText: "#C6F06A",
    accentGlow: "rgba(198, 240, 106, 0.28)",
    accentFill: "#1D7A47",
    successText: "#4CC08A",
    warningText: "#E0A33D",
    dangerText: "#FF7A7E",
    scrim: "rgba(0, 0, 0, 0.6)",
    brandMarkBg: "#0f1f15",
    brandMarkFg: "#eaf3e6",
    brandMarkCursor: "#c6f06a",
    chart1: "#C6F06A",
    chart2: "#22D3EE",
    chart3: "#F59E0B",
    chart4: "#F87171",
    chart5: "#34D399",
    chart6: "#D08A4A",
    chart7: "#A78BFA",
    chart8: "#FB923C",
    fileFolder: "#D97706",
    fileMd: "#3B82F6",
    filePy: "#22C55E",
    fileSh: "#A855F7",
    fileJson: "#F97316",
    fileYaml: "#EC4899",
    fileHtml: "#EF4444",
    fileTs: "#2563EB",
    fileJs: "#EAB308",
    fileCss: "#06B6D4",
    fileToml: "#F97316",
    fileTxt: "#6B7280",
    fileDefault: "#9CA3AF",
  },
};

/** Ordered map of token key → CSS custom property name. */
export const CSS_VARS: ReadonlyArray<readonly [keyof ModeTokens, string]> = [
  ["bgBase", "--bg-base"],
  ["bgSurface", "--bg-surface"],
  ["bgElevated", "--bg-elevated"],
  ["bgSidebar", "--bg-sidebar"],
  ["bgSidebarSolid", "--bg-sidebar-solid"],
  ["fgBase", "--fg-base"],
  ["fgMuted", "--fg-muted"],
  ["fgSubtle", "--fg-subtle"],
  ["fgPlaceholder", "--fg-placeholder"],
  ["borderBase", "--border-base"],
  ["borderStrong", "--border-strong"],
  ["borderSubtle", "--border-subtle"],
  ["separator", "--separator"],
  ["accent", "--accent"],
  ["accentLight", "--accent-light"],
  ["accentFg", "--accent-fg"],
  ["accentText", "--accent-text"],
  ["accentGlow", "--accent-glow"],
  ["accentFill", "--accent-fill"],
  ["successText", "--success-text"],
  ["warningText", "--warning-text"],
  ["dangerText", "--danger-text"],
  ["scrim", "--scrim"],
  ["brandMarkBg", "--brand-mark-bg"],
  ["brandMarkFg", "--brand-mark-fg"],
  ["brandMarkCursor", "--brand-mark-cursor"],
  ["chart1", "--chart-1"],
  ["chart2", "--chart-2"],
  ["chart3", "--chart-3"],
  ["chart4", "--chart-4"],
  ["chart5", "--chart-5"],
  ["chart6", "--chart-6"],
  ["chart7", "--chart-7"],
  ["chart8", "--chart-8"],
  ["fileFolder", "--file-folder"],
  ["fileMd", "--file-md"],
  ["filePy", "--file-py"],
  ["fileSh", "--file-sh"],
  ["fileJson", "--file-json"],
  ["fileYaml", "--file-yaml"],
  ["fileHtml", "--file-html"],
  ["fileTs", "--file-ts"],
  ["fileJs", "--file-js"],
  ["fileCss", "--file-css"],
  ["fileToml", "--file-toml"],
  ["fileTxt", "--file-txt"],
  ["fileDefault", "--file-default"],
];

/** Render a mode's tokens as indented CSS custom-property declarations. */
export function cssVarBlock(mode: ModeTokens, indent = "  "): string {
  return CSS_VARS.map(([key, name]) => `${indent}${name}: ${mode[key]};`).join("\n");
}
