import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const buildMachineInventory = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: async () => "/home/user" }));
vi.mock("../../../lib/definitions.js", () => ({ resolveDesktopDefinitions: async () => ({ surfaces: [] }) }));
vi.mock("../../../lib/project-dir", () => ({ grantProjectDir: async () => true }));
vi.mock("@harness-kit/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@harness-kit/core")>()),
  buildMachineInventory: (...args: unknown[]) => buildMachineInventory(...args),
}));

import { loadMachineInventory } from "../machine-data";

describe("loadMachineInventory detection (AC-5, AC-6, AC-15)", () => {
  beforeEach(() => {
    invoke.mockReset();
    buildMachineInventory.mockReset().mockResolvedValue({ surfaces: [], rows: [] });
  });

  it("passes the Rust-detected binaries and app bundles to observation, as the CLI does", async () => {
    invoke.mockResolvedValue({ appBundles: ["Grok Build.app"], binaries: ["grok", "agy"] });
    await loadMachineInventory(null);
    expect(invoke).toHaveBeenCalledWith("detect_installed_tools");
    const opts = buildMachineInventory.mock.calls[0]![1];
    expect(await opts.which("grok")).not.toBeNull();
    expect(await opts.which("agy")).not.toBeNull();
    expect(await opts.which("cline")).toBeNull();
    expect(await opts.hasAppBundle("Grok Build.app")).toBe(true);
    expect(await opts.hasAppBundle("Devin.app")).toBe(false);
  });

  it("degrades to path-only detection when the command fails", async () => {
    invoke.mockRejectedValue(new Error("not allowed"));
    await loadMachineInventory(null);
    const opts = buildMachineInventory.mock.calls[0]![1];
    expect(await opts.which("grok")).toBeNull();
    expect(await opts.hasAppBundle("Grok Build.app")).toBe(false);
  });
});
