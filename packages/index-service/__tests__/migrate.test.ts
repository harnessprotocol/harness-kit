// A migration has to work on a database that already holds rows: row triggers never fire on an empty one.
import { describe, expect, it } from "vitest";
import { createPool } from "../src/db.js";
import { applyMigrations } from "../src/migrate.js";

const databaseUrl = process.env.INDEX_TEST_DATABASE_URL;
const FIRST_SEEN = "022_scan_first_seen.sql";

describe.skipIf(!databaseUrl)("migrations on a database with stored scans", () => {
  it("backfills first_scanned_at from created_at", async () => {
    const name = `migrate_${process.pid}_${Date.now()}`;
    const url = new URL(databaseUrl!);
    url.pathname = `/${name}`;
    const admin = createPool(databaseUrl!, { max: 1 });
    await admin.query(`CREATE DATABASE ${name}`);
    const pool = createPool(url.toString(), { max: 1 });
    try {
      // Stop short of the migration under test, store a scan, then apply it.
      await pool.query("CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
      await pool.query("INSERT INTO schema_migrations (name) VALUES ($1)", [FIRST_SEEN]);
      await applyMigrations(pool);
      await pool.query(
        "INSERT INTO scans (item_id, digest, report, label, created_at) VALUES ('i', 'd', '{}', 'passed', '2026-01-02T03:04:05Z')",
      );
      await pool.query("DELETE FROM schema_migrations WHERE name = $1", [FIRST_SEEN]);

      await expect(applyMigrations(pool)).resolves.toEqual([FIRST_SEEN]);
      const { rows } = await pool.query("SELECT first_scanned_at = created_at AS kept FROM scans");
      expect(rows).toEqual([{ kept: true }]);
    } finally {
      await pool.end();
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    }
  });
});
