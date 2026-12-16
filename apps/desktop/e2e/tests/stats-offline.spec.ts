import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";

test("Stats renders all five charts offline using synthetic history", async ({ page, context }, info) => {
  const root = info.outputPath("history");
  const project = resolve(root, "projects", "-fixture-Widget");
  mkdirSync(project, { recursive: true });
  writeFileSync(resolve(project, "session.jsonl"), JSON.stringify({
    type: "assistant", timestamp: "2020-12-14T14:00:00Z", sessionId: "test",
    message: { model: "claude-sonnet-4-6", usage: { input_tokens: 33, output_tokens: 19 } },
  }) + "\n");
  const output = info.outputPath("report.html");
  execFileSync("python3", [
    resolve("../../plugins/stats/scripts/generate_dashboard.py"),
    "--claude-dir", root, "--start", "2020-12-13", "--end", "2020-12-15",
    "--no-open", "--output", output,
  ]);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("request", request => {
    if (!/^(file|data):/.test(request.url())) errors.push(request.url());
  });
  await context.setOffline(true);
  await page.goto(pathToFileURL(output).href);
  await expect(page.locator("#tbody-sessions")).toContainText("Widget");
  await expect(page.locator("canvas")).toHaveCount(5);
  await expect.poll(() => page.locator("canvas").evaluateAll(nodes => nodes.every(node => {
    const chart = node as HTMLCanvasElement;
    const ctx = chart.getContext("2d");
    return ctx?.getImageData(0, 0, chart.width, chart.height).data.some(value => value !== 0);
  }))).toBe(true);
  expect(errors).toEqual([]);
});
