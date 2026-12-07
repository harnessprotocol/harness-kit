import { describe, it, expect, beforeEach } from "vitest";
import {
  FONT_SIZE_MIN,
  FONT_SIZE_MAX,
  FONT_SIZE_DEFAULT,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_DEFAULT,
  getFontSize,
  setFontSize,
  getDensity,
  setDensity,
  getDefaultSection,
  setDefaultSection,
  getMarkdownFont,
  setMarkdownFont,
  getSidebarWidth,
  setSidebarWidth,
  getConfirmSave,
  setConfirmSave,
  initPreferences,
  getConfigFilesDetailLevel,
  setConfigFilesDetailLevel,
  getLabs,
  setLab,
  getHarnessPermissionOverrides,
  setHarnessPermissionOverrides,
} from "../preferences";

beforeEach(() => {
  localStorage.clear();
  document.documentElement.style.cssText = "";
  document.documentElement.removeAttribute("data-density");
  // Ensure #root exists for zoom-based font scaling
  let root = document.getElementById("root");
  if (!root) {
    root = document.createElement("div");
    root.id = "root";
    document.body.appendChild(root);
  }
  root.style.zoom = "";
});

// ── Font Size ────────────────────────────────────────────────

describe("getFontSize / setFontSize", () => {
  it("returns default when unset", () => {
    expect(getFontSize()).toBe(FONT_SIZE_DEFAULT);
    expect(getFontSize()).toBe(13);
  });

  it("stores and retrieves a value", () => {
    setFontSize(15);
    expect(getFontSize()).toBe(15);
  });

  it("clamps below minimum to minimum", () => {
    setFontSize(8);
    expect(getFontSize()).toBe(FONT_SIZE_MIN);
  });

  it("clamps above maximum to maximum", () => {
    setFontSize(24);
    expect(getFontSize()).toBe(FONT_SIZE_MAX);
  });

  it("applies zoom on #root element", () => {
    setFontSize(15);
    const root = document.getElementById("root")!;
    expect(root.style.zoom).toBe(String(15 / FONT_SIZE_DEFAULT));
  });
});

// ── Density ──────────────────────────────────────────────────

describe("getDensity / setDensity", () => {
  it("returns 'comfortable' when unset", () => {
    expect(getDensity()).toBe("comfortable");
  });

  it("stores and retrieves 'compact'", () => {
    setDensity("compact");
    expect(getDensity()).toBe("compact");
  });

  it("stores and retrieves 'comfortable'", () => {
    setDensity("compact");
    setDensity("comfortable");
    expect(getDensity()).toBe("comfortable");
  });

  it("sets data-density attribute on documentElement", () => {
    setDensity("compact");
    expect(document.documentElement.getAttribute("data-density")).toBe("compact");
  });
});

// ── Default Section ──────────────────────────────────────────

describe("getDefaultSection / setDefaultSection", () => {
  it("returns '/machine' when unset", () => {
    expect(getDefaultSection()).toBe("/machine");
  });

  it("stores and retrieves a value", () => {
    // /observatory is a child path (Claude Code > Usage), not a top-level
    // NAV path — exercises the "check children too" branch of getDefaultSection.
    setDefaultSection("/observatory");
    expect(getDefaultSection()).toBe("/observatory");
  });

  it("falls back to /machine when the stored default section is not a nav path", () => {
    localStorage.setItem("harness-kit-default-section", "/fleet");
    expect(getDefaultSection()).toBe("/machine");
  });
});

// ── Markdown Font ────────────────────────────────────────────

describe("getMarkdownFont / setMarkdownFont", () => {
  it("returns 'sans' when unset", () => {
    expect(getMarkdownFont()).toBe("sans");
  });

  it("stores and retrieves 'mono'", () => {
    setMarkdownFont("mono");
    expect(getMarkdownFont()).toBe("mono");
  });

  it("stores and retrieves 'sans'", () => {
    setMarkdownFont("mono");
    setMarkdownFont("sans");
    expect(getMarkdownFont()).toBe("sans");
  });
});

// ── Sidebar Width ────────────────────────────────────────────

describe("getSidebarWidth / setSidebarWidth", () => {
  it("returns default when unset", () => {
    expect(getSidebarWidth()).toBe(SIDEBAR_WIDTH_DEFAULT);
    expect(getSidebarWidth()).toBe(208);
  });

  it("stores and retrieves a value", () => {
    setSidebarWidth(250);
    expect(getSidebarWidth()).toBe(250);
  });

  it("clamps below minimum to minimum", () => {
    setSidebarWidth(100);
    expect(getSidebarWidth()).toBe(SIDEBAR_WIDTH_MIN);
  });

  it("clamps above maximum to maximum", () => {
    setSidebarWidth(500);
    expect(getSidebarWidth()).toBe(SIDEBAR_WIDTH_MAX);
  });

  it("applies --sidebar-width CSS variable", () => {
    setSidebarWidth(280);
    expect(document.documentElement.style.getPropertyValue("--sidebar-width")).toBe("280px");
  });
});

// ── Confirm Save ────────────────────────────────────────────

