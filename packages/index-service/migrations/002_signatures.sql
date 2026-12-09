-- Signed records. One row per (kind, subject, key id): kind is 'version' (subject
-- '<itemId>|<digest>') or 'blocklist' (subject 'blocklist'). payload is the record that was
-- signed; jsonb does not keep key order, so a verifier canonicalizes it again before checking.
CREATE TABLE IF NOT EXISTS signatures (
  kind      text NOT NULL CHECK (kind IN ('version', 'blocklist')),
  subject   text NOT NULL,
  key_id    text NOT NULL,
  payload   jsonb NOT NULL,
  signature text NOT NULL,
  signed_at timestamptz NOT NULL,
  PRIMARY KEY (kind, subject, key_id)
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'index_signer') THEN
    CREATE ROLE index_signer NOLOGIN;
  END IF;
END
$$;

-- The signer reads what it signs and writes signatures only. It also needs SELECT on
-- signatures: it finds unsigned versions and checks the blocklist signature's age.
GRANT SELECT ON items, versions, scans, blocklist, flags TO index_signer;
GRANT SELECT, INSERT, UPDATE ON signatures TO index_signer;

GRANT SELECT ON signatures TO index_reader;
