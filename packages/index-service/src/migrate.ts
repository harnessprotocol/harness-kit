import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import type { Pool } from "pg";
import { PostgresIndexRepository } from "./postgres.js";

async function migrationsDir(): Promise<string> {
  const here = dirname(fileURLToPath(import.meta.url));
  // Source layout (src/) and bundled layout (dist/) both sit one level below the package root.
  for (const candidate of [resolve(here, "../migrations"), resolve(here, "../../migrations")]) {
    try {
      await readdir(candidate);
      return candidate;
    } catch {
      // Try the next layout.
    }
  }
  throw new Error("migrations directory was not found");
}

/** Applies every migrations/*.sql file in name order, once each. Returns the names applied now. */
export async function applyMigrations(pool: Pool): Promise<string[]> {
  const dir = await migrationsDir();
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    // Serialize concurrent migrators on one advisory lock.
    await client.query("SELECT pg_advisory_lock(727001)");
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const done = new Set(
      (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name),
    );
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(resolve(dir, file), "utf8");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
      applied.push(file);
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(727001)").catch(() => undefined);
    client.release();
  }
  return applied;
}

export async function migrate(connectionString = process.env.DATABASE_URL): Promise<string[]> {
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const repository = PostgresIndexRepository.fromConnectionString(connectionString);
  try {
    return await applyMigrations(repository.pool);
  } finally {
    await repository.pool.end();
  }
}
