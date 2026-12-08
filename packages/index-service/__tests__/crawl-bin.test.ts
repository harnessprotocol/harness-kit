import { describe, it, expect, vi } from "vitest";
import { Storage } from "@google-cloud/storage";
import { GcsBlobStore } from "../src/blobs.js";

describe("bin/crawl", () => {
  it("runs nothing on import and refuses to start without its env", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const mod = await import("../src/bin/crawl.js");
    expect(typeof mod.main).toBe("function");
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    await expect(mod.main({})).rejects.toThrow("DATABASE_URL is required");
    await expect(mod.main({ DATABASE_URL: "postgres://x" })).rejects.toThrow("GITHUB_TOKEN is required");
    await expect(mod.main({ DATABASE_URL: "postgres://x", GITHUB_TOKEN: "t" })).rejects.toThrow("ARCHIVE_BUCKET is required");
    log.mockRestore();
    error.mockRestore();
  });
});

describe("GcsBlobStore", () => {
  it("constructs without touching the network", () => {
    expect(new GcsBlobStore(new Storage({ projectId: "test" }), "bucket")).toBeInstanceOf(GcsBlobStore);
  });
});