describe("getConfirmSave / setConfirmSave", () => {
  it("returns true when unset", () => {
    expect(getConfirmSave()).toBe(true);
  });

  it("stores and retrieves false", () => {
    setConfirmSave(false);
    expect(getConfirmSave()).toBe(false);
  });

  it("stores and retrieves true", () => {
    setConfirmSave(false);
    setConfirmSave(true);
    expect(getConfirmSave()).toBe(true);
  });

  it("falls back to true for invalid string", () => {
    localStorage.setItem("harness-kit-confirm-save", "garbage");
    expect(getConfirmSave()).toBe(true);
  });
});

// ── Corrupted localStorage ───────────────────────────────────

describe("corrupted localStorage resilience", () => {
  it("getFontSize falls back to min for non-numeric garbage", () => {
    localStorage.setItem("harness-kit-font-size", "abc");
    expect(getFontSize()).toBe(FONT_SIZE_MIN);
  });

  it("getSidebarWidth falls back to min for non-numeric garbage", () => {
    localStorage.setItem("harness-kit-sidebar-width", "abc");
    expect(getSidebarWidth()).toBe(SIDEBAR_WIDTH_MIN);
  });

  it("getDensity falls back to 'comfortable' for invalid string", () => {
    localStorage.setItem("harness-kit-density", "foo");
    expect(getDensity()).toBe("comfortable");
  });

  it("getMarkdownFont falls back to 'sans' for invalid string", () => {
    localStorage.setItem("harness-kit-markdown-font", "foo");
    expect(getMarkdownFont()).toBe("sans");
  });
});

// ── Config Files Detail Level ────────────────────────────────

describe("configFilesDetailLevel", () => {
  it("returns 'text-files' by default", () => {
    expect(getConfigFilesDetailLevel()).toBe("text-files");
  });

  it("persists and retrieves the set value", () => {
    setConfigFilesDetailLevel("essentials");
    expect(getConfigFilesDetailLevel()).toBe("essentials");

    setConfigFilesDetailLevel("all");
    expect(getConfigFilesDetailLevel()).toBe("all");
  });

  it("falls back to 'text-files' for unknown stored values", () => {
    localStorage.setItem("harness-kit-config-files-detail", "garbage");
    expect(getConfigFilesDetailLevel()).toBe("text-files");
  });
});

// ── labs flags ───────────────────────────────────────────────

describe("labs flags", () => {
  it("defaults every lab to off and persists a change", () => {
    expect(getLabs()).toEqual({ comparator: false });
    setLab("comparator", true);
    expect(getLabs().comparator).toBe(true);
  });
});

// ── initPreferences ──────────────────────────────────────────

describe("initPreferences", () => {
  it("applies defaults when nothing is stored", () => {
    initPreferences();
    const root = document.getElementById("root")!;
    expect(root.style.zoom).toBe("1");
    expect(document.documentElement.style.getPropertyValue("--sidebar-width")).toBe("208px");
    expect(document.documentElement.getAttribute("data-density")).toBe("comfortable");
  });

  it("applies stored values", () => {
    localStorage.setItem("harness-kit-font-size", "16");
    localStorage.setItem("harness-kit-density", "compact");
    localStorage.setItem("harness-kit-sidebar-width", "300");

    initPreferences();

    const root = document.getElementById("root")!;
    expect(root.style.zoom).toBe(String(16 / FONT_SIZE_DEFAULT));
    expect(document.documentElement.getAttribute("data-density")).toBe("compact");
    expect(document.documentElement.style.getPropertyValue("--sidebar-width")).toBe("300px");
  });

  it("clamps out-of-range stored values", () => {
    localStorage.setItem("harness-kit-font-size", "99");
    localStorage.setItem("harness-kit-sidebar-width", "5");

    initPreferences();

    const root = document.getElementById("root")!;
    expect(root.style.zoom).toBe(String(FONT_SIZE_MAX / FONT_SIZE_DEFAULT));
    expect(document.documentElement.style.getPropertyValue("--sidebar-width")).toBe("160px");
  });
});

describe("harness permission overrides saved under a renamed harness id", () => {
  const KEY = "harness-kit-harness-permission-overrides";

  it("reads a cursor-agent override as grok-build and leaves the stored value alone", () => {
    const stored = JSON.stringify({ "cursor-agent": { mode: "auto" }, claude: { mode: "skip" } });
    localStorage.setItem(KEY, stored);
    expect(getHarnessPermissionOverrides()).toEqual({
      "grok-build": { mode: "auto" },
      claude: { mode: "skip" },
    });
    expect(localStorage.getItem(KEY)).toBe(stored);
  });

  it("prefers an override already saved under the current id", () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ "cursor-agent": { mode: "auto" }, "grok-build": { mode: "skip" } }),
    );
    expect(getHarnessPermissionOverrides()).toEqual({ "grok-build": { mode: "skip" } });
  });

  it("saves under the current id", () => {
    localStorage.setItem(KEY, JSON.stringify({ "cursor-agent": { mode: "auto" } }));
    setHarnessPermissionOverrides(getHarnessPermissionOverrides());
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toEqual({ "grok-build": { mode: "auto" } });
  });
});
