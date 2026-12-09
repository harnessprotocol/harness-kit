import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../fixtures";
import { buildDemoFsScript } from "./demo-fs";

// A tour of the real app against the demo machine in demo-fs.ts (no real
// files are read or written): the Machine grid, a server that differs, copying
// a missing server into Grok Build, fixing drift against harness.yaml, then a quick
// look at the Profile editor and the Marketplace.
// Every wait is for the viewer. encode.sh trims everything before the start mark.
// DEMO_SHOTS=<dir> also saves a still after each step, for checking.

/** A cursor drawn into the page: Playwright's video does not show the pointer. */
const CURSOR_SCRIPT = `
  window.addEventListener("DOMContentLoaded", () => {
    const dot = document.createElement("div");
    dot.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 9.5-7 1.5-3.5 6.5z" fill="#fff" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    Object.assign(dot.style, { position: "fixed", left: "0", top: "0", zIndex: "2147483647",
      pointerEvents: "none", transform: "translate(1130px, 90px)", filter: "drop-shadow(0 2px 3px rgba(0,0,0,.5))" });
    const ring = document.createElement("div");
    Object.assign(ring.style, { position: "fixed", width: "34px", height: "34px", marginLeft: "-17px",
      marginTop: "-17px", borderRadius: "50%", background: "rgba(96,165,250,.45)", zIndex: "2147483646",
      pointerEvents: "none", opacity: "0", transform: "scale(.3)" });
    document.body.append(ring, dot);
    window.addEventListener("mousemove", (e) => {
      dot.style.transform = "translate(" + (e.clientX - 3) + "px," + (e.clientY - 2) + "px)";
    }, true);
    window.addEventListener("mousedown", (e) => {
      ring.style.transition = "none"; ring.style.left = e.clientX + "px"; ring.style.top = e.clientY + "px";
      ring.style.opacity = "1"; ring.style.transform = "scale(.3)";
      requestAnimationFrame(() => requestAnimationFrame(() => {
        ring.style.transition = "transform .4s ease-out, opacity .4s ease-out";
        ring.style.transform = "scale(1.4)"; ring.style.opacity = "0";
      }));
    }, true);
  });
`;

/**
 * Watches the visible text, once per animation frame (what a video frame can show), for
 * text that must not be in the clip: errors, loading screens and the unfinished-feature
 * note. Each stretch of time a phrase is on screen is recorded as [phrase, from, to] in
 * wall-clock ms. A stretch short enough to be a flash is cut out by encode.sh; a longer
 * one fails the recording.
 */
const GUARD_SCRIPT = `
  window.__spans = [];
  const BAD = ["arrives in M2", "Loading", "Couldn't", "not installed", "Scanning", "Mock:"];
  const open = {};
  const check = () => {
    const text = document.body ? document.body.innerText : "";
    const now = Date.now();
    for (const phrase of BAD) {
      const here = text.includes(phrase);
      if (here && !open[phrase]) open[phrase] = { phrase, from: now, to: now };
      if (here && open[phrase]) open[phrase].to = now;
      if (!here && open[phrase]) { window.__spans.push(open[phrase]); delete open[phrase]; }
    }
    requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
  window.__flush = () => { for (const k in open) { window.__spans.push(open[k]); delete open[k]; } };
`;

let shot = 0;
async function still(page: Page, name: string) {
  const dir = process.env.DEMO_SHOTS;
  if (dir) await page.screenshot({ path: join(dir, `${String(++shot).padStart(2, "0")}-${name}.png`) });
}

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
let at = { x: 1130, y: 90 };

/** Glide the cursor to the element's centre over about 600 ms, easing in and out. */
async function glide(page: Page, target: Locator, ms = 600) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("demo: target has no box");
  const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const frames = Math.round(ms / 16);
  for (let i = 1; i <= frames; i++) {
    const t = ease(i / frames);
    await page.mouse.move(at.x + (to.x - at.x) * t, at.y + (to.y - at.y) * t);
    await page.waitForTimeout(16);
  }
  at = to;
}

async function tap(page: Page, target: Locator, pause = 450) {
  await glide(page, target);
  await page.waitForTimeout(pause);
  await target.click();
}

/** Close any toast without moving the visible cursor. */
const dismissToasts = (page: Page) =>
  page.evaluate(() => document.querySelectorAll<HTMLButtonElement>('[aria-label="Dismiss notification"]').forEach((b) => b.click()));

