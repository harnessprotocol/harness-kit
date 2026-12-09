import { Pool } from "pg";
import type { PoolClient, QueryResult, QueryResultRow } from "pg";
import type { IndexRepository } from "./repository.js";
import type {
  BlockEntry,
  CrawlState,
  FlagName,
  Flags,
  IndexEvent,
  IndexEventType,
  Item,
  ItemKind,
  ItemSkip,
  ItemStatus,
  ScanJob,
  ScanRecord,
  ScanSummary,
  SearchQuery,
  SignableVersion,
  SignatureKind,
  StoredSignature,
  Version,
} from "./types.js";

const iso = (value: Date | string): string => new Date(value).toISOString();

const count = (v: string | null): number => (v === null ? Number.NaN : Number(v));

interface ItemRow {
  id: string;
  kind: ItemKind;
  name: string;
  description: string;
  repo: string | null;
  path: string | null;
  sources: string[];
  license: string | null;
  stars: number | null;
  first_seen: Date | string;
  last_activity: Date | string | null;
  status: ItemStatus;
  delist_reason: string | null;
  excerpt: string | null;
  last_skip: ItemSkip | null;
}

function itemFromRow(r: ItemRow): Item {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    description: r.description,
    ...(r.repo !== null ? { repo: r.repo } : {}),
    ...(r.path !== null ? { path: r.path } : {}),
    sources: r.sources,
    ...(r.license !== null ? { license: r.license } : {}),
    ...(r.stars !== null ? { stars: r.stars } : {}),
    firstSeen: iso(r.first_seen),
    ...(r.last_activity ? { lastActivity: iso(r.last_activity) } : {}),
    status: r.status,
    ...(r.delist_reason !== null ? { delistReason: r.delist_reason } : {}),
    ...(r.excerpt !== null ? { excerpt: r.excerpt } : {}),
    ...(r.last_skip !== null ? { lastSkip: r.last_skip } : {}),
  };
}

const ITEM_COLUMNS =
  "id, kind, name, description, repo, path, sources, license, stars, first_seen, last_activity, status, delist_reason, excerpt, last_skip";

interface EventRow {
  seq: number;
  at: Date | string;
  type: IndexEventType;
  item_id: string;
  digest: string | null;
  reason: string | null;
}

function eventFromRow(r: EventRow): IndexEvent {
  return {
    seq: Number(r.seq),
    at: iso(r.at),
    type: r.type,
    itemId: r.item_id,
    ...(r.digest !== null ? { digest: r.digest } : {}),
    ...(r.reason !== null ? { reason: r.reason } : {}),
  };
}

const FLAG_KEYS: Record<FlagName, string> = {
  crawlPaused: "crawl_paused",
  firstPartyOnly: "first_party_only",
};

const VERSION_COLUMNS = "item_id, digest, commit, installed_digest, files, indexed_at";

function versionFromRow(r: any): Version {
  return {
    itemId: r.item_id,
    digest: r.digest,
    ...(r.commit !== null ? { commit: r.commit } : {}),
    installedDigest: r.installed_digest,
    files: r.files,
    indexedAt: iso(r.indexed_at),
  };
}

/**
 * The digest of the item's newest new-item or new-version event, else its newest version by
 * insertion. new-item counts: a repo re-registered under a known name starts over with one,
 * and the old owner's new-version events must not stay current. $1 is the item id.
 */
const CURRENT_DIGEST_SQL = `coalesce(
  (SELECT digest FROM events WHERE item_id = $1 AND type IN ('new-item', 'new-version') AND digest IS NOT NULL ORDER BY seq DESC LIMIT 1),
  (SELECT digest FROM versions WHERE item_id = $1 ORDER BY n DESC LIMIT 1))`;

interface Queryable {
  query<R extends QueryResultRow = any>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
}

export class PostgresIndexRepository implements IndexRepository {
  constructor(
    readonly pool: Pool,
    private readonly db: Queryable = pool,
    private readonly staleClaimMs: number = 900_000,
  ) {}

  /** Runs every method on one client, e.g. inside a transaction after SET LOCAL ROLE. */
  onClient(client: PoolClient): PostgresIndexRepository {
    return new PostgresIndexRepository(this.pool, client, this.staleClaimMs);
  }

  static fromConnectionString(connectionString: string): PostgresIndexRepository {
    return new PostgresIndexRepository(new Pool({ connectionString }));
  }

