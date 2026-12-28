import { describe, it, expect } from "vitest";
import { gzipSync } from "node:zlib";
import tar from "tar-stream";
import { extractArchive, extractRepoArchive, DEFAULT_CAPS, DEFAULT_REPO_BOUNDS } from "../src/archive.js";

type Spec = { name: string; pax?: Record<string, string>; type?: "file" | "directory" | "symlink" | "link"; body?: Buffer | string; linkname?: string };

async function build(entries: Spec[]): Promise<Uint8Array> {
  const pack = tar.pack();
  const chunks: Buffer[] = [];
  pack.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((r) => pack.on("end", () => r()));
  for (const e of entries) {
    const body = typeof e.body === "string" ? Buffer.from(e.body) : e.body ?? Buffer.alloc(0);
    await new Promise<void>((res, rej) =>
      pack.entry(
        { name: e.name, pax: e.pax, type: e.type ?? "file", linkname: e.linkname, size: e.type === "symlink" || e.type === "link" || e.type === "directory" ? 0 : body.length },
        body.length && (e.type ?? "file") === "file" ? body : undefined,
        (err) => (err ? rej(err) : res()),
      ),
    );
  }
  pack.finalize();
  await done;
  return new Uint8Array(gzipSync(Buffer.concat(chunks)));
}

describe("extractArchive", () => {
  it("strips the top-level prefix and returns files", async () => {
    const tgz = await build([
      { name: "repo-abc/", type: "directory" },
      { name: "repo-abc/SKILL.md", body: "hello" },
      { name: "repo-abc/a/b.txt", body: "x" },
    ]);
    const r = await extractArchive(tgz, DEFAULT_CAPS);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.files.map((f) => f.path).sort()).toEqual(["SKILL.md", "a/b.txt"]);
      expect(Buffer.from(r.files.find((f) => f.path === "SKILL.md")!.bytes).toString()).toBe("hello");
    }
  });

  it("rejects symlink", async () => {
    const r = await extractArchive(await build([{ name: "r-1/ln", type: "symlink", linkname: "/etc/passwd" }]), DEFAULT_CAPS);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toContain("r-1/ln");
  });

  it("rejects hardlink", async () => {
    const r = await extractArchive(await build([{ name: "r-1/hl", type: "link", linkname: "r-1/a" }]), DEFAULT_CAPS);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("r-1/hl");
  });

  it("rejects ../ path", async () => {
    const r = await extractArchive(await build([{ name: "r-1/../../evil", body: "x" }]), DEFAULT_CAPS);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("evil");
  });

  it("rejects absolute path", async () => {
    const r = await extractArchive(await build([{ name: "/etc/evil", body: "x" }]), DEFAULT_CAPS);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("/etc/evil");
  });

  it("rejects backslash and NUL names", async () => {
    const a = await extractArchive(await build([{ name: "r-1/a\\b", body: "x" }]), DEFAULT_CAPS);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.reason).toContain("a");
    const b = await extractArchive(await build([{ name: "r-1/ab", pax: { path: "r-1/a\0b" }, body: "x" }]), DEFAULT_CAPS);
    expect(b.ok).toBe(false);
  });

  it("rejects duplicate paths", async () => {
    const r = await extractArchive(await build([{ name: "r-1/a", body: "1" }, { name: "r-1/a", body: "2" }]), DEFAULT_CAPS);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("r-1/a");
  });

  it("enforces maxFiles", async () => {
    const entries: Spec[] = [];
    for (let i = 0; i < 1001; i++) entries.push({ name: `r-1/f${i}`, body: "x" });
    const r = await extractArchive(await build(entries), DEFAULT_CAPS);
    expect(r).toEqual({ ok: false, reason: "cap:maxFiles" });
  });

  it("enforces maxFileBytes", async () => {
    const r = await extractArchive(await build([{ name: "r-1/big", body: Buffer.alloc(1048577, 1) }]), DEFAULT_CAPS);
    expect(r).toEqual({ ok: false, reason: "cap:maxFileBytes" });
  });

  it("enforces maxTotalBytes", async () => {
    const entries: Spec[] = [];
    for (let i = 0; i < 11; i++) entries.push({ name: `r-1/f${i}`, body: Buffer.alloc(1048576, i) });
    const r = await extractArchive(await build(entries), DEFAULT_CAPS);
    expect(r).toEqual({ ok: false, reason: "cap:maxTotalBytes" });
  });

  it("enforces maxDepth", async () => {
    const ok = Array.from({ length: 15 }, (_, i) => `d${i}`).join("/") + "/f";
    const deep = Array.from({ length: 16 }, (_, i) => `d${i}`).join("/");
    expect((await extractArchive(await build([{ name: `r-1/${ok.split("/").slice(0, 15).join("/")}`, body: "x" }]), DEFAULT_CAPS)).ok).toBe(true);
    const r = await extractArchive(await build([{ name: `r-1/${deep}`, body: "x" }]), DEFAULT_CAPS);
    expect(r).toEqual({ ok: false, reason: "cap:maxDepth" });
  });

  it("rejects a 50 MiB entry without buffering it whole", async () => {
    const tgz = await build([{ name: "r-1/huge", body: Buffer.alloc(50 * 1024 * 1024, 7) }]);
    const before = process.memoryUsage().arrayBuffers;
    let peak = before;
    const t = setInterval(() => (peak = Math.max(peak, process.memoryUsage().arrayBuffers)), 1);
    const r = await extractArchive(tgz, DEFAULT_CAPS);
    clearInterval(t);
    peak = Math.max(peak, process.memoryUsage().arrayBuffers);
    expect(r).toEqual({ ok: false, reason: "cap:maxFileBytes" });
    expect(peak - before).toBeLessThan(20 * 1024 * 1024);
  });

  it("returns ok:false on corrupt input", async () => {
    const r = await extractArchive(new Uint8Array([1, 2, 3, 4]), DEFAULT_CAPS);
    expect(r.ok).toBe(false);
  });
});

