import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readAttachmentReferences } from "../scripts/release-backup-references.mjs";

test("does not treat recovery metadata as application media", () => {
  const directory = mkdtempSync(join(tmpdir(), "release-backup-references-"));
  const exportPath = join(directory, "database.sql");
  try {
    writeFileSync(exportPath, `
      CREATE TABLE system_backups (id TEXT PRIMARY KEY, r2_key TEXT);
      INSERT INTO system_backups VALUES ('backup-1', 'recovery-v1/backup-1/manifest.json/part');
      CREATE TABLE project_documents (id TEXT PRIMARY KEY, r2_key TEXT);
      INSERT INTO project_documents VALUES ('document-1', 'projects/project-1/documents/document-1/v1/file.pdf');
    `);
    const result = readAttachmentReferences(exportPath);
    assert.deepEqual(result.refs, [{
      table: "project_documents",
      column: "r2_key",
      key: "projects/project-1/documents/document-1/v1/file.pdf",
    }]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
