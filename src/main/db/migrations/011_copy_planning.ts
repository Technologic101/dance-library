import type { Migration } from '../migrate';

/** Persistence used by the read-only copy planner. No media files are changed. */
export const migration011: Migration = {
  id: 11,
  name: '011_copy_planning',
  up(db) {
    db.exec(`
      CREATE TABLE app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE takeout_exports (
        id TEXT PRIMARY KEY,
        library_id TEXT REFERENCES libraries (id) ON DELETE SET NULL,
        source_path TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        manifest_hash TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX takeout_exports_library ON takeout_exports (library_id);
      CREATE UNIQUE INDEX takeout_exports_manifest
        ON takeout_exports (source_path, manifest_hash);

      CREATE TABLE takeout_export_files (
        export_id TEXT NOT NULL REFERENCES takeout_exports (id) ON DELETE CASCADE,
        content_hash TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        name TEXT NOT NULL,
        source_path TEXT NOT NULL,
        PRIMARY KEY (export_id, source_path)
      );
      CREATE INDEX takeout_export_files_identity
        ON takeout_export_files (content_hash, size_bytes);
    `);
  },
};
