import { describe, expect, it } from "vitest";
import { mcpRule } from "../src/crawl/curation.js";

const base = { name: "com.acme/tool", installable: true, description: "Searches invoices." };
const rule = (over: Partial<Parameters<typeof mcpRule>[0]>) => mcpRule({ ...base, ...over });

describe("mcpRule", () => {
  it("hides bulk publishers, whatever the case of the namespace", () => {
    expect(rule({ name: "io.github.mrfentmen/x" })).toBe("bulk-publisher");
    expect(rule({ name: "app.apick/x" })).toBe("bulk-publisher");
    expect(rule({ name: "app.apickle/x" })).toBeUndefined();
  });

  it("hides entries reachable only through a tunnel or an IP", () => {
    expect(rule({ remotes: ["https://a1.ngrok-free.app/mcp"] })).toBe("temporary-url");
    expect(rule({ remotes: ["https://8.133.174.91/mcp"] })).toBe("temporary-url");
    expect(rule({ remotes: ["https://a.trycloudflare.com/mcp", "https://acme.com/mcp"] })).toBeUndefined();
    expect(rule({ remotes: ["https://a.trycloudflare.com/mcp"], packaged: true })).toBeUndefined();
    expect(rule({ remotes: ["https://{host}/mcp"] })).toBeUndefined();
  });

  it("hides placeholder and unfinished descriptions only", () => {
    for (const d of ["Description of my MCP server", "Still WiP!", "An MCP server for weather information.", "Still WIP, more soon"]) {
      expect(rule({ description: d })).toBe("placeholder");
    }
    expect(rule({ description: "Saved views and WIP limits for your board." })).toBeUndefined();
  });

  it("keeps a vendor's own server", () => {
    expect(rule({ name: "com.stripe/mcp", description: "MCP server" })).toBe("show");
  });
});
