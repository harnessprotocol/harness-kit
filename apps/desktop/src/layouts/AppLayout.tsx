import { Outlet, NavLink, useLocation, useNavigate } from "react-router-dom";
import { useState, useEffect, useCallback } from "react";
import { open } from "@tauri-apps/plugin-shell";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { NavItem, Tooltip } from "@harness-kit/ui";
import { Search } from "lucide-react";
import { useGlobalShortcuts } from "../hooks/useGlobalShortcuts";
import { useArrowNavigation } from "../hooks/useArrowNavigation";
import { useSidebarResize } from "../hooks/useSidebarResize";
import { installAppMenuOnMac } from "../lib/app-menu";
import { initTheme } from "../lib/theme";
import { useHasProfileDraft } from "../lib/profile-draft";
import { initPreferences, getLabs } from "../lib/preferences";
import { CommandPalette } from "../components/CommandPalette";
import { useClaudeFileList } from "../hooks/useClaudeFileList";
import { PageBoundary, pageBoundaryKey } from "../components/PageBoundary";
import { ToastProvider } from "../components/ToastProvider";
import { TelemetryBanner } from "../components/TelemetryBanner";
import { ProjectSelector } from "../components/ProjectSelector";
import { NAV, SETTINGS, visibleNav, type NavEntry } from "../nav";

// Files with dedicated nav items — excluded from the Config Files tree
const DEDICATED_NAV_FILES = new Set(["harness.yaml", "CLAUDE.md"]);

/**
 * Renders a nav entry's static children plus, for Claude Code, the dynamic
 * "Config Files" list sourced from useClaudeFileList (everything under
 * ~/.claude/ that doesn't already have a dedicated child link above).
 */
function NavChildren({ entry, configFiles }: { entry: NavEntry; configFiles: string[] }) {
  const navigate = useNavigate();
  const [configExpanded, setConfigExpanded] = useState(true);
  const staticItems = entry.children ?? [];
  const showDynamicFiles = entry.id === "claude-code";
  const visibleConfigFiles = showDynamicFiles ? configFiles.filter((f) => !DEDICATED_NAV_FILES.has(f)) : [];
  const allItems = [
    ...staticItems,
    ...(configExpanded ? visibleConfigFiles.map((f) => ({ label: f, path: `/harness/config/${encodeURIComponent(f)}` })) : []),
  ];
  const { focusedIndex, onKeyDown } = useArrowNavigation({
    count: allItems.length,
    onActivate: (i) => navigate(allItems[i].path),
  });

  return (
    <div className="mt-0.5 mb-1" tabIndex={0} onKeyDown={onKeyDown} style={{ outline: "none" }}>
      {/* Static children */}
      {staticItems.map((item, idx) => (
        <NavLink
          key={item.path}
          to={item.path}
          // Compile to project lives under /harness/file/…, so harness.yaml must
          // match its own path only.
          end={item.path === "/harness/plugins" ? false : item.path === "/harness/file" ? true : undefined}
          className={({ isActive }) => `sidebar-subitem${isActive ? " active" : ""}`}
          style={focusedIndex === idx ? { outline: "2px solid var(--accent)", outlineOffset: "-2px", borderRadius: "5px" } : undefined}
        >
          {item.label}
        </NavLink>
      ))}

      {/* Config Files section header — collapsible, Claude Code only */}
      {showDynamicFiles && visibleConfigFiles.length > 0 && (
        <button
          onClick={() => setConfigExpanded((v) => !v)}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            width: "100%",
            padding: "8px 8px 2px",
            background: "none",
            border: "none",
            cursor: "pointer",
            fontSize: "10px",
            fontWeight: 600,
            textTransform: "uppercase",
            letterSpacing: "0.05em",
            color: "var(--fg-subtle)",
          }}
        >
          Config Files
          <svg
            width="10"
            height="10"
            viewBox="0 0 16 16"
            fill="currentColor"
            style={{ transform: configExpanded ? "rotate(0deg)" : "rotate(-90deg)", transition: "transform 0.15s ease", flexShrink: 0 }}
          >
            <path d="M8 10.5L2.5 5h11L8 10.5z" />
          </svg>
        </button>
      )}

      {/* Dynamic file items */}
      {showDynamicFiles && configExpanded && visibleConfigFiles.map((file, idx) => {
        const path = `/harness/config/${encodeURIComponent(file)}`;
        const itemIdx = staticItems.length + idx;
        return (
          <NavLink
            key={file}
            to={path}
            className={({ isActive }) => `sidebar-subitem${isActive ? " active" : ""}`}
            style={{
              paddingLeft: "20px",
              ...(focusedIndex === itemIdx ? { outline: "2px solid var(--accent)", outlineOffset: "-2px", borderRadius: "5px" } : {}),
            }}
          >
            {file}
          </NavLink>
        );
      })}
    </div>
  );
}

