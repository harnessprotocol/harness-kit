/**
 * Records the README demo clip: a tour of the real app against the in-memory
 * demo machine in demo/demo-fs.ts (no real files read or written). Not part of CI.
 * Needs the marketplace catalog generated first:
 *   pnpm --filter @harness-kit/marketplace-data generate --out "$PWD/src/lib/marketplace/marketplace.generated.json"
 *
 * Run from apps/desktop: pnpm demo:record && e2e/demo/encode.sh
 */
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./demo",
  timeout: 120_000,
  outputDir: "./demo/out",
  use: {
    baseURL: "http://localhost:1422",
    viewport: { width: 1280, height: 800 },
    video: { mode: "on", size: { width: 1280, height: 800 } },
  },
  workers: 1,
  reporter: [["list"]],
  webServer: {
    command: "pnpm dev",
    url: "http://localhost:1422",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
