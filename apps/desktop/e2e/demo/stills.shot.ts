import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { test } from "../fixtures";
import { buildDemoFsScript } from "./demo-fs";

// Screens for website/app/explore, plus where each clickable control sits on
// them, so the page's hotspots are the app's own buttons.

const SITE = fileURLToPath(new URL("../../../../website", import.meta.url));
const IMAGES = join(SITE, "public/media/explore");
const DATA = join(SITE, "components/site/explore/screens.json");
const W = 1280;
const H = 800;

type Rect = [x: number, y: number, w: number, h: number];
// Captures land here and move to the site only once every screen worked.
const STAGE = mkdtempSync(join(tmpdir(), "explore-stills-"));
const screens: Record<string, { spots: { to: string; label: string; rect: Rect }[] }> = {};

/** A control's box as percentages of the window. */
async function rect(target: Locator): Promise<Rect> {
  const b = await target.boundingBox();
  if (!b) throw new Error("stills: target has no box");
  const p = (v: number, of: number) => Math.round((v / of) * 10000) / 100;
  return [p(b.x, W), p(b.y, H), p(b.width, W), p(b.height, H)];
}

async function capture(page: Page, name: string, spots: [to: string, label: string, target: Locator][] = []) {
  await page.evaluate(() => document.querySelectorAll<HTMLButtonElement>('[aria-label="Dismiss notification"]').forEach((b) => b.click()));
  await page.mouse.move(0, H - 1);
  await page.waitForTimeout(700);
  screens[name] = { spots: [] };
  for (const [to, label, target] of spots) screens[name].spots.push({ to, label, rect: await rect(target) });
  const png = join(STAGE, `${name}.png`);
  await page.screenshot({ path: png });
  execFileSync("cwebp", ["-quiet", "-q", "86", png, "-o", join(STAGE, `${name}.webp`)]);
}

test("capture explore screens", async ({ appPage: page }) => {
  test.setTimeout(180_000);
  mkdirSync(IMAGES, { recursive: true });
  mkdirSync(join(DATA, ".."), { recursive: true });
  await page.addInitScript(buildDemoFsScript());
  await page.addInitScript(() => localStorage.setItem("harness-kit-theme", "dark"));
  await page.addInitScript(() => localStorage.setItem("harness-kit-telemetry", JSON.stringify({ noticeShownAt: "2026-01-01T00:00:00.000Z" })));
  await page.goto("/machine");

  const differsCell = page.getByTestId("cell-mcp-server:github-codex");
  const gapCell = page.getByTestId("cell-mcp-server:postgres-grok-build");
  const driftTab = page.getByRole("tab", { name: /drift/i });
  const nav = (): [string, string, Locator][] => [
    ["machine", "Machine", page.getByRole("link", { name: /^Machine/ })],
    ["profile", "Profile", page.getByRole("link", { name: /^Profile/ })],
    ["marketplace", "Marketplace", page.getByRole("link", { name: /^Marketplace/ })],
  ];

  await differsCell.waitFor();
  await capture(page, "machine", [
    ["compare", "See how github differs in Codex", differsCell],
    ["copy", "Copy postgres to Grok Build", gapCell],
    ["drift", "Open drift", driftTab],
    ...nav(),
  ]);

  await differsCell.click();
  await page.waitForTimeout(800);
  await capture(page, "compare", [["copy", "Copy postgres to Grok Build", gapCell], ...nav()]);

  await gapCell.click();
  const apply = page.getByRole("button", { name: "Apply", exact: true });
  await apply.waitFor();
  await capture(page, "copy", [["copied", "Apply the copy", apply], ...nav()]);

  await apply.click();
  await page.keyboard.press("Escape");
  await page.getByText("Copied postgres to Grok Build").waitFor();
  await capture(page, "copied", [["drift", "Open drift", driftTab], ...nav()]);

  await driftTab.click();
  await page.getByText("Repairable").first().waitFor();
  const fixAll = page.getByRole("button", { name: /^Fix all/ });
  await capture(page, "drift", [["preview", "Fix all", fixAll], ...nav()]);

  await fixAll.click();
  const confirm = page.getByRole("dialog").getByRole("button", { name: /^Apply fix/ });
  await confirm.waitFor();
  await capture(page, "preview", [["fixed", "Apply the fix", confirm]]);

  await confirm.click();
  await page.getByText("No drift detected").waitFor();
  await capture(page, "fixed", nav());

  await page.getByRole("link", { name: /^Profile/ }).click();
  await page.getByText("Valid harness.yaml").waitFor();
  await page.getByText("$schema").first().waitFor();
  await page.waitForTimeout(800);
  await capture(page, "profile", nav());

  await page.getByRole("link", { name: /^Marketplace/ }).click();
  await page.getByText("explain", { exact: true }).first().click();
  await page.getByText("Structured Code Explainer").first().waitFor();
  await capture(page, "marketplace", nav());

  for (const name of Object.keys(screens)) copyFileSync(join(STAGE, `${name}.webp`), join(IMAGES, `${name}.webp`));
  writeFileSync(DATA, JSON.stringify(screens, null, 2) + "\n");
  rmSync(STAGE, { recursive: true, force: true });
});