/**
 * Whether a nav entry is the one the user is on.
 *
 * Compares against the entry's own PATH, not against `/<id>`. Drift's
 * destination is `/machine?view=drift` (a query-qualified entry can share a
 * pathname with a plain sibling), so an id-based match could never work for
 * it — the item the user had just clicked would go dark while Machine lit
 * up instead.
 *
 * Two entries can share a pathname and be told apart by a query marker, so
 * the marker is checked in BOTH directions: present selects the qualified
 * entry, absent selects the plain one. No current NAV entry carries a query
 * marker, but the command palette's "Open Drift" command points at
 * /machine?view=drift, so this stays generic rather than assuming query-free
 * paths forever.
 */
export function isSectionActive(
  section: { path: string; children?: { path: string }[]; owns?: string[] },
  location: { pathname: string; search: string },
): boolean {
  const [sectionPath, sectionQuery] = section.path.split("?");
  // A section owns its children's routes (and their sub-routes), not just its
  // landing path: /harness/mcp is Claude Code, /harness/sync is Profile (AC-61).
  const within = (p: string) => location.pathname === p || location.pathname.startsWith(`${p}/`);
  const owned = [sectionPath, ...(section.children ?? []).map((c) => c.path), ...(section.owns ?? [])];
  if (!owned.some(within)) return false;
  const params = new URLSearchParams(location.search);
  const marker = sectionQuery?.split("=")[0];
  if (marker !== undefined) return params.get(marker) !== null;
  // A plain entry loses to a query-qualified sibling on the same pathname.
  return !NAV.some((candidate) => {
    const [candidatePath, candidateQuery] = candidate.path.split("?");
    if (candidateQuery === undefined || candidatePath !== sectionPath) return false;
    return params.get(candidateQuery.split("=")[0]) !== null;
  });
}

/** Marks a sidebar item whose page holds unsaved edits. Read aloud as "unsaved changes". */
function UnsavedDot() {
  return (
    <>
      <span
        aria-hidden="true"
        data-testid="profile-unsaved-indicator"
        style={{
          display: "inline-block",
          width: 6,
          height: 6,
          marginLeft: 6,
          borderRadius: "50%",
          background: "var(--warning)",
          verticalAlign: "middle",
        }}
      />
      <span
        style={{
          position: "absolute",
          width: 1,
          height: 1,
          overflow: "hidden",
          clip: "rect(0 0 0 0)",
          whiteSpace: "nowrap",
        }}
      >
        {" (unsaved changes)"}
      </span>
    </>
  );
}

/** The app shell, inside the one toast stack every page pushes to (design D15). */
export default function AppLayout() {
  return (
    <ToastProvider>
      <AppShell />
      <TelemetryBanner />
    </ToastProvider>
  );
}

