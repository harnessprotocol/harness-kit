import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  STATE_SCHEMA_VERSION,
  STATE_VERSION_PROBES,
  resolveRenamedSurfaceId,
  stateSchemaStatements,
  surfaceSpellings,
} from "@harness-kit/core";
import type {
  CachedDefinitions,
  DriftAcknowledgement,
  DriftAcknowledgementKey,
  ObservationSnapshot,
  ObservationSnapshotMeta,
  PluginInstallRecord,
  StateStore,
  StoredResource,
  SurfaceId,
  TransactionRecord,
  SurfaceScope,
} from "@harness-kit/core";

/**
 * SQLite-backed StateStore (design.md §4, D3/D4, Task 12). The CLI's driver
 * for the core StateStore interface — core stays driver-free; the desktop
 * bridges the ledger half of this same database via Tauri commands backed by
 * rusqlite.
 *
 * Concurrency: the db is SHARED between the CLI and the desktop app, so we
 * open in WAL mode with a busy timeout, and every write is one short
 * transaction (WAL discipline: readers never block, writers queue briefly).
 */

/**
 * Resolve the shared state db path, `~/.harness/harness.db`, creating its
 * directory when missing (same home resolution convention as
 * registry-client.ts's AUTH_PATH).
 *
 * `HARNESS_STATE_PATH` overrides the whole path. The state db is shared
 * between the CLI and the desktop app, so tests, CI, and anyone running two
 * checkouts against separate machine state need a way to point elsewhere
 * without touching the real one. The override names the FILE, not its
 * directory, so a caller can keep several databases side by side.
 */
export function defaultStatePath(): string {
  const override = process.env.HARNESS_STATE_PATH?.trim();
  if (override) {
    const path = resolve(override);
    tightenDirectory(dirname(path));
    return path;
  }
  const dir = resolve(homedir(), ".harness");
  tightenDirectory(dir);
  return resolve(dir, "harness.db");
}

/** Create a state directory if absent and keep it owner-only. */
function tightenDirectory(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // mkdir's mode only applies on creation — tighten a pre-existing dir too.
  // Best-effort: chmod is meaningless on Windows and may fail on exotic
  // filesystems; state must still open.
  if (process.platform !== "win32") {
    try {
      chmodSync(dir, 0o700);
    } catch {
      // best effort
    }
  }
}

interface ObservationRow {
  id: number;
  observed_at: string;
  platform: string;
  project_root: string | null;
  home_root: string;
}

interface ResourceRow {
  surface: string;
  kind: string;
  identity_key: string;
  name: string;
  scope: string;
  digest: string;
  canonical_form: string;
  provenance_file: string;
  provenance_format: string;
  needs_confirmation: number;
}

