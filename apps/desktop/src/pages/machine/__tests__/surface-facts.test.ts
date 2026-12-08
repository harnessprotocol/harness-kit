import { describe, expect, it, vi } from "vitest";
import { writesToTrustGatedStore } from "../surface-facts";

// No real surface keeps a gated and an ungated store of one kind and scope,
// so the registry is replaced with one that does.
vi.mock("@harness-kit/core", () => ({
  getSurface: () => ({
    stores: [
      { kind: "mcp-server", scope: "project", path: ".tool/gated.json", trustGated: true },
      { kind: "mcp-server", scope: "project", path: ".tool/open.json" },
    ],
  }),
}));

const write = (path: string) =>
  writesToTrustGatedStore("codex", "mcp-server", "project", [path]);

describe("writesToTrustGatedStore", () => {
  it("is true when the write lands in the trust-gated store", () => {
    expect(write("/p/.tool/gated.json")).toBe(true);
  });

  it("is false when the write lands in the ungated sibling of the same kind and scope", () => {
    expect(write("/p/.tool/open.json")).toBe(false);
  });

  it("is false when no changed path matches a store, or none is given", () => {
    expect(write("/p/elsewhere.json")).toBe(false);
    expect(writesToTrustGatedStore("codex", "mcp-server", "project", [])).toBe(false);
  });
});
