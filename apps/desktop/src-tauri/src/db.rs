use rusqlite::Connection;
use std::path::Path;
use std::sync::Mutex;

pub struct Db {
    pub conn: Mutex<Connection>,
}

pub fn init(data_dir: &Path) -> Result<Db, String> {
    std::fs::create_dir_all(data_dir).map_err(|e| format!("Failed to create data dir: {}", e))?;
    // Named for the Comparator, which has been removed. The file also holds the
    // audit log and the drift acknowledgements, so the name stays, and tables an
    // older version made for saved comparisons are left as they are.
    let db_path = data_dir.join("comparator.db");
    let conn = Connection::open(&db_path).map_err(|e| format!("Failed to open DB: {}", e))?;

    conn.execute_batch(
        "
        PRAGMA journal_mode=WAL;
        PRAGMA foreign_keys=ON;

        CREATE TABLE IF NOT EXISTS audit_log (
            id          TEXT PRIMARY KEY,
            timestamp   TEXT NOT NULL,
            event_type  TEXT NOT NULL,
            category    TEXT NOT NULL,
            summary     TEXT NOT NULL,
            details     TEXT,
            source      TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(timestamp);
        CREATE INDEX IF NOT EXISTS idx_audit_type ON audit_log(event_type);
        CREATE INDEX IF NOT EXISTS idx_audit_category ON audit_log(category);

        -- Drift-acknowledgement persistence for the Drift page (packages/core's
        -- detectDrift() computes drift live in the webview; this table only
        -- remembers which specific items the user has acknowledged/reviewed).
        -- Superseded the old parity_snapshots/parity_drift tables, which
        -- backed a since-removed config-file-inspection scan keyed to a
        -- hardcoded known_features.json baseline (see commands/parity.rs).
        CREATE TABLE IF NOT EXISTS drift_acknowledgements (
            scope_root      TEXT NOT NULL,
            adapter         TEXT NOT NULL,
            path            TEXT NOT NULL,
            harness_name    TEXT NOT NULL,
            slot            TEXT NOT NULL,
            acknowledged_at TEXT NOT NULL,
            PRIMARY KEY (scope_root, adapter, path, harness_name, slot)
        );
    ",
    )
    .map_err(|e| format!("Failed to run schema: {}", e))?;

    Ok(Db {
        conn: Mutex::new(conn),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count(conn: &Connection, table: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn opening_an_older_database_keeps_every_row() {
        let dir = tempfile::tempdir().unwrap();
        {
            let old = Connection::open(dir.path().join("comparator.db")).unwrap();
            old.execute_batch(
                "CREATE TABLE comparisons (id TEXT PRIMARY KEY, prompt TEXT NOT NULL);
                 INSERT INTO comparisons VALUES ('c1', 'saved by 0.21.1');",
            )
            .unwrap();
        }
        // The tables both versions share come from init itself.
        {
            let db = init(dir.path()).unwrap();
            db.conn
                .lock()
                .unwrap()
                .execute_batch(
                    "INSERT INTO audit_log VALUES ('a1', 't', 'e', 'c', 's', NULL, 'src');
                     INSERT INTO drift_acknowledgements VALUES ('/p', 'copilot', 'f', 'h', 's', 't');",
                )
                .unwrap();
        }

        let db = init(dir.path()).unwrap();
        let conn = db.conn.lock().unwrap();
        for table in ["comparisons", "audit_log", "drift_acknowledgements"] {
            assert_eq!(count(&conn, table), 1, "{table}");
        }
    }

    #[test]
    fn a_new_database_has_no_comparison_tables() {
        let dir = tempfile::tempdir().unwrap();
        let db = init(dir.path()).unwrap();
        let conn = db.conn.lock().unwrap();
        let tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('comparisons', 'panels', 'evaluations')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tables, 0);
    }
}
