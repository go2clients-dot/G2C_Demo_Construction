# Phase P2 disposable remote R2 test plan

This test has not been run. The existing local persisted-R2 test does not prove remote durability.

## Authorization and resources

The owner must provide one disposable, private R2 bucket in the same Cloudflare account, for example `tavattam-erp-phase2-backup-test-<date>`, and explicitly authorize its creation and deletion. It must not be `tavattam`, `tavattam-dev`, `tavattam-erp-backups-production`, or `tavattam-erp-backups-dev`.

The test token needs only:

- R2 object read/write/delete on the disposable source and backup buckets;
- no D1 read/write permission;
- no Worker deployment permission;
- no access to operational buckets.

## Test data

Use a disposable SQL export containing a migration ledger row, one representative table row with an R2 key, and a small synthetic attachment. Do not export or copy an operational database or attachment.

## Procedure

1. Upload the synthetic source attachment to the disposable source bucket.
2. Upload the SQL export, SHA-256 file, and manifest to `releases/<release-id>/` in the disposable backup bucket.
3. Download each object again from the remote bucket.
4. Verify the SQL checksum and manifest release ID.
5. Restore the SQL into a new disposable SQLite/D1-compatible database and verify the migration ledger, foreign keys, and representative row.
6. Download the attachment and compare its SHA-256 with the source fixture.
7. Repeat with a deliberately missing attachment and verify the backup command fails before migration.
8. Delete the entire test prefix and both disposable buckets; verify deletion/listing is empty.

Record bucket names, release ID, checksums, timestamps, command output, and cleanup confirmation. Do not run this procedure until the owner supplies explicit disposable bucket authorization.
