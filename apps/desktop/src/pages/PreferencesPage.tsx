import { Suspense, lazy, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { open } from "@tauri-apps/plugin-shell";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { visibleNav } from "../nav";
import {
  getFontSize, setFontSize, FONT_SIZE_MIN, FONT_SIZE_MAX,
  getDensity, setDensity,
  getDefaultSection, setDefaultSection,
  getLabs, setLab, getLedgerLab, setLedgerLab,
  getMarkdownFont, setMarkdownFont,
  getConfirmSave, setConfirmSave,
  getConfigFilesDetailLevel, setConfigFilesDetailLevel,
  type Density,
  type MarkdownFont,
  type ConfigFilesDetailLevel,
} from "../lib/preferences";
import { getTheme, setTheme, toggledTheme } from "../lib/theme";
import { useRegisterCommands } from "../lib/commands";
import { Toggle } from "@harness-kit/ui";
import { TELEMETRY_FIELDS } from "@harness-kit/core";
import FeedbackModal from "../components/FeedbackModal";
import { TELEMETRY_CHANGE_EVENT, getTelemetryState, isTelemetryChosenOn, setTelemetryEnabled } from "../lib/telemetry";

// Security surfaces are re-homed under Settings (DESIGN.md §5) — lazy-loaded
// so the General tab's bundle stays light. Permissions moved out to its own
// page at /harness/permissions (AC-10) and is no longer a Settings tab.
// Audit Log is retired in favor of the Activity tab (AC-11, Task 1.7),
// which also renders the portability reconciliation ledger.
const SecretsPage = lazy(() => import("./security/SecretsPage"));
const ActivityTabLazy = lazy(() => import("./settings/ActivityTab").then((m) => ({ default: m.ActivityTab })));

type SettingsTab = "general" | "secrets" | "activity" | "labs";

const TABS: { id: SettingsTab; label: string }[] = [
  { id: "general", label: "General" },
  { id: "secrets", label: "Secrets" },
  { id: "activity", label: "Activity" },
  { id: "labs", label: "Labs" },
];

interface UpdateStatus {
  localSha: string;
  remoteSha: string;
  commitsBehind: number;
  upToDate: boolean;
  error: string | null;
}

// ── Local helper components ─────────────────────────────────────

function SectionHeader({ children }: { children: React.ReactNode }) {
  return (
    <p style={{
      fontSize: "10px",
      fontWeight: 600,
      textTransform: "uppercase",
      letterSpacing: "0.05em",
      color: "var(--fg-subtle)",
      margin: "0 0 12px",
    }}>
      {children}
    </p>
  );
}

function SettingRow({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div style={{
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      padding: "10px 0",
      borderBottom: "1px solid var(--separator)",
      gap: "24px",
    }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: "13px", fontWeight: 500, color: "var(--fg-base)" }}>
          {label}
        </div>
        {description && (
          <div style={{ fontSize: "11px", color: "var(--fg-muted)", marginTop: "2px" }}>
            {description}
          </div>
        )}
      </div>
      <div style={{ flexShrink: 0 }}>
        {children}
      </div>
    </div>
  );
}

