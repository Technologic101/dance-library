import type { Migration } from '../migrate';

/** User decisions about suggestions are catalog metadata, never media metadata. */
export const migration012: Migration = {
  id: 12,
  name: '012_suggestion_dismissals',
  up(db) {
    db.exec(`
      CREATE TABLE suggestion_dismissals (
        video_id TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
        field TEXT NOT NULL,
        value TEXT NOT NULL,
        dismissed_at TEXT NOT NULL,
        PRIMARY KEY (video_id, field, value)
      );
    `);
  },
};
