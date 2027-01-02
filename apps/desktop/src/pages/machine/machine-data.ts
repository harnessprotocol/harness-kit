import { homeDir } from "@tauri-apps/api/path";
import { invoke } from "@tauri-apps/api/core";
import { installedItems, observeMachine } from "@harness-kit/core";
import { resolveDesktopDefinitions } from "../../lib/definitions.js";
import type { InstalledItem, MachineInventory, SurfaceDescriptor } from "@harness-kit/core";
import { TauriFsProvider } from "../../lib/harness-fs";
import { grantProjectDir } from "../../lib/project-dir";

/**
 * Map the webview's platform to the ObserveOptions platform id. Core NEVER
 * reads process.platform, and the desktop has no plugin-os dependency, so
 * the webview UA/platform string is the detection source (mirrors how the
 * app is a native Tauri WebView — the UA reliably carries the host OS).
 */
export function detectDesktopPlatform(): "darwin" | "win32" | "linux" {
  const signature = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`;
  if (/mac/i.test(signature)) return "darwin";
  if (/win/i.test(signature)) return "win32";
  return "linux";
}

/**
 * Detection lookups backed by the Rust `detect_installed_tools` command: the
 * registry's app bundles (macOS) and required binaries on PATH, checked in
 * Rust because the webview's fs scope covers neither /Applications nor PATH.
 * One call per scan. A failed call means "nothing found", so detection falls
 * back to config paths alone instead of failing the scan.
 */
export async function installedToolLookups(): Promise<{
  which: (command: string) => Promise<string | null>;
  hasAppBundle: (bundle: string) => Promise<boolean>;
}> {
  let found: { appBundles: string[]; binaries: string[] } = { appBundles: [], binaries: [] };
  try {
    found = await invoke<{ appBundles: string[]; binaries: string[] }>("detect_installed_tools");
  } catch {
    // Path-only detection.
  }
  const binaries = new Set(found.binaries);
  const bundles = new Set(found.appBundles);
  return {
    which: async (command) => (binaries.has(command) ? command : null),
    hasAppBundle: async (bundle) => bundles.has(bundle),
  };
}

export interface MachineScanResult {
  inventory: MachineInventory;
  /** True when a project directory was requested but its runtime FS scope
   * grant failed — the inventory is machine-only and the UI should say so. */
  projectDegraded: boolean;
  /** What to run the security scan over: one entry per installed copy. */
  items: InstalledItem[];
  /** The surface registry the inventory used; baseline coverage must use the same one. */
  registry: SurfaceDescriptor[];
}

/**
 * Run the core machine-inventory engine over this machine (mirrors
 * portability-data.ts: TauriFsProvider + Tauri homeDir resolution). The
 * engine runs in the webview; only app-bundle and PATH lookups go to Rust.
 *
 * `scanRoot` is the optional project directory; null = machine-only
 * observation (user-scope stores only). A project dir needs a runtime FS
 * scope grant first (the static capability only covers known $HOME config
 * roots) — as in drift-data.ts, a failed grant drops the project from the scan
 * rather than failing the whole inventory, but the degradation is reported
 * so the page can surface it instead of silently under-reporting.
 */
export async function loadMachineInventory(scanRoot: string | null): Promise<MachineScanResult> {
  const home = await homeDir();
  let projectRoot: string | null = null;
  if (scanRoot) {
    projectRoot = (await grantProjectDir(scanRoot)) ? scanRoot : null;
  }
  const fs = new TauriFsProvider(home);
  // AC-26: the registry may come from a verified definitions bundle, so a
  // moved config path reaches users without an app update. Degrades to the
  // compiled-in registry on any failure.
  const [definitions, lookups] = await Promise.all([resolveDesktopDefinitions(), installedToolLookups()]);
  const { inventory, observations } = await observeMachine(
    fs,
    {
      projectRoot,
      homeRoot: home,
      platform: detectDesktopPlatform(),
      ...lookups,
    },
    definitions.surfaces,
  );
  return {
    inventory,
    items: await installedItems(fs, observations, home),
    projectDegraded: Boolean(scanRoot) && projectRoot === null,
    registry: definitions.surfaces,
  };
}
