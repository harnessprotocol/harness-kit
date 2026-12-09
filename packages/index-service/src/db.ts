import { Pool } from "pg";

export interface PoolOptions {
  /** Per-statement limit in milliseconds. */
  statementTimeoutMs: number;
  max?: number;
}

/**
 * The one way the bins open a database pool: a 10 s connect timeout, a statement
 * timeout, and an error handler that logs a constant string (a pg error can carry the
 * connection string, so its message is never printed).
 */
export function createPool(connectionString: string, options: PoolOptions): Pool {
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 10_000,
    statement_timeout: options.statementTimeoutMs,
    ...(options.max !== undefined ? { max: options.max } : {}),
  });
  pool.on("error", () => console.error("database pool error"));
  return pool;
}

/** Statement timeouts: 10 s for the API, admin, signer and scanner; 5 min for the crawl and migrations. */
export const SHORT_STATEMENT_MS = 10_000;
export const LONG_STATEMENT_MS = 5 * 60_000;