  async upsertItem(item: Item): Promise<void> {
    await this.db.query(
      `INSERT INTO items (${ITEM_COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         kind = EXCLUDED.kind, name = EXCLUDED.name, description = EXCLUDED.description,
         repo = EXCLUDED.repo, path = EXCLUDED.path, sources = EXCLUDED.sources,
         license = EXCLUDED.license, stars = EXCLUDED.stars, last_activity = EXCLUDED.last_activity,
         status = EXCLUDED.status, delist_reason = EXCLUDED.delist_reason, excerpt = EXCLUDED.excerpt,
         last_skip = EXCLUDED.last_skip`,
      [
        item.id, item.kind, item.name, item.description, item.repo ?? null, item.path ?? null,
        item.sources, item.license ?? null, item.stars ?? null, item.firstSeen,
        item.lastActivity ?? null, item.status, item.delistReason ?? null, item.excerpt ?? null,
        item.lastSkip ? JSON.stringify(item.lastSkip) : null,
      ],
    );
  }

  async getItem(id: string): Promise<Item | null> {
    const result = await this.db.query<ItemRow>(`SELECT ${ITEM_COLUMNS} FROM items WHERE id = $1`, [id]);
    return result.rows[0] ? itemFromRow(result.rows[0]) : null;
  }

  async searchItems(q: SearchQuery): Promise<{ items: Item[]; total: number }> {
    const text = q.q?.trim() ?? "";
    const params: unknown[] = [text, q.kind ?? null, q.idScope ?? null];
    const where = `status = 'active'
      AND ($2::text IS NULL OR kind = $2)
      AND ($3::text IS NULL OR id = $3 OR starts_with(id, $3 || '/'))
      AND ($1 = '' OR search @@ plainto_tsquery('simple', $1))`;
    const total = await this.db.query<{ n: string }>(`SELECT count(*) AS n FROM items WHERE ${where}`, params);
    const rows = await this.db.query<ItemRow>(
      `SELECT ${ITEM_COLUMNS} FROM items WHERE ${where}
       ORDER BY (CASE WHEN $1 <> '' AND lower(name) = lower($1) THEN 1000 ELSE 0 END
               + CASE WHEN $1 <> '' AND position(lower($1) in lower(name)) > 0 THEN 100 ELSE 0 END
               + ln(1 + coalesce(stars, 0))
               + CASE WHEN last_activity > now() - interval '90 days' THEN 1 ELSE 0 END) DESC,
                id COLLATE "C"
       LIMIT $4 OFFSET $5`,
      [...params, q.limit, q.offset],
    );
    return { items: rows.rows.map(itemFromRow), total: Number(total.rows[0]?.n ?? 0) };
  }

