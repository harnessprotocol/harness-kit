-- claimScan takes the oldest claimable job. Without this it sorts the whole queue on every
-- claim, which runs into the statement timeout on a queue the size of a full rescan.
CREATE INDEX IF NOT EXISTS scan_queue_order_idx ON scan_queue (enqueued_at, item_id, digest);