describe("extractRepoArchive", () => {
  it("records links and large files instead of failing the repo", async () => {
    const big = Buffer.alloc(DEFAULT_CAPS.maxFileBytes + 1, 1);
    const r = await extractRepoArchive(
      await build([
        { name: "r-1/a/SKILL.md", body: "hi" },
        { name: "r-1/b/ln", type: "symlink", linkname: "/etc/passwd" },
        { name: "r-1/b/hard", type: "link", linkname: "r-1/a/SKILL.md" },
        { name: "r-1/c/demo.gif", body: big },
      ]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.files.map((f) => f.path)).toEqual(["a/SKILL.md"]);
    expect(r.links).toEqual([{ path: "b/ln", type: "symlink" }, { path: "b/hard", type: "hardlink" }]);
    expect(r.large).toEqual([{ path: "c/demo.gif", size: big.length }]);
  });

  it("holds only what `keep` accepts, and lists the rest by size", async () => {
    const tgz = await build([{ name: "r-1/a/SKILL.md", body: "x".repeat(600) }, { name: "r-1/b/blob", body: "y".repeat(600) }]);
    const r = await extractRepoArchive(tgz, { ...DEFAULT_REPO_BOUNDS, keepTotalBytes: 1000 }, (path) => path.endsWith("SKILL.md"));
    expect(r).toMatchObject({ ok: true, unread: [{ path: "b/blob", size: 600 }] });
    if (r.ok) expect(r.files.map((f) => f.path)).toEqual(["a/SKILL.md"]);
    // What it turns down still counts against the repo's total.
    expect(await extractRepoArchive(tgz, { ...DEFAULT_REPO_BOUNDS, maxTotalBytes: 1000 }, () => false)).toEqual({ ok: false, reason: "cap:repoBytes" });
  });

  it("rejects a repo whose kept bytes exceed keepTotalBytes", async () => {
    const r = await extractRepoArchive(
      await build([
        { name: "r-1/a/SKILL.md", body: "x".repeat(600) },
        { name: "r-1/b/SKILL.md", body: "y".repeat(600) },
      ]),
      { ...DEFAULT_REPO_BOUNDS, keepTotalBytes: 1000 },
    );
    expect(r).toEqual({ ok: false, reason: "cap:repoKeptBytes" });
  });

  it("still rejects structural attacks", async () => {
    for (const name of ["r-1/../x", "/abs", "r-1/a\\b"]) {
      expect((await extractRepoArchive(await build([{ name, body: "x" }]))).ok).toBe(false);
    }
    const dup = await extractRepoArchive(await build([{ name: "r-1/x", body: "a" }, { name: "r-1/x", body: "b" }]));
    expect(dup).toMatchObject({ ok: false, reason: expect.stringContaining("duplicate path") });
    const two = await extractRepoArchive(await build([{ name: "r-1/x", body: "a" }, { name: "other-2/y", body: "b" }]));
    expect(two).toMatchObject({ ok: false, reason: expect.stringContaining("outside the archive prefix") });
  });

  it("applies the repo-level bounds", async () => {
    const files = [{ name: "r-1/a", body: "1" }, { name: "r-1/b", body: "2" }];
    expect(await extractRepoArchive(await build(files), { ...DEFAULT_REPO_BOUNDS, maxFiles: 1 })).toEqual({ ok: false, reason: "cap:repoFiles" });
    expect(await extractRepoArchive(await build([{ name: "r-1/a/b/c", body: "x" }]), { ...DEFAULT_REPO_BOUNDS, maxDepth: 2 })).toEqual({ ok: false, reason: "cap:repoDepth" });
    expect(await extractRepoArchive(await build(files), { ...DEFAULT_REPO_BOUNDS, maxTotalBytes: 1 })).toEqual({ ok: false, reason: "cap:repoBytes" });
  });
});

describe("extractArchive prefix", () => {
  it("rejects entries outside the single top-level prefix", async () => {
    const r = await extractArchive(await build([{ name: "r-1/x", body: "a" }, { name: "q-2/y", body: "b" }]), DEFAULT_CAPS);
    expect(r).toMatchObject({ ok: false });
  });
});