  async addVersion(v: Version): Promise<boolean> {
    const result = await this.db.query(
      `INSERT INTO versions (item_id, digest, commit, installed_digest, files, indexed_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (item_id, digest) DO NOTHING`,
      [v.itemId, v.digest, v.commit ?? null, v.installedDigest, v.files, v.indexedAt],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async latestVersion(itemId: string): Promise<Version | null> {
    return (await this.listVersions(itemId, 1))[0] ?? null;
  }

  async getVersion(itemId: string, digest: string): Promise<Version | null> {
    const result = await this.db.query(
      `SELECT ${VERSION_COLUMNS} FROM versions WHERE item_id = $1 AND digest = $2`,
      [itemId, digest],
    );
    return result.rows[0] ? versionFromRow(result.rows[0]) : null;
  }

  async listVersions(itemId: string, limit: number): Promise<Version[]> {
    const result = await this.db.query(
      `SELECT ${VERSION_COLUMNS} FROM versions WHERE item_id = $1 ORDER BY n DESC LIMIT $2`,
      [itemId, limit],
    );
    return result.rows.map(versionFromRow);
  }

  async currentDigest(itemId: string): Promise<string | null> {
    const result = await this.db.query<{ digest: string | null }>(`SELECT ${CURRENT_DIGEST_SQL} AS digest`, [itemId]);
    return result.rows[0]?.digest ?? null;
  }

  async currentScanSummaries(itemIds: string[]): Promise<ScanSummary[]> {
    if (itemIds.length === 0) return [];
    const result = await this.db.query(
      `SELECT i.id AS item_id, cur.digest, s.label, s.report->>'scan_status' AS status
       FROM unnest($1::text[]) AS i(id)
       CROSS JOIN LATERAL (SELECT ${CURRENT_DIGEST_SQL.replaceAll("$1", "i.id")} AS digest) cur
       JOIN scans s ON s.item_id = i.id AND s.digest = cur.digest`,
      [itemIds],
    );
    return result.rows.map((r) => ({ itemId: r.item_id, digest: r.digest, label: r.label, status: r.status ?? "" }));
  }

  async appendEvent(e: Omit<IndexEvent, "seq">): Promise<IndexEvent> {
    // One statement: the counter bump and the insert commit or roll back together.
    const result = await this.db.query<EventRow>(
      `WITH next AS (UPDATE event_counter SET n = n + 1 RETURNING n)
       INSERT INTO events (seq, at, type, item_id, digest, reason)
       SELECT n, $1, $2, $3, $4, $5 FROM next
       RETURNING seq, at, type, item_id, digest, reason`,
      [e.at, e.type, e.itemId, e.digest ?? null, e.reason ?? null],
    );
    return eventFromRow(result.rows[0]!);
  }

  async eventsSince(seq: number, limit: number): Promise<IndexEvent[]> {
    const result = await this.db.query<EventRow>(
      "SELECT seq, at, type, item_id, digest, reason FROM events WHERE seq > $1 ORDER BY seq LIMIT $2",
      [seq, limit],
    );
    return result.rows.map(eventFromRow);
  }

  async putScan(scan: ScanRecord): Promise<void> {
    // Plain INSERT: index_scanner has no SELECT on scans, so ON CONFLICT is unavailable.
    // A duplicate is first-write-wins, not an error.
    try {
      await this.db.query(
        "INSERT INTO scans (item_id, digest, report, label) VALUES ($1, $2, $3::jsonb, $4)",
        [scan.itemId, scan.digest, JSON.stringify(scan.report), scan.label],
      );
    } catch (error) {
      if ((error as { code?: string }).code !== "23505") throw error;
    }
  }

  async getScan(itemId: string, digest: string): Promise<ScanRecord | null> {
    const result = await this.db.query(
      "SELECT item_id, digest, report, label FROM scans WHERE item_id = $1 AND digest = $2",
      [itemId, digest],
    );
    const r = result.rows[0];
    return r ? { itemId: r.item_id, digest: r.digest, report: r.report, label: r.label } : null;
  }

  async enqueueScan(itemId: string, digest: string, archiveKey: string): Promise<void> {
    await this.db.query(
      `INSERT INTO scan_queue (item_id, digest, archive_key) VALUES ($1, $2, $3)
       ON CONFLICT (item_id, digest) DO NOTHING`,
      [itemId, digest, archiveKey],
    );
  }

  async claimScan(): Promise<ScanJob | null> {
    const result = await this.db.query(
      `UPDATE scan_queue SET claimed_at = now(), attempts = attempts + 1
       WHERE (item_id, digest) = (
         SELECT item_id, digest FROM scan_queue
         WHERE claimed_at IS NULL OR claimed_at < now() - ($1::bigint * interval '1 millisecond')
         ORDER BY enqueued_at, item_id, digest
         FOR UPDATE SKIP LOCKED LIMIT 1)
       RETURNING item_id, digest, archive_key, attempts`,
      [this.staleClaimMs],
    );
    const r = result.rows[0];
    return r ? { itemId: r.item_id, digest: r.digest, archiveKey: r.archive_key, attempts: r.attempts } : null;
  }

  async completeScan(itemId: string, digest: string): Promise<void> {
    await this.db.query("DELETE FROM scan_queue WHERE item_id = $1 AND digest = $2", [itemId, digest]);
  }

  async block(entry: BlockEntry): Promise<void> {
    await this.db.query(
      `INSERT INTO blocklist (item_id, digest, reason, at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (item_id, coalesce(digest, '')) DO UPDATE SET reason = EXCLUDED.reason, at = EXCLUDED.at`,
      [entry.itemId, entry.digest ?? null, entry.reason, entry.at],
    );
  }

  async unblock(itemId: string, digest?: string): Promise<boolean> {
    const result = await this.db.query("DELETE FROM blocklist WHERE item_id = $1 AND coalesce(digest, '') = $2", [itemId, digest ?? ""]);
    return (result.rowCount ?? 0) > 0;
  }

  async countItemsByStatus(): Promise<Record<ItemStatus, number>> {
    const result = await this.db.query<{ status: ItemStatus; n: string }>("SELECT status, count(*) AS n FROM items GROUP BY status");
    const counts: Record<ItemStatus, number> = { active: 0, missing: 0, delisted: 0 };
    for (const r of result.rows) if (r.status in counts) counts[r.status] = Number(r.n);
    return counts;
  }

  async blocklist(): Promise<BlockEntry[]> {
    const result = await this.db.query(
      "SELECT item_id, digest, reason, at FROM blocklist ORDER BY at, item_id, digest",
    );
    return result.rows.map((r) => ({
      itemId: r.item_id,
      ...(r.digest !== null ? { digest: r.digest } : {}),
      reason: r.reason,
      at: iso(r.at),
    }));
  }

  async getCrawlState(key: string): Promise<CrawlState | null> {
    const result = await this.db.query(
      "SELECT key, etag, cursor, updated_at FROM crawl_state WHERE key = $1",
      [key],
    );
    const r = result.rows[0];
    if (!r) return null;
    return {
      key: r.key,
      ...(r.etag !== null ? { etag: r.etag } : {}),
      ...(r.cursor !== null ? { cursor: r.cursor } : {}),
      updatedAt: iso(r.updated_at),
    };
  }

  async putCrawlState(state: CrawlState): Promise<void> {
    await this.db.query(
      `INSERT INTO crawl_state (key, etag, cursor, updated_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) DO UPDATE SET etag = EXCLUDED.etag, cursor = EXCLUDED.cursor, updated_at = EXCLUDED.updated_at`,
      [state.key, state.etag ?? null, state.cursor ?? null, state.updatedAt],
    );
  }

  async putSignature(sig: StoredSignature): Promise<boolean> {
    // One statement: a version signature is written only while its item is not delisted.
    const itemId = sig.subject.slice(0, sig.subject.lastIndexOf("|"));
    const result = await this.db.query(
      `INSERT INTO signatures (kind, subject, key_id, payload, signature, signed_at)
       SELECT $1, $2, $3, $4::jsonb, $5, $6
       WHERE $1 <> 'version' OR EXISTS (SELECT 1 FROM items WHERE id = $7 AND status <> 'delisted')
       ON CONFLICT (kind, subject, key_id) DO UPDATE SET
         payload = EXCLUDED.payload, signature = EXCLUDED.signature, signed_at = EXCLUDED.signed_at`,
      [sig.kind, sig.subject, sig.keyId, JSON.stringify(sig.payload), sig.signature, sig.signedAt, itemId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async getSignature(kind: SignatureKind, subject: string, keyId: string): Promise<StoredSignature | null> {
    const result = await this.db.query(
      "SELECT kind, subject, key_id, payload, signature, signed_at FROM signatures WHERE kind = $1 AND subject = $2 AND key_id = $3",
      [kind, subject, keyId],
    );
    const r = result.rows[0];
    return r
      ? { kind: r.kind, subject: r.subject, keyId: r.key_id, payload: r.payload, signature: r.signature, signedAt: iso(r.signed_at) }
      : null;
  }

  async listUnsignedVersions(keyId: string, limit?: number): Promise<SignableVersion[]> {
    const itemColumns = ITEM_COLUMNS.split(", ").map((c) => `i.${c}`).join(", ");
    const result = await this.db.query(
      `SELECT ${itemColumns}, v.digest, v.commit, v.installed_digest, v.files, v.indexed_at,
              s.label AS scan_label, s.report->>'scan_status' AS scan_status, s.report->>'critical_count' AS critical_count,
              s.report->>'warning_count' AS warning_count, s.report->>'scanned_files' AS scanned_files,
              s.report->>'total_files' AS total_files
       FROM versions v
       JOIN items i ON i.id = v.item_id
       JOIN scans s ON s.item_id = v.item_id AND s.digest = v.digest
       WHERE i.status <> 'delisted'
         AND NOT EXISTS (
           SELECT 1 FROM signatures g
           WHERE g.kind = 'version' AND g.subject = v.item_id || '|' || v.digest AND g.key_id = $1)
       ORDER BY v.n${limit !== undefined ? " LIMIT $2" : ""}`,
      limit !== undefined ? [keyId, limit] : [keyId],
    );
    return result.rows.map((r) => ({
      item: itemFromRow(r),
      version: {
        itemId: r.id,
        digest: r.digest,
        ...(r.commit !== null ? { commit: r.commit } : {}),
        installedDigest: r.installed_digest,
        files: r.files,
        indexedAt: iso(r.indexed_at),
      },
      scanLabel: r.scan_label,
      // NaN when the report has no count: the signer counts the version as failed.
      scanStatus: r.scan_status ?? "",
      criticalCount: count(r.critical_count),
      warningCount: count(r.warning_count),
      scannedFiles: count(r.scanned_files),
      totalFiles: count(r.total_files),
    }));
  }

  async getFlags(): Promise<Flags> {
    const result = await this.db.query<{ key: string; value: boolean }>("SELECT key, value FROM flags");
    const byKey = new Map(result.rows.map((r) => [r.key, r.value]));
    return {
      crawlPaused: byKey.get(FLAG_KEYS.crawlPaused) ?? false,
      firstPartyOnly: byKey.get(FLAG_KEYS.firstPartyOnly) ?? false,
    };
  }

  async setFlag(name: FlagName, value: boolean): Promise<void> {
    await this.db.query(
      "INSERT INTO flags (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [FLAG_KEYS[name], value],
    );
  }
}
