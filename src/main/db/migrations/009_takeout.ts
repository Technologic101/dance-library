import type { Migration } from '../migrate';

/** Takeout album names are provenance attached to a Takeout file location. */
export const migration009: Migration = {
  id: 9,
  name: '009_takeout',
  up(db) {
    db.exec(`
      CREATE TABLE takeout_location_albums (
        location_id TEXT NOT NULL REFERENCES video_locations (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        PRIMARY KEY (location_id, name)
      );
      CREATE INDEX takeout_location_albums_name
        ON takeout_location_albums (name COLLATE NOCASE);
    `);
  },
};
