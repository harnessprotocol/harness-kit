import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { MemoryImageStore, publishCover, R2ImageStore, sweepCovers } from "../src/covers.js";
import { pickCover, renderCover } from "../src/crawl/cover.js";
import { MemoryIndexRepository } from "../src/memory.js";
import type { Item } from "../src/types.js";

const text = (path: string, body: string) => ({ path, bytes: new TextEncoder().encode(body) });
const blob = (path: string, size = 20_000) => ({ path, bytes: new Uint8Array(size) });
const LICENSE = text("LICENSE", "MIT License, Copyright (c) someone");
const run = (files: Array<{ path: string; bytes: Uint8Array }>, root = "", links: string[] = []) =>
  pickCover({ files, large: [], links: links.map((path) => ({ path, type: "symlink" as const })) }, "o/r", root);
const pick = (readme: string, ...more: Array<{ path: string; bytes: Uint8Array }>) =>
  run([text("README.md", readme), LICENSE, blob("assets/hero.png"), ...more]);

let png: Uint8Array;
beforeAll(async () => {
  png = new Uint8Array(await sharp(randomBytes(1200 * 600 * 3), { raw: { width: 1200, height: 600, channels: 3 } }).png().toBuffer());
});

describe("pickCover", () => {
  it("takes the first README image that is a file in the repo, with the license and notice", () => {
    const found = pick('![b](https://img.shields.io/x.png) <img src="./assets/hero.png">', text("NOTICE", "notice text"));
    expect(found?.path).toBe("assets/hero.png");
    expect(found?.licenseText).toContain("Copyright (c) someone");
    expect(found?.licenseText).toContain("notice text");
  });

  it("reads an item folder's README, and this repo's own absolute links", () => {
    const files = [LICENSE, text("plugins/p/README.md", "![x](https://raw.githubusercontent.com/O/R/main/plugins/p/hero.png)"), blob("plugins/p/hero.png")];
    expect(run(files, "plugins/p")?.path).toBe("plugins/p/hero.png");
    expect(run(files)).toBeUndefined();
  });

  it("copies nothing without a license file", () => {
    expect(run([text("README.md", "![x](hero.png)"), blob("hero.png")])).toBeUndefined();
  });

  it("copies nothing from a folder with its own license", () => {
    expect(pick("![x](assets/hero.png)", text("assets/LICENSE.txt", "all rights reserved"))).toBeUndefined();
    expect(pick("![x](assets/hero.png)", text("assets/hero.png.license", "all rights reserved"))).toBeUndefined();
  });

  it("copies nothing where the license may differ by path", () => {
    const x = "![x](assets/hero.png)";
    for (const other of ["LICENSE-ASSETS", "REUSE.toml", ".reuse/dep5", "LICENSES/CC-BY-NC-4.0.txt"])
      expect(pick(x, text(other, "other terms")), other).toBeUndefined();
    expect(run([text("README.md", x), LICENSE, blob("assets/hero.png")], "", ["assets/LICENSE"])).toBeUndefined();
    const nested = [LICENSE, text("p/README.md", "![x](/assets/hero.png)"), text("p/LICENSE", "other"), blob("assets/hero.png")];
    expect(run(nested, "p")).toBeUndefined();
    expect(pick(x, text("LICENSE-APACHE", "Apache"))?.path).toBe("assets/hero.png");
  });

  it.each([
    "![x](https://github.com/user-attachments/assets/84fca9a6-0b2b-4927-8f48-f3ce194a5c47)",
    "![x](https://evil.example/pixel.png)",
    "![x](https://raw.githubusercontent.com/other/repo/main/assets/hero.png)",
    "![x](../assets/hero.png)",
    "![x](%zz.png)",
    "![x](assets/hero.svg)",
    "![x](assets/missing.png)",
    "no image",
  ])("finds nothing in %s", (readme) => {
    expect(pick(readme, blob("assets/hero.svg"))).toBeUndefined();
  });

  it("stays quick on a README built to make the search backtrack", () => {
    const start = Date.now();
    expect(pick("![".repeat(60_000) + "<img ".repeat(30_000))).toBeUndefined();
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it("passes over a picture larger than 1 MiB", () => {
    expect(pick("![a](a.png)", blob("a.png", 1024 * 1024 + 1))).toBeUndefined();
  });

});

describe("renderCover", () => {
  it("makes a small WebP", async () => {
    const meta = await sharp((await renderCover(png))!).metadata();
    expect([meta.format, meta.width, meta.height, meta.exif]).toEqual(["webp", 800, 400, undefined]);
  });

  it("refuses what is not a picture it can show", async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500"/>');
    const icon = new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: "#000" } }).png().toBuffer());
    for (const bytes of [svg, icon, new Uint8Array(100)]) expect(await renderCover(bytes)).toBeUndefined();
  });
});