test("record demo", async ({ appPage: page }, testInfo) => {
  test.setTimeout(180_000);
  const videoStart = Date.now();
  await page.addInitScript(buildDemoFsScript());
  await page.addInitScript(CURSOR_SCRIPT);
  await page.addInitScript(GUARD_SCRIPT);
  await page.addInitScript(() => localStorage.setItem("harness-kit-theme", "dark"));
  // Marked as already seen: the first-launch usage notice would sit over the grid for the whole clip.
  await page.addInitScript(() => localStorage.setItem("harness-kit-telemetry", JSON.stringify({ noticeShownAt: "2026-01-01T00:00:00.000Z" })));
  await page.goto("/machine");
  await page.getByTestId("cell-mcp-server:github-codex").waitFor();
  // Warm the lazy routes (Profile editor, Marketplace) by visiting them in-app,
  // so their chunks are loaded and no loading screens show in the clip.
  await page.getByRole("link", { name: /^Profile/ }).click();
  await page.getByText("$schema").first().waitFor();
  await page.getByRole("link", { name: /^Marketplace/ }).click();
  await page.getByText("explain", { exact: true }).first().waitFor();
  await page.getByRole("link", { name: /^Machine/ }).click();
  await page.getByTestId("cell-mcp-server:github-codex").waitFor();
  await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(600);
  await page.evaluate(() => { (window as unknown as { __spans: unknown[] }).__spans.length = 0; });
  writeFileSync(join(testInfo.project.outputDir, "start-offset.txt"), String((Date.now() - videoStart) / 1000));

  // 1. Every tool's config in one grid.
  await page.waitForTimeout(1100);
  await still(page, "grid");

  // 2. GitHub is set up differently in Codex: where each copy lives, how they differ.
  await tap(page, page.getByTestId("cell-mcp-server:github-codex"));
  await page.waitForTimeout(1700);
  await still(page, "differs");

  // 3. Postgres is missing from Grok Build: copy it from Claude Code, then rescan.
  await tap(page, page.getByTestId("cell-mcp-server:postgres-grok-build"));
  await page.waitForTimeout(700);
  await still(page, "gap");
  await tap(page, page.getByRole("button", { name: "Apply", exact: true }), 450);
  // Close at once: once the copy lands, the drawer re-plans to the next gap target and
  // shows a note about Claude Desktop. If that note ever renders, the guard at the end
  // fails the run; record again.
  await page.keyboard.press("Escape");
  await still(page, "closing");
  await page.getByText("Copied postgres to Grok Build").waitFor();
  await page.waitForTimeout(500);
  await dismissToasts(page);
  await page.waitForTimeout(100);
  await still(page, "grid-after");

  // 4. Drift: deployed files that no longer match harness.yaml, fixed in one go.
  await tap(page, page.getByRole("tab", { name: /drift/i }));
  await page.getByText("Repairable").first().waitFor();
  await page.waitForTimeout(1500);
  await still(page, "drift");
  await tap(page, page.getByRole("button", { name: /^Fix all/ }), 400);
  await page.waitForTimeout(1000);
  await still(page, "fix-all");
  await tap(page, page.getByRole("dialog").getByRole("button", { name: /^Apply fix/ }), 400);
  await page.getByText("No drift detected").waitFor();
  await page.waitForTimeout(500);
  await still(page, "fixed");

  // 5. The profile behind it all.
  await dismissToasts(page);
  await tap(page, page.getByRole("link", { name: /^Profile/ }));
  await page.getByText("Valid harness.yaml").waitFor();
  await page.getByText("Loading editor").waitFor({ state: "hidden" });
  await page.getByText("$schema").first().waitFor();
  await page.waitForTimeout(1100);
  await still(page, "profile");

  // 6. The plugin catalog.
  await tap(page, page.getByRole("link", { name: /^Marketplace/ }));
  const explain = page.getByText("explain", { exact: true }).first();
  await explain.waitFor();
  await glide(page, explain, 350);
  await explain.click();
  await page.getByText("Structured Code Explainer").first().waitFor();
  await page.waitForTimeout(1400);
  await still(page, "marketplace");

  // Anything that looked like a failure is on screen for only a frame or two: record where,
  // so encode.sh can cut it. A longer stretch would be a jump the viewer notices: fail instead.
  const spans = await page.evaluate(() => {
    const w = window as unknown as { __flush: () => void; __spans: { phrase: string; from: number; to: number }[] };
    w.__flush();
    return w.__spans;
  });
  const MAX_FLASH_MS = 450;
  const tooLong = spans.filter((x) => x.to - x.from > MAX_FLASH_MS);
  expect(tooLong, `unwanted text stayed on screen: ${JSON.stringify(tooLong)}`).toEqual([]);
  const cuts = spans.map((x) => [(x.from - videoStart) / 1000 - 0.25, (x.to - videoStart) / 1000 + 0.25]);
  writeFileSync(join(testInfo.project.outputDir, "cuts.json"), JSON.stringify(cuts));
});