/** Decode a recorded file list, degrading to empty rather than throwing. */
function parseFileList(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export class SqliteStateStore implements StateStore {
  private readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
    // busy_timeout FIRST: the WAL conversion needs an exclusive lock, and a
    // timeout set afterwards cannot help the statement that establishes it.
    // (The conversion still returns SQLITE_BUSY without honouring the timeout
    // under real contention, which is why the desktop side skips it when the
    // file is already in WAL — journal mode is durable, so one process
    // succeeding is enough.)
    this.db.exec("PRAGMA busy_timeout=5000");
    this.db.exec("PRAGMA journal_mode=WAL");
    this.db.exec("PRAGMA foreign_keys=ON");
    this.migrate();
  }

  /**
   * Opens (creating if absent) the db at `path` and migrates it to v1.
   *
   * node:sqlite is imported lazily HERE, not at module top level: a static
   * import makes every CLI command (validate/compile/--help) print Node's
   * "SQLite is an experimental feature" warning to stderr. With the dynamic
   * import the warning appears only when the state store is actually used.
   * The type-only import above erases at build time and does not trigger it.
   */
  static async open(path: string): Promise<SqliteStateStore> {
    const { DatabaseSync: Database } = await import("node:sqlite");
    const store = new SqliteStateStore(new Database(path));
    // Best-effort permission tightening — the db caches observed canonical
    // forms. POSIX only; Windows has no meaningful chmod.
    if (process.platform !== "win32") {
      try {
        chmodSync(path, 0o600);
      } catch {
        // best effort
      }
    }
    return store;
  }

  /** Bring the db up to STATE_SCHEMA_VERSION, keyed off meta.schema_version. Idempotent. */
  private migrate(): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec("CREATE TABLE IF NOT EXISTS meta (schema_version INTEGER NOT NULL)");
      const row = this.db.prepare("SELECT schema_version FROM meta").get() as
        | { schema_version: number }
        | undefined;
      // A missing version ROW is ambiguous: a fresh database looks identical
      // to one whose meta was lost, and the v2 step opens with
      // DROP TABLE transactions. Ask the tables themselves before believing 0
      // — the same guard harness_state.rs applies, from the same source.
      const version = row?.schema_version ?? this.detectVersion();
      // Statements come from core so the desktop's Rust implementation runs
      // the same DDL rather than a hand-copied second version of it.
      for (const statement of stateSchemaStatements(version)) this.db.exec(statement);
      // Always leave meta stating the truth, including when the version was
      // inferred rather than read: detecting a damaged meta and then leaving
      // it damaged just hands the next process the same landmine.
      this.db.exec("DELETE FROM meta");
      this.db.prepare("INSERT INTO meta (schema_version) VALUES (?)").run(
        Math.max(version, STATE_SCHEMA_VERSION),
      );
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Infer the schema version from what exists on disk, for a database whose
   * `meta` carries no row. Probes are ordered highest-first.
   */
  private detectVersion(): number {
    for (const probe of STATE_VERSION_PROBES) {
      try {
        const row = this.db.prepare(probe.sql).get() as Record<string, number> | undefined;
        const matched = row ? Object.values(row)[0] : 0;
        if (typeof matched === "number" && matched > 0) return probe.version;
      } catch {
        // A probe that cannot run tells us nothing; try the next.
      }
    }
    return 0;
  }

  async recordObservation(
    meta: ObservationSnapshotMeta,
    resources: StoredResource[],
  ): Promise<number> {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const inserted = this.db
        .prepare(
          "INSERT INTO observations (observed_at, platform, project_root, home_root) VALUES (?, ?, ?, ?)",
        )
        .run(meta.observedAt, meta.platform, meta.projectRoot, meta.homeRoot);
      const observationId = Number(inserted.lastInsertRowid);

      const insertResource = this.db.prepare(
        `INSERT INTO observed_resources
          (observation_id, surface, kind, identity_key, name, scope, digest,
           canonical_form, provenance_file, provenance_format, needs_confirmation)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const resource of resources) {
        insertResource.run(
          observationId,
          resource.surface,
          resource.kind,
          resource.identityKey,
          resource.name,
          resource.scope,
          resource.digest,
          JSON.stringify(resource.canonicalForm ?? null),
          resource.provenance.file,
          resource.provenance.formatId,
          resource.needsConfirmation ? 1 : 0,
        );
      }
      this.db.exec("COMMIT");
      return observationId;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async latestObservation(): Promise<ObservationSnapshot | null> {
    const snapshot = this.db
      .prepare(
        "SELECT id, observed_at, platform, project_root, home_root FROM observations ORDER BY id DESC LIMIT 1",
      )
      .get() as ObservationRow | undefined;
    if (!snapshot) return null;

    const rows = this.db
      .prepare(
        `SELECT surface, kind, identity_key, name, scope, digest, canonical_form,
                provenance_file, provenance_format, needs_confirmation
         FROM observed_resources WHERE observation_id = ? ORDER BY id`,
      )
      .all(snapshot.id) as unknown as ResourceRow[];

    return {
      id: snapshot.id,
      meta: {
        observedAt: snapshot.observed_at,
        platform: snapshot.platform,
        projectRoot: snapshot.project_root,
        homeRoot: snapshot.home_root,
      },
      resources: rows.map((row) => ({
        surface: resolveRenamedSurfaceId(row.surface) as StoredResource["surface"],
        kind: row.kind as StoredResource["kind"],
        identityKey: row.identity_key,
        name: row.name,
        scope: row.scope as StoredResource["scope"],
        digest: row.digest,
        canonicalForm: JSON.parse(row.canonical_form) as unknown,
        provenance: {
          file: row.provenance_file,
          formatId: row.provenance_format as StoredResource["provenance"]["formatId"],
        },
        ...(row.needs_confirmation ? { needsConfirmation: true as const } : {}),
      })),
    };
  }

  async getCachedDefinitions(): Promise<CachedDefinitions | null> {
    const row = this.db
      .prepare(
        "SELECT bundle_number, fetched_at, payload_b64, signature_b64 FROM definitions_cache WHERE id = 1",
      )
      .get() as
      | { bundle_number: number; fetched_at: string; payload_b64: string; signature_b64: string }
      | undefined;
    if (!row) return null;
    try {
      return {
        bundleNumber: row.bundle_number,
        fetchedAt: row.fetched_at,
        payload: fromBase64(row.payload_b64),
        signature: fromBase64(row.signature_b64),
      };
    } catch {
      // Undecodable base64 means a corrupt row, which is exactly what the
      // re-verification step would reject anyway. Report "no cache" rather
      // than throwing on a path whose whole purpose is degrading.
      return null;
    }
  }

  async putCachedDefinitions(entry: CachedDefinitions): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO definitions_cache (id, bundle_number, fetched_at, payload_b64, signature_b64)
         VALUES (1, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           bundle_number = excluded.bundle_number,
           fetched_at = excluded.fetched_at,
           payload_b64 = excluded.payload_b64,
           signature_b64 = excluded.signature_b64`,
      )
      .run(entry.bundleNumber, entry.fetchedAt, toBase64(entry.payload), toBase64(entry.signature));
  }

  async getHighestBundleNumber(): Promise<number | null> {
    const row = this.db
      .prepare("SELECT highest_bundle_number FROM definitions_history WHERE id = 1")
      .get() as { highest_bundle_number: number } | undefined;
    return row?.highest_bundle_number ?? null;
  }

  async recordBundleNumber(bundleNumber: number, at: string): Promise<void> {
    // MAX in the UPDATE, so a lower number can never lower the floor — an
    // anti-rollback floor that a later write can walk backwards is not a
    // floor. The guard lives in SQL rather than in a read-then-write so two
    // concurrent processes cannot interleave past it.
    this.db
      .prepare(
        `INSERT INTO definitions_history (id, highest_bundle_number, updated_at)
         VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           highest_bundle_number = MAX(definitions_history.highest_bundle_number, excluded.highest_bundle_number),
           updated_at = excluded.updated_at`,
      )
      .run(bundleNumber, at);
  }

  async getFingerprint(surface: SurfaceId, scope: SurfaceScope): Promise<string | null> {
    // Rows written before the cursor/windsurf renames keep their legacy id;
    // read them through the alias instead of rewriting them. The most
    // recently updated spelling wins.
    const spellings = surfaceSpellings(surface);
    const row = this.db
      .prepare(
        `SELECT digest FROM fingerprints
          WHERE surface IN (${spellings.map(() => "?").join(", ")}) AND scope = ?
          ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(...spellings, scope) as { digest: string } | undefined;
    return row?.digest ?? null;
  }

  async setFingerprint(surface: SurfaceId, scope: SurfaceScope, digest: string): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO fingerprints (surface, scope, digest, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(surface, scope) DO UPDATE SET
           digest = excluded.digest,
           updated_at = excluded.updated_at`,
      )
      .run(resolveRenamedSurfaceId(surface), scope, digest, new Date().toISOString());
  }

  async recordPluginInstall(record: PluginInstallRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO plugin_installs (surface, plugin, manifest_digest, files, installed_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        resolveRenamedSurfaceId(record.surface),
        record.plugin,
        record.manifestDigest,
        JSON.stringify(record.files),
        record.installedAt,
      );
  }

  async listPluginInstalls(surface: SurfaceId): Promise<PluginInstallRecord[]> {
    const spellings = surfaceSpellings(surface);
    const rows = this.db
      .prepare(
        `SELECT surface, plugin, manifest_digest, files, installed_at
         FROM plugin_installs WHERE surface IN (${spellings.map(() => "?").join(", ")}) ORDER BY id DESC`,
      )
      .all(...spellings) as Array<{
      surface: string;
      plugin: string;
      manifest_digest: string;
      files: string;
      installed_at: string;
    }>;
    return rows.map((row) => ({
      surface: resolveRenamedSurfaceId(row.surface) as SurfaceId,
      plugin: row.plugin,
      manifestDigest: row.manifest_digest,
      // A row whose files column is not a JSON array is a corrupt record, not
      // a reason to fail the read — an empty list means "we know of no files
      // to remove", which is the safe answer for an uninstall to act on.
      files: parseFileList(row.files),
      installedAt: row.installed_at,
    }));
  }

  async acknowledgeDrift(record: DriftAcknowledgement): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO drift_acknowledgements
           (scope_root, adapter, path, harness_name, slot, acknowledged_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(scope_root, adapter, path, harness_name, slot)
         DO UPDATE SET acknowledged_at = excluded.acknowledged_at`,
      )
      .run(
        record.scopeRoot,
        resolveRenamedSurfaceId(record.adapter),
        record.path,
        record.harnessName,
        record.slot,
        record.acknowledgedAt,
      );
  }

  async unacknowledgeDrift(key: DriftAcknowledgementKey): Promise<void> {
    // Withdraw the acknowledgement under every spelling of the adapter id: a
    // row stored before the cursor rename keeps its legacy id.
    const spellings = surfaceSpellings(key.adapter);
    this.db
      .prepare(
        `DELETE FROM drift_acknowledgements
         WHERE scope_root = ? AND adapter IN (${spellings.map(() => "?").join(", ")})
           AND path = ? AND harness_name = ? AND slot = ?`,
      )
      .run(key.scopeRoot, ...spellings, key.path, key.harnessName, key.slot);
  }

  async listDriftAcknowledgements(): Promise<DriftAcknowledgement[]> {
    const rows = this.db
      .prepare(
        `SELECT scope_root, adapter, path, harness_name, slot, acknowledged_at
         FROM drift_acknowledgements ORDER BY acknowledged_at DESC`,
      )
      .all() as Array<{
      scope_root: string;
      adapter: string;
      path: string;
      harness_name: string;
      slot: string;
      acknowledged_at: string;
    }>;
    return rows.map((row) => ({
      scopeRoot: row.scope_root,
      adapter: resolveRenamedSurfaceId(row.adapter),
      path: row.path,
      harnessName: row.harness_name,
      slot: row.slot,
      acknowledgedAt: row.acknowledged_at,
    }));
  }

  async recordTransaction(record: TransactionRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO transactions
           (transaction_id, applied_at, roots, manifest_path, manifest_root, backup_dir, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(transaction_id) DO UPDATE SET
           applied_at = excluded.applied_at,
           roots = excluded.roots,
           manifest_path = excluded.manifest_path,
           manifest_root = excluded.manifest_root,
           backup_dir = excluded.backup_dir,
           payload = excluded.payload`,
      )
      .run(
        record.transactionId,
        record.appliedAt,
        JSON.stringify(record.roots),
        record.manifestPath,
        record.manifestRoot,
        record.backupDir,
        JSON.stringify({
          surfaces: record.surfaces,
          kinds: record.kinds,
          identityKeys: record.identityKeys,
        }),
      );
  }

  async listTransactions(limit?: number): Promise<TransactionRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT transaction_id, applied_at, roots, manifest_path, manifest_root, backup_dir, payload
           FROM transactions
          ORDER BY applied_at DESC, id DESC
          ${limit === undefined ? "" : "LIMIT ?"}`,
      )
      .all(...(limit === undefined ? [] : [limit])) as Array<{
      transaction_id: string;
      applied_at: string;
      roots: string;
      manifest_path: string;
      manifest_root: string;
      backup_dir: string;
      payload: string;
    }>;
    return rows.map((row) => {
      const payload = JSON.parse(row.payload) as Pick<
        TransactionRecord,
        "surfaces" | "kinds" | "identityKeys"
      >;
      return {
        transactionId: row.transaction_id,
        appliedAt: row.applied_at,
        roots: JSON.parse(row.roots) as TransactionRecord["roots"],
        manifestPath: row.manifest_path,
        manifestRoot: row.manifest_root,
        backupDir: row.backup_dir,
        surfaces: payload.surfaces.map((id) => resolveRenamedSurfaceId(id) as SurfaceId),
        kinds: payload.kinds,
        identityKeys: payload.identityKeys,
      };
    });
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

/** Bytes ↔ base64 for the definitions cache columns (see schema v4). */
function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function fromBase64(value: string): Uint8Array {
  const bytes = new Uint8Array(Buffer.from(value, "base64"));
  // Buffer.from is lenient: it silently drops invalid characters instead of
  // throwing, so a corrupt row would decode to the wrong bytes rather than
  // failing. Re-encoding and comparing is what actually detects that.
  if (Buffer.from(bytes).toString("base64") !== value) {
    throw new Error("definitions cache column is not valid base64");
  }
  return bytes;
}