describe("publishing and removing copies", () => {
  const item: Item = { id: "gh:o/r", kind: "plugin", name: "r", description: "", repo: "o/r", sources: ["gh:o/r"], license: "MIT", firstSeen: "2026-01-01T00:00:00Z", status: "active" };
  const source = () => ({ path: "hero.png", bytes: png, licenseText: "MIT" });
  const written = new Date("2026-12-01T00:00:00Z");
  const later = new Date("2026-12-01T02:00:00Z");
  const publish = async () => {
    const repo = new MemoryIndexRepository();
    const images = new MemoryImageStore();
    const cover = (await publishCover(repo, images, { id: item.id, repo: "o/r", license: "MIT", source: source() }, undefined, written))!;
    await repo.upsertItem({ ...item, cover });
    return { repo, images, cover };
  };

  it("stores the picture with its license, and keeps both while the item is listed", async () => {
    const { repo, images, cover } = await publish();
    expect([...images.objects.keys()].sort()).toEqual([cover.key, cover.licenseKey].sort());
    expect(await sweepCovers(repo, images, later)).toEqual({ removed: 0, failed: 0 });
  });

  it.each([
    ["delisted", { status: "delisted" as const }],
    ["missing", { status: "missing" as const }],
  ])("deletes them once the item is %s", async (_name, change) => {
    const { repo, images, cover } = await publish();
    await repo.upsertItem({ ...item, cover, ...change });
    expect(await sweepCovers(repo, images, later)).toEqual({ removed: 2, failed: 0 });
    expect(images.objects.size).toBe(0);
    expect((await repo.getItem(item.id))?.cover).toBeUndefined();
  });

  it("leaves a file that was just written, which another run may not have saved yet", async () => {
    const { repo, images } = await publish();
    await repo.upsertItem(item);
    expect(await sweepCovers(repo, images, written)).toEqual({ removed: 0, failed: 0 });
  });

  it("keeps the record of a file it could not delete, to try again", async () => {
    const { repo, images } = await publish();
    await repo.upsertItem(item);
    const broken = Object.assign(Object.create(images), { delete: async () => Promise.reject(new Error("down")) });
    expect(await sweepCovers(repo, broken, later)).toEqual({ removed: 0, failed: 2 });
    expect(await repo.staleCovers(10, "2027-01-01T00:00:00Z")).toHaveLength(2);
  });
});

describe("R2ImageStore", () => {
  const config = { endpoint: "https://acc.r2.cloudflarestorage.com", bucket: "b", accessKeyId: "id", secretAccessKey: "secret", publicUrl: "https://images.example" };

  it("signs its requests, and treats deleting a missing key as done", async () => {
    const seen: Request[] = [];
    const store = new R2ImageStore(config, (async (req: Request) => {
      seen.push(req);
      return new Response(null, { status: req.method === "DELETE" ? 404 : 200 });
    }) as typeof fetch);
    await store.put("covers/a/b.webp", new Uint8Array([1]), "image/webp");
    await store.delete("covers/a/b.webp");
    expect(seen.map((r) => [r.method, r.url])).toEqual([
      ["PUT", "https://acc.r2.cloudflarestorage.com/b/covers/a/b.webp"],
      ["DELETE", "https://acc.r2.cloudflarestorage.com/b/covers/a/b.webp"],
    ]);
    expect(seen[0]!.headers.get("authorization")).toContain("AWS4-HMAC-SHA256");
    expect(store.url("covers/a/b.webp")).toBe("https://images.example/covers/a/b.webp");
  });

  it("reports a refused write by status only", async () => {
    const store = new R2ImageStore(config, (async () => new Response("secret detail", { status: 403 })) as typeof fetch);
    await expect(store.put("k", new Uint8Array(), "text/plain")).rejects.toThrow("image store PUT failed: 403");
  });
});