function Segmented<T extends string | number | boolean>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div style={{ display: "flex", gap: "4px" }}>
      {options.map((opt) => (
        <button
          key={String(opt.value)}
          onClick={() => onChange(opt.value)}
          style={{
            fontSize: "11px",
            padding: "5px 12px",
            borderRadius: "5px",
            border: "1px solid",
            borderColor: value === opt.value ? "var(--accent)" : "var(--border-base)",
            background: value === opt.value ? "var(--accent-light)" : "transparent",
            color: value === opt.value ? "var(--accent-text)" : "var(--fg-muted)",
            cursor: "pointer",
            fontWeight: value === opt.value ? 600 : 400,
            whiteSpace: "nowrap",
          }}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

// ── General tab (existing Preferences content) ──────────────────

function GeneralTab({ onOpenFeedback }: { onOpenFeedback: () => void }) {
  const [appVersion, setAppVersion] = useState("0.0.0");
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [buildError, setBuildError] = useState<string | null>(null);

  useEffect(() => {
    getVersion().then(setAppVersion).catch(() => {});
  }, []);

  useEffect(() => {
    setUpdateChecking(true);
    invoke<UpdateStatus>("check_for_updates")
      .then(setUpdateStatus)
      .catch(() => {})
      .finally(() => setUpdateChecking(false));
  }, []);

  const [theme, setThemeState] = useState(getTheme);
  const [fontSize, setFontSizeState] = useState(getFontSize);
  const [density, setDensityState] = useState(getDensity);
  const [defaultSection, setDefaultSectionState] = useState(getDefaultSection);
  const [markdownFont, setMarkdownFontState] = useState(getMarkdownFont);
  const [confirmSave, setConfirmSaveState] = useState(getConfirmSave);
  const [configFilesDetail, setConfigFilesDetailState] = useState(getConfigFilesDetailLevel);
  const [telemetryOn, setTelemetryOn] = useState(isTelemetryChosenOn);
  const telemetryLocked = getTelemetryState().locked;
  useEffect(() => {
    const sync = () => setTelemetryOn(isTelemetryChosenOn());
    window.addEventListener(TELEMETRY_CHANGE_EVENT, sync);
    return () => window.removeEventListener(TELEMETRY_CHANGE_EVENT, sync);
  }, []);

  function handleSetTheme(t: "light" | "dark" | "system") {
    setTheme(t);
    setThemeState(t);
  }

  // ⌘K (spec AC-21): while this tab is open, "Toggle theme" goes through the
  // Theme control's own handler (taking over the palette's app-wide command
  // of the same id), so the control shows the theme it switched to.
  useRegisterCommands(
    [
      {
        id: "toggle-theme",
        title: "Toggle light / dark theme",
        group: "Settings",
        keywords: ["theme", "appearance", "dark mode"],
        run: () => handleSetTheme(toggledTheme()),
      },
    ],
    [],
  );

  function handleFontSizeChange(delta: number) {
    const next = fontSize + delta;
    if (next < FONT_SIZE_MIN || next > FONT_SIZE_MAX) return;
    setFontSize(next);
    setFontSizeState(next);
  }

  function handleSetDensity(d: Density) {
    setDensity(d);
    setDensityState(d);
  }

  function handleDefaultSection(path: string) {
    setDefaultSection(path);
    setDefaultSectionState(path);
  }

  function handleSetMarkdownFont(font: MarkdownFont) {
    setMarkdownFont(font);
    setMarkdownFontState(font);
  }

  function handleSetConfirmSave(value: boolean) {
    setConfirmSave(value);
    setConfirmSaveState(value);
  }

  function handleSetConfigFilesDetail(level: ConfigFilesDetailLevel) {
    setConfigFilesDetailLevel(level);
    setConfigFilesDetailState(level);
  }

  async function handleRebuild() {
    const repoPath = import.meta.env.VITE_REPO_PATH;
    if (!repoPath) return;
    setRebuilding(true);
    setBuildError(null);
    try {
      await invoke("trigger_rebuild", { repoPath });
      // On success the app restarts — this line is never reached
    } catch (err) {
      setBuildError(typeof err === "string" ? err : "Build failed. Check that pnpm is installed.");
      setRebuilding(false);
    }
    // Don't set rebuilding false on success — the app restarts
  }

  const navEntries = visibleNav(getLabs());

  return (
    <div style={{ padding: "20px 24px", maxWidth: "640px" }}>
      {/* Header */}
      <div style={{ marginBottom: "24px" }}>
        <h1 style={{
          fontSize: "17px",
          fontWeight: 600,
          letterSpacing: "-0.3px",
          color: "var(--fg-base)",
          margin: 0,
        }}>
          Preferences
        </h1>
        <p style={{ fontSize: "12px", color: "var(--fg-muted)", margin: "3px 0 0" }}>
          Customize your harness-kit experience
        </p>
      </div>

      {/* ── Appearance ─────────────────────────────────────────── */}
      <div style={{ marginBottom: "28px" }}>
        <SectionHeader>Appearance</SectionHeader>

        <SettingRow label="Theme" description="Choose light, dark, or match your system">
          <Segmented
            options={[
              { value: "light" as const, label: "Light" },
              { value: "system" as const, label: "System" },
              { value: "dark" as const, label: "Dark" },
            ]}
            value={theme}
            onChange={handleSetTheme}
          />
        </SettingRow>

        <SettingRow label="Font size" description="Base text size for the interface">
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <button
              onClick={() => handleFontSizeChange(-1)}
              disabled={fontSize <= FONT_SIZE_MIN}
              aria-label="Decrease font size"
              style={{
                width: "28px",
                height: "28px",
                borderRadius: "5px",
                border: "1px solid var(--border-base)",
                background: "var(--bg-elevated)",
                color: "var(--fg-muted)",
                cursor: fontSize <= FONT_SIZE_MIN ? "not-allowed" : "pointer",
                opacity: fontSize <= FONT_SIZE_MIN ? 0.4 : 1,
                fontSize: "14px",
                fontWeight: 600,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              -
            </button>
            <span style={{
              fontSize: "12px",
              fontWeight: 600,
              color: "var(--fg-base)",
              minWidth: "32px",
              textAlign: "center",
              fontVariantNumeric: "tabular-nums",
            }}>
              {fontSize}px
            </span>
            <button
              onClick={() => handleFontSizeChange(1)}
              disabled={fontSize >= FONT_SIZE_MAX}
              aria-label="Increase font size"
              style={{
                width: "28px",
                height: "28px",
                borderRadius: "5px",
                border: "1px solid var(--border-base)",
                background: "var(--bg-elevated)",
                color: "var(--fg-muted)",
                cursor: fontSize >= FONT_SIZE_MAX ? "not-allowed" : "pointer",
                opacity: fontSize >= FONT_SIZE_MAX ? 0.4 : 1,
                fontSize: "14px",
                fontWeight: 600,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              +
            </button>
          </div>
        </SettingRow>

        <SettingRow label="Density" description="Control spacing between interface elements">
          <Segmented
            options={[
              { value: "compact" as Density, label: "Compact" },
              { value: "comfortable" as Density, label: "Comfortable" },
            ]}
            value={density}
            onChange={handleSetDensity}
          />
        </SettingRow>
      </div>

      {/* ── Layout ─────────────────────────────────────────────── */}
      <div style={{ marginBottom: "28px" }}>
        <SectionHeader>Layout</SectionHeader>

        <SettingRow label="Default section" description="Page shown when the app opens">
          <select
            className="form-select"
            value={defaultSection}
            onChange={(e) => handleDefaultSection(e.target.value)}
            style={{ width: "auto", minWidth: "140px" }}
          >
            {navEntries.map((entry) => (
              <option key={entry.id} value={entry.path}>
                {entry.label}
              </option>
            ))}
          </select>
        </SettingRow>
      </div>

      {/* ── Behavior ───────────────────────────────────────────── */}
      <div style={{ marginBottom: "28px" }}>
        <SectionHeader>Behavior</SectionHeader>

        <SettingRow
          label="Confirm before saving"
          description="Applies in Plugin Explorer. Critical files always ask there."
        >
          <Segmented
            options={[
              { value: true, label: "On" },
              { value: false, label: "Off" },
            ]}
            value={confirmSave}
            onChange={handleSetConfirmSave}
          />
        </SettingRow>

        <SettingRow
          label="Anonymous usage data"
          description={
            telemetryLocked
              ? "Off in development builds: nothing is sent. Your choice is still saved."
              : `One anonymous event per day: ${TELEMETRY_FIELDS.join(", ")}. No paths or file content.`
          }
        >
          <Toggle
            id="telemetry-toggle"
            checked={telemetryOn}
            disabled={telemetryLocked}
            aria-label="Anonymous usage data"
            onChange={(on) => {
              setTelemetryEnabled(on);
              setTelemetryOn(on);
            }}
          />
        </SettingRow>

        <SettingRow
          label="Send feedback"
          description="Report a bug or share an idea"
        >
          <button
            onClick={onOpenFeedback}
            style={{
              padding: "6px 14px",
              borderRadius: "6px",
              border: "1px solid var(--border-base)",
              background: "transparent",
              color: "var(--fg-muted)",
              fontSize: "12px",
              cursor: "pointer",
            }}
          >
            Send feedback
          </button>
        </SettingRow>
      </div>

      {/* ── Content ────────────────────────────────────────────── */}
      <div style={{ marginBottom: "28px" }}>
        <SectionHeader>Content</SectionHeader>

        <SettingRow label="Markdown font" description="Font family used in rendered markdown">
          <Segmented
            options={[
              { value: "sans" as MarkdownFont, label: "Sans-serif" },
              { value: "mono" as MarkdownFont, label: "Monospace" },
            ]}
            value={markdownFont}
            onChange={handleSetMarkdownFont}
          />
        </SettingRow>
      </div>

      {/* ── Config File Explorer ─────────────────────────────────── */}
      <div style={{ marginBottom: "28px" }}>
        <SectionHeader>Config File Explorer</SectionHeader>

        <SettingRow
          label="File visibility"
          description="Which files appear in the ~/.claude/ editor"
        >
          <Segmented
            options={[
              { value: "essentials" as ConfigFilesDetailLevel, label: "Essentials" },
              { value: "text-files" as ConfigFilesDetailLevel, label: "Text Files" },
              { value: "all" as ConfigFilesDetailLevel, label: "All" },
            ]}
            value={configFilesDetail}
            onChange={handleSetConfigFilesDetail}
          />
        </SettingRow>
      </div>

      {/* ── Updates ────────────────────────────────────────────────────────────── */}
      {import.meta.env.VITE_REPO_PATH && (
        <div style={{ marginBottom: "28px" }}>
          <SectionHeader>Updates</SectionHeader>

          <div style={{
            padding: "10px 0",
            borderBottom: "1px solid var(--separator)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "24px",
          }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: "13px", fontWeight: 500, color: "var(--fg-base)" }}>
                {updateChecking
                  ? "Checking for updates..."
                  : updateStatus?.error
                    ? "Update check unavailable"
                    : updateStatus?.upToDate
                      ? "Up to date"
                      : `${updateStatus?.commitsBehind} commit${updateStatus?.commitsBehind === 1 ? "" : "s"} behind main`}
              </div>
              {!updateChecking && !updateStatus?.error && import.meta.env.VITE_GIT_SHA && import.meta.env.VITE_GIT_SHA !== "unknown" && (
                <div style={{ fontSize: "11px", color: "var(--fg-muted)", marginTop: "2px", fontFamily: "monospace" }}>
                  {import.meta.env.VITE_GIT_SHA.slice(0, 7)}
                </div>
              )}
              {rebuilding && (
                <div style={{ fontSize: "11px", color: "var(--fg-muted)", marginTop: "4px" }}>
                  Building... this takes a few minutes. The app will restart when ready.
                </div>
              )}
              {buildError && (
                <div style={{
                  fontSize: "11px",
                  color: "var(--fg-muted)",
                  marginTop: "4px",
                  fontFamily: "monospace",
                  whiteSpace: "pre-wrap",
                  maxHeight: "80px",
                  overflow: "auto",
                }}>
                  {buildError}
                </div>
              )}
              {updateStatus?.error && (
                <div style={{ fontSize: "11px", color: "var(--fg-muted)", marginTop: "2px" }}>
                  {updateStatus.error}
                </div>
              )}
            </div>
            <div style={{ flexShrink: 0 }}>
              {(updateStatus !== null && !updateStatus.upToDate || rebuilding || buildError) && !updateStatus?.error && !updateChecking && (
                <button
                  onClick={handleRebuild}
                  disabled={rebuilding}
                  style={{
                    fontSize: "12px",
                    fontWeight: 600,
                    padding: "6px 14px",
                    borderRadius: "6px",
                    border: "1px solid var(--accent)",
                    background: rebuilding ? "var(--bg-elevated)" : "var(--accent-light)",
                    color: rebuilding ? "var(--fg-muted)" : "var(--accent-text)",
                    cursor: rebuilding ? "not-allowed" : "pointer",
                    opacity: rebuilding ? 0.6 : 1,
                    whiteSpace: "nowrap",
                  }}
                >
                  {rebuilding ? "Building..." : buildError ? "Retry" : "Rebuild & Relaunch"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── About ──────────────────────────────────────────────── */}
      <div>
        <SectionHeader>About</SectionHeader>

        <div style={{
          padding: "10px 0",
          borderBottom: "1px solid var(--separator)",
        }}>
          <span style={{ fontSize: "13px", fontWeight: 600, color: "var(--fg-base)" }}>
            harness-kit
          </span>
          <span style={{ fontSize: "12px", color: "var(--fg-muted)", marginLeft: "6px" }}>
            v{appVersion}
          </span>
        </div>

        <div style={{
          display: "flex",
          gap: "16px",
          padding: "10px 0",
        }}>
          <button
            onClick={() => open("https://github.com/harnessprotocol/harness-kit/releases")}
            style={{
              fontSize: "12px",
              color: "var(--accent-text)",
              background: "none",
              border: "none",
              cursor: "pointer",
              padding: 0,
              textDecoration: "underline",
              textUnderlineOffset: "2px",
            }}
          >
            Release notes
          </button>
          <button
            onClick={() => open("https://github.com/harnessprotocol/harness-kit")}
            style={{
              fontSize: "12px",
              color: "var(--accent-text)",
              background: "none",
              border: "none",
              cursor: "pointer",
              padding: 0,
              textDecoration: "underline",
              textUnderlineOffset: "2px",
            }}
          >
            GitHub
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Labs tab ─────────────────────────────────────────────────

function LabsTab() {
  const [labs, setLabsState] = useState(getLabs);
  const [ledger, setLedgerState] = useState(getLedgerLab);

  return (
    <div style={{ padding: "20px 24px", maxWidth: "640px" }}>
      <div style={{ marginBottom: "24px" }}>
        <h1 style={{
          fontSize: "17px",
          fontWeight: 600,
          letterSpacing: "-0.3px",
          color: "var(--fg-base)",
          margin: 0,
        }}>
          Labs
        </h1>
        <p style={{ fontSize: "12px", color: "var(--fg-muted)", margin: "3px 0 0" }}>
          Experimental features, off by default
        </p>
      </div>

      <div>
        <SectionHeader>Labs</SectionHeader>

        <SettingRow
          label="Comparator"
          description="Results and voting only. In-app execution is unavailable in this build."
        >
          <Toggle
            id="lab-comparator"
            checked={labs.comparator}
            aria-label="Comparator"
            onChange={(on) => {
              setLab("comparator", on);
              setLabsState(getLabs());
            }}
          />
        </SettingRow>

        <SettingRow
          label="Reconciliation ledger"
          description="Show layers, conflicts, capability totals and rollback points on the Activity tab."
        >
          <Toggle
            id="lab-ledger"
            checked={ledger}
            aria-label="Reconciliation ledger"
            onChange={(on) => {
              setLedgerLab(on);
              setLedgerState(getLedgerLab());
            }}
          />
        </SettingRow>
      </div>
    </div>
  );
}

// ── Settings shell (tab bar + General/Permissions/Secrets/Audit Log) ────
// Security surfaces re-home here per DESIGN.md §5 — folded under Settings,
// removed from top-level nav. Routes under /security/* still render these
// pages directly; the Settings tabs are the primary entry.

function SettingsTabBar({ active, onChange }: { active: SettingsTab; onChange: (tab: SettingsTab) => void }) {
  return (
    <div
      style={{
        display: "flex",
        gap: "4px",
        padding: "16px 24px 0",
        borderBottom: "1px solid var(--border-subtle)",
      }}
    >
      {TABS.map((tab) => {
        const isActive = tab.id === active;
        return (
          <button
            key={tab.id}
            className="hk-reset-btn"
            onClick={() => onChange(tab.id)}
            aria-current={isActive ? "page" : undefined}
            style={{
              fontSize: "13px",
              fontWeight: isActive ? 550 : 450,
              padding: "8px 4px 10px",
              marginRight: "16px",
              color: isActive ? "var(--fg-base)" : "var(--fg-muted)",
              cursor: "pointer",
              borderBottom: isActive ? "2px solid var(--accent)" : "2px solid transparent",
            }}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

const TAB_BY_PARAM: Record<string, SettingsTab> = {
  general: "general",
  secrets: "secrets",
  activity: "activity",
  audit: "activity", // legacy param
  labs: "labs",
};

export default function PreferencesPage() {
  const navigate = useNavigate();
  const { tab: tabParam } = useParams<{ tab?: string }>();
  const activeTab: SettingsTab = (tabParam && TAB_BY_PARAM[tabParam]) || "general";
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  function handleTabChange(tab: SettingsTab) {
    navigate(tab === "general" ? "/preferences" : `/preferences/${tab}`);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <SettingsTabBar active={activeTab} onChange={handleTabChange} />
      <div style={{ flex: 1, overflowY: "auto" }}>
        <Suspense fallback={<div style={{ padding: "20px 24px", fontSize: "13px", color: "var(--fg-subtle)" }}>Loading…</div>}>
          {activeTab === "general" && <GeneralTab onOpenFeedback={() => setFeedbackOpen(true)} />}
          {activeTab === "secrets" && <SecretsPage />}
          {activeTab === "activity" && <ActivityTabLazy />}
          {activeTab === "labs" && <LabsTab />}
        </Suspense>
      </div>
      <FeedbackModal open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />
    </div>
  );
}