function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem("sidebar-collapsed") === "true"; } catch { return false; }
  });

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((v) => {
      const next = !v;
      try { localStorage.setItem("sidebar-collapsed", String(next)); } catch {}
      return next;
    });
  }, []);

  const togglePalette = useCallback(() => setPaletteOpen((v) => !v), []);
  useGlobalShortcuts({ navigate, toggleSidebar, togglePalette });
  const { onMouseDown: onResizeMouseDown } = useSidebarResize();
  const { files: configFiles } = useClaudeFileList();

  const [labs, setLabs] = useState(getLabs);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    initTheme();
    initPreferences();
  }, []);

  useEffect(() => {
    function onPrefsChanged() {
      setLabs(getLabs());
    }
    window.addEventListener("harness-kit-prefs-changed", onPrefsChanged);
    return () => window.removeEventListener("harness-kit-prefs-changed", onPrefsChanged);
  }, []);

  // Native menu bar (AC-40): macOS desktop runtime only, installed once.
  useEffect(() => {
    installAppMenuOnMac().catch((err) => console.error("[menu] install failed:", err));
  }, []);

  const entries = visibleNav(labs);
  const hasProfileDraft = useHasProfileDraft();

  const prefsActive = location.pathname.startsWith(SETTINGS.path);

  function isActive(entry: NavEntry) {
    return isSectionActive(entry, location);
  }

  function handleTitlebarMouseDown(e: React.MouseEvent) {
    // Guard covers all interactive elements — extend if non-button interactives are added to the titlebar.
    // [data-no-drag] marks a whole control (the project selector and its open menu).
    if ((e.target as HTMLElement).closest("button, a, input, [role='button'], [data-no-drag]")) return;
    e.preventDefault();
    getCurrentWindow().startDragging().catch((err) => {
      console.error("[titlebar] startDragging failed:", err);
    });
  }

  return (
    <div
      className="flex flex-col h-screen overflow-hidden"
      style={{ background: "var(--bg-base)", color: "var(--fg-base)" }}
    >
      {/* Title bar */}
      <div
        className="titlebar"
        data-tauri-drag-region
        onMouseDown={handleTitlebarMouseDown}
        style={{
          paddingLeft: "78px",
          gap: "4px",
          borderBottom: "1px solid var(--separator)",
          position: "relative",
        }}
      >
        {/* Frosted glass layer — kept separate from the drag region to avoid WebKit compositing interference */}
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: 0,
            background: "var(--bg-sidebar)",
            backdropFilter: "blur(20px)",
            WebkitBackdropFilter: "blur(20px)",
            pointerEvents: "none",
          }}
        />
        <Tooltip content="Toggle sidebar (⌘\)">
          <button className="titlebar-btn" onClick={toggleSidebar} aria-label="Toggle sidebar (⌘\)">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <rect x="1" y="1" width="14" height="14" rx="2" />
              <line x1="5" y1="1" x2="5" y2="15" />
            </svg>
          </button>
        </Tooltip>
        <Tooltip content="Back (⌘[)">
          <button className="titlebar-btn" onClick={() => navigate(-1)} aria-label="Back (⌘[)">
            <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor">
              <path fillRule="evenodd" d="M12.79 5.23a.75.75 0 01-.02 1.06L8.832 10l3.938 3.71a.75.75 0 11-1.04 1.08l-4.5-4.25a.75.75 0 010-1.08l4.5-4.25a.75.75 0 011.06.02z" clipRule="evenodd" />
            </svg>
          </button>
        </Tooltip>
        <Tooltip content="Forward (⌘])">
          <button className="titlebar-btn" onClick={() => navigate(1)} aria-label="Forward (⌘])">
            <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor">
              <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
            </svg>
          </button>
        </Tooltip>
        {/* The one project-directory selector (spec AC-17): Machine, Drift and Compile read it */}
        <ProjectSelector />
        {/* ⌘K affordance (spec AC-21): the palette lists the open page's commands first.
            The name includes the visible "⌘K" so a spoken label matches (WCAG 2.5.3). */}
        <Tooltip content="Command palette (⌘K)">
          <button
            type="button"
            className="hk-titlebar-cmdk"
            data-no-drag=""
            onClick={() => setPaletteOpen(true)}
            aria-label="Command palette ⌘K"
            aria-keyshortcuts="Meta+K"
            aria-haspopup="dialog"
            aria-expanded={paletteOpen}
          >
            <Search size={12} strokeWidth={1.7} aria-hidden="true" />
            <kbd className="hk-titlebar-cmdk-key">⌘K</kbd>
          </button>
        </Tooltip>
      </div>

      {/* Content area: sidebar + main */}
      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar wrapper — controls collapse animation */}
        <div
          // Collapsed is width 0 + overflow hidden: without inert the links
          // stay in the tab order and the accessibility tree (AC-61).
          inert={sidebarCollapsed}
          aria-hidden={sidebarCollapsed ? true : undefined}
          style={{
            width: sidebarCollapsed ? 0 : "var(--sidebar-width)",
            flexShrink: 0,
            overflow: "hidden",
            transition: "width 0.15s ease",
            position: "relative",
          }}
        >
          <aside
            className="flex flex-col"
            style={{
              width: "var(--sidebar-width)",
              height: "100%",
              overflowY: "auto",
              background: "var(--bg-sidebar)",
              backdropFilter: "blur(20px)",
              WebkitBackdropFilter: "blur(20px)",
              borderRight: "1px solid var(--border-base)",
            }}
          >
            {/* App name */}
            <div
              className="flex items-center px-4"
              style={{ height: "44px", borderBottom: "1px solid var(--separator)" }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                {/* Brand mark: Rail. Mirrors website/components/site/HarnessKitLogo.tsx. */}
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 40 40"
                  aria-hidden="true"
                  style={{ width: 22, height: 22, flexShrink: 0 }}
                >
                  <rect width="40" height="40" rx="9" fill="var(--brand-mark-bg)" />
                  <g fill="var(--brand-mark-fg)">
                    <rect x="8" y="8" width="6" height="6" rx="2" />
                    <rect x="8" y="17" width="6" height="6" rx="2" />
                    <rect x="8" y="26" width="6" height="6" rx="2" />
                    <rect x="26" y="8" width="6" height="6" rx="2" />
                    <rect x="26" y="17" width="6" height="6" rx="2" />
                  </g>
                  <rect x="27" y="27" width="4" height="4" rx="1.3" fill="none" stroke="var(--brand-mark-fg)" strokeWidth="2" />
                  <rect x="17" y="5" width="6" height="30" rx="3" fill="var(--brand-mark-cursor)" />
                </svg>
                <span style={{ fontSize: "13px", fontWeight: 600, letterSpacing: "-0.1px", color: "var(--fg-base)" }}>
                  Harness Kit
                </span>
              </div>
            </div>

            {/* Nav — one flat list, no group header (spec AC-4: single navigation declaration) */}
            <nav className="flex-1 py-2 px-2">
              {entries.map((entry) => {
                const active = isActive(entry);
                const Icon = entry.icon;
                return (
                  <div key={entry.id} className="mb-0.5">
                    <NavItem
                      active={active}
                      icon={<Icon size={15} strokeWidth={1.7} />}
                      onClick={() => navigate(entry.path)}
                      badge={
                        entry.shortcut && !sidebarCollapsed ? (
                          <span
                            style={{
                              fontSize: 10,
                              fontFamily: 'ui-monospace, monospace',
                              color: 'var(--fg-subtle)',
                              flexShrink: 0,
                            }}
                          >
                            {'⌘'}{entry.shortcut}
                          </span>
                        ) : undefined
                      }
                    >
                      {entry.label}
                      {entry.id === "profile" && hasProfileDraft && <UnsavedDot />}
                    </NavItem>

                    {active && entry.children && entry.children.length > 0 && (
                      <NavChildren entry={entry} configFiles={configFiles} />
                    )}
                  </div>
                );
              })}
            </nav>

            {/* Docs link — always visible */}
            <div className="px-2 pb-1">
              <button
                onClick={() => open("https://harnesskit.ai/docs")}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  width: "100%",
                  padding: "6px 8px",
                  borderRadius: "6px",
                  border: "none",
                  background: "transparent",
                  color: "var(--fg-subtle)",
                  cursor: "pointer",
                  fontSize: "11px",
                  textAlign: "left",
                }}
              >
                <svg width="13" height="13" viewBox="0 0 20 20" fill="currentColor">
                  <path d="M9 4.804A7.968 7.968 0 005.5 4c-1.255 0-2.443.29-3.5.804v10A7.969 7.969 0 015.5 14c1.669 0 3.218.51 4.5 1.385A7.962 7.962 0 0114.5 14c1.255 0 2.443.29 3.5.804v-10A7.968 7.968 0 0014.5 4c-1.255 0-2.443.29-3.5.804V12a1 1 0 11-2 0V4.804z" />
                </svg>
                Docs
                <svg width="9" height="9" viewBox="0 0 20 20" fill="currentColor" style={{ marginLeft: "auto", opacity: 0.5 }}>
                  <path d="M11 3a1 1 0 100 2h2.586l-6.293 6.293a1 1 0 101.414 1.414L15 6.414V9a1 1 0 102 0V4a1 1 0 00-1-1h-5z" />
                  <path d="M5 5a2 2 0 00-2 2v8a2 2 0 002 2h8a2 2 0 002-2v-3a1 1 0 10-2 0v3H5V7h3a1 1 0 000-2H5z" />
                </svg>
              </button>
            </div>

            {/* Bottom bar: Settings */}
            <div
              className="px-2 py-2"
              style={{ borderTop: "1px solid var(--separator)" }}
            >
              <button
                onClick={() => navigate(SETTINGS.path)}
                aria-current={prefsActive ? "page" : undefined}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  width: "100%",
                  padding: "6px 8px",
                  borderRadius: "6px",
                  border: "none",
                  background: prefsActive ? "var(--accent-light)" : "transparent",
                  color: prefsActive ? "var(--accent-text)" : "var(--fg-subtle)",
                  cursor: "pointer",
                  fontSize: "11px",
                  textAlign: "left",
                }}
              >
                <SETTINGS.icon size={13} strokeWidth={1.7} />
                {SETTINGS.label}
              </button>
            </div>
          </aside>

          {/* Drag handle for sidebar resize */}
          <div
            onMouseDown={onResizeMouseDown}
            style={{
              position: "absolute",
              top: 0,
              right: 0,
              width: "4px",
              height: "100%",
              cursor: "col-resize",
              zIndex: 40,
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "var(--accent)")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
          />
        </div>

        {/* Main content */}
        <main className="flex-1 overflow-y-auto" style={{ background: "var(--bg-base)" }}>
          <PageBoundary locationKey={pageBoundaryKey(location.pathname)}>
            <Outlet />
          </PageBoundary>
        </main>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} sections={entries} />
    </div>
  );
}
