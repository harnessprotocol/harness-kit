// Process entry point for the read API. Importing this file runs nothing: the guard below calls
// main() only when this file is the process's entry script. Runs as the index_reader database
// role, holds no signing or source-host credential, and never logs a query string.
import { realpathSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { createIndexHttpHandler } from "../http.js";
import type { IndexLogEntry } from "../http.js";
import { PostgresIndexRepository } from "../postgres.js";
import type { IndexRepository } from "../repository.js";

export interface ServerHandle {
  server: Server;
  port: number;
  /** Stops accepting connections, drains the open ones, then ends the pool. Safe to call twice. */
  shutdown(): Promise<void>;
}

export interface MainOptions {
  /** Test seam: serve this repository instead of connecting to DATABASE_URL. */
  repo?: IndexRepository;
  /** Close on SIGTERM. Default true. */
  handleSignals?: boolean;
  log?: (entry: IndexLogEntry) => void;
}

const DRAIN_MS = 10_000;

/** Env: DATABASE_URL (index_reader), SIGNING_KEY_ID (no default), PORT (default 8080). */
export async function main(env: NodeJS.ProcessEnv = process.env, options: MainOptions = {}): Promise<ServerHandle> {
  const keyId = env.SIGNING_KEY_ID?.trim();
  if (!keyId) throw new Error("SIGNING_KEY_ID is required");
  const port = env.PORT === undefined || env.PORT === "" ? 8080 : Number(env.PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT must be an integer from 0 to 65535");

  let pool: Pool | undefined;
  let repo = options.repo;
  if (!repo) {
    if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required");
    pool = new Pool({ connectionString: env.DATABASE_URL, max: 10, statement_timeout: 10_000, connectionTimeoutMillis: 10_000 });
    pool.on("error", () => console.error("database pool error"));
    repo = new PostgresIndexRepository(pool);
  }

  const log = options.log ?? ((entry: IndexLogEntry) => console.log(JSON.stringify(entry)));
  const handler = createIndexHttpHandler({ repo, keyId, log });
  const server = createServer((request, response) => void handler(request, response));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, () => {
      server.off("error", reject);
      resolve();
    });
  });

  let closing: Promise<void> | undefined;
  const shutdown = (): Promise<void> =>
    (closing ??= (async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeIdleConnections();
      const force = setTimeout(() => server.closeAllConnections(), DRAIN_MS);
      force.unref();
      await closed;
      clearTimeout(force);
      await pool?.end();
    })());

  if (options.handleSignals ?? true) {
    process.once("SIGTERM", () => {
      shutdown().catch(() => {
        process.exitCode = 1;
      });
    });
  }
  return { server, port: (server.address() as AddressInfo).port, shutdown };
}

function isEntryScript(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isEntryScript()) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "server failed to start");
    process.exitCode = 1;
  });
}
