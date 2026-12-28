/**
 * Captures the screens for harnesskit.ai/explore from the real app against the
 * demo machine in demo/demo-fs.ts. Not part of CI. Needs the marketplace
 * catalog first (see playwright.demo.config.ts), and Google Chrome and cwebp.
 *
 * Run from apps/desktop: pnpm demo:stills
 */
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./demo",
  testMatch: "stills.shot.ts",
  outputDir: "./demo/out",
  use: {
    baseURL: "http://localhost:1422",
    channel: "chrome",
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
  },
  workers: 1,
  reporter: [["list"]],
  webServer: {
    command: "pnpm dev",
    url: "http://localhost:1422",
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
