-- Ordinary requests evaluate only non-expired workspace leases. Keep that
-- admission predicate indexable without changing the already-applied schema.
CREATE INDEX IF NOT EXISTS erp_restore_requests_expiry_idx
  ON erp_restore_requests(expires_at);
