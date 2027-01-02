import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Busy, SharedReads } from "../src/http/shared-reads.js";

/** A read that finishes when told to. */
function held<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}

describe("SharedReads", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("reads once for everyone asking together, and again after a minute without making anyone wait", async () => {
    const reads = new SharedReads();
    let n = 0;
    const read = async () => ++n;
    expect(await Promise.all([reads.get("page", "a", read), reads.get("page", "a", read), reads.get("page", "b", read)])).toEqual([1, 1, 2]);
    expect(await reads.get("page", "a", read)).toBe(1);
    vi.advanceTimersByTime(60_000);
    const slow = held<number>();
    expect(await reads.get("page", "a", () => slow.promise)).toBe(1);
    expect(await reads.get("page", "a", read)).toBe(1);
    slow.resolve(9);
    await vi.advanceTimersByTimeAsync(0);
    expect(await reads.get("page", "a", read)).toBe(9);
    vi.advanceTimersByTime(5 * 60_000);
    expect(await reads.get("page", "a", read)).toBe(3);
  });

  it("gives the last answer while reads fail, for five minutes, and never keeps a failure", async () => {
    const reads = new SharedReads();
    const fail = async (): Promise<string> => Promise.reject(new Error("down"));
    await expect(reads.get("page", "a", fail)).rejects.toThrow("down");
    expect(await reads.get("page", "a", async () => "good")).toBe("good");
    vi.advanceTimersByTime(4 * 60_000);
    expect(await reads.get("page", "a", fail)).toBe("good");
    vi.advanceTimersByTime(60_000);
    await expect(reads.get("page", "a", fail)).rejects.toThrow("down");
  });

  it("does not let deep pages or searches hold up the others", async () => {
    const reads = new SharedReads();
    const slow = [held<string>(), held<string>()];
    const started: number[] = [];
    const deep = slow.map((h, i) => reads.get("deep", `deep${i}`, () => (started.push(i), h.promise)));
    for (let i = 0; i < 60; i++) reads.get("search", `q${i}`, () => new Promise(() => {})).catch(() => {});
    expect(await reads.get("page", "first", async () => "page")).toBe("page");
    expect(started).toEqual([0]);
    slow[0]!.reject(new Error("timeout"));
    await expect(deep[0]).rejects.toThrow("timeout");
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual([0, 1]);
    slow[1]!.resolve("ok");
    expect(await deep[1]).toBe("ok");
  });

  it("turns a read away when it waited too long or too many wait, then recovers", async () => {
    const reads = new SharedReads();
    const first = held<string>();
    const running = reads.get("deep", "0", () => first.promise);
    const waiting = Array.from({ length: 50 }, (_, i) => reads.get("deep", `w${i}`, async () => "late").catch((e: unknown) => e));
    await expect(reads.get("deep", "over", async () => "x")).rejects.toBeInstanceOf(Busy);
    await vi.advanceTimersByTimeAsync(8_000);
    for (const r of await Promise.all(waiting)) expect(r).toBeInstanceOf(Busy);
    first.resolve("done");
    expect(await running).toBe("done");
    expect(await reads.get("deep", "next", async () => "y")).toBe("y");
  });

  it("keeps the answers people ask for, and a bounded number of them", async () => {
    const reads = new SharedReads();
    let n = 0;
    const read = async () => ++n;
    await reads.get("deep", "popular", read);
    for (let i = 0; i < 40; i++) {
      await reads.get("deep", String(i), read);
      expect(await reads.get("deep", "popular", read)).toBe(1);
    }
    const before = n;
    await reads.get("deep", "0", read);
    expect(n).toBe(before + 1);
  });
});
