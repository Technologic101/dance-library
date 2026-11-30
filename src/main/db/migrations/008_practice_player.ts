import type { Migration } from '../migrate';

/** Phase 4 catalog-only practice data. Source media is never modified. */
export const migration008: Migration = {
  id: 8,
  name: '008_practice_player',
  up(db) {
    db.exec(`
      CREATE TABLE bookmarks (
        id TEXT PRIMARY KEY,
        video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
        time_seconds REAL NOT NULL CHECK(time_seconds >= 0),
        label TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX bookmarks_video_time ON bookmarks(video_id, time_seconds, created_at);

      CREATE TABLE playlists (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX playlists_name ON playlists(name COLLATE NOCASE);

      CREATE TABLE playlist_entries (
        id TEXT PRIMARY KEY,
        playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
        position INTEGER NOT NULL CHECK(position >= 0),
        video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
        loop_a REAL,
        loop_b REAL,
        speed REAL CHECK(speed IS NULL OR (speed >= 0.25 AND speed <= 2)),
        CHECK((loop_a IS NULL AND loop_b IS NULL) OR
              (loop_a >= 0 AND loop_b > loop_a)),
        UNIQUE(playlist_id, position)
      );
      CREATE INDEX playlist_entries_video ON playlist_entries(video_id);

      CREATE TRIGGER bookmarks_fts_insert AFTER INSERT ON bookmarks BEGIN
        UPDATE videos_fts SET notes=TRIM(notes || ' ' || COALESCE((
          SELECT group_concat(label, ' ') FROM bookmarks
          WHERE video_id=new.video_id AND label IS NOT NULL), ''))
        WHERE rowid=(SELECT rowid FROM video_search_keys WHERE video_id=new.video_id);
      END;
      CREATE TRIGGER bookmarks_fts_update AFTER UPDATE ON bookmarks BEGIN
        UPDATE videos_fts SET notes=TRIM(COALESCE((SELECT notes FROM videos WHERE id=old.video_id),'') || ' ' ||
          COALESCE((SELECT group_concat(label,' ') FROM bookmarks WHERE video_id=old.video_id),'') )
        WHERE rowid=(SELECT rowid FROM video_search_keys WHERE video_id=old.video_id);
        UPDATE videos_fts SET notes=TRIM(COALESCE((SELECT notes FROM videos WHERE id=new.video_id),'') || ' ' ||
          COALESCE((SELECT group_concat(label,' ') FROM bookmarks WHERE video_id=new.video_id),'') )
        WHERE rowid=(SELECT rowid FROM video_search_keys WHERE video_id=new.video_id);
      END;
      CREATE TRIGGER bookmarks_fts_delete AFTER DELETE ON bookmarks BEGIN
        UPDATE videos_fts SET notes=TRIM(COALESCE((SELECT notes FROM videos WHERE id=old.video_id),'') || ' ' ||
          COALESCE((SELECT group_concat(label,' ') FROM bookmarks WHERE video_id=old.video_id),'') )
        WHERE rowid=(SELECT rowid FROM video_search_keys WHERE video_id=old.video_id);
      END;
    `);
  },
};
