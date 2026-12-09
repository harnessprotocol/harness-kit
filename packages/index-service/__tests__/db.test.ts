import { describe, expect, it, vi } from "vitest";
import { createPool, LONG_STATEMENT_MS, SHORT_STATEMENT_MS } from "../src/db.js";

describe("createPool", () => {
  it("sets the connect and statement timeouts and logs pool errors as a constant string", async () => {
    const pool = createPool("postgres://user:secret@127.0.0.1:1/db", { statementTimeoutMs: SHORT_STATEMENT_MS, max: 2 });
    const options = (pool as unknown as { options: Record<string, unknown> }).options;
    expect(options).toMatchObject({ connectionTimeoutMillis: 10_000, statement_timeout: 10_000, max: 2 });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    pool.emit("error", new Error("postgres://user:secret@host failed"));
    expect(error).toHaveBeenCalledWith("database pool error");
    error.mockRestore();
    await pool.end();
    expect(LONG_STATEMENT_MS).toBe(300_000);
  });
});
