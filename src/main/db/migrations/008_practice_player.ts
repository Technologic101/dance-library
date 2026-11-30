import type { Migration } from '../migrate';

/** Phase 4 catalog-only practice data. Source media is never modified. */
export const migration008: Migration = {
  id: 8,
  name: '008_practice_player',
  up(db) {
    db.exec(`
      ALTER TABLE videos ADD COLUMN frame_rate REAL CHECK(frame_rate IS NULL OR frame_rate > 0);
      ALTER TABLE videos ADD COLUMN frame_rate_probed INTEGER NOT NULL DEFAULT 0 CHECK(frame_rate_probed IN (0,1));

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

      DROP TRIGGER videos_fts_update;
      DROP TRIGGER video_instructors_fts_insert;
      DROP TRIGGER video_instructors_fts_delete;
      DROP TRIGGER instructors_fts_rename;
      DROP TRIGGER styles_fts_rename;
      CREATE TRIGGER videos_fts_update AFTER UPDATE OF title, notes, event_name, style_id ON videos BEGIN
      UPDATE videos_fts SET title=COALESCE(new.title,''), notes=TRIM(COALESCE((SELECT notes FROM videos WHERE id=new.id), '') || ' ' ||
    COALESCE((SELECT event_name FROM videos WHERE id=new.id), '') || ' ' ||
    COALESCE((SELECT s.name FROM videos v LEFT JOIN styles s ON s.id=v.style_id WHERE v.id=new.id), '') || ' ' ||
    COALESCE((SELECT group_concat(i.name,' ') FROM video_instructors vi JOIN instructors i ON i.id=vi.instructor_id WHERE vi.video_id=new.id), '') || ' ' || COALESCE((SELECT group_concat(label,' ') FROM bookmarks WHERE video_id=new.id AND label IS NOT NULL), ''))
      WHERE rowid=(SELECT rowid FROM video_search_keys WHERE video_id=new.id);
    END;
      CREATE TRIGGER video_instructors_fts_insert AFTER INSERT ON video_instructors BEGIN
      UPDATE videos_fts SET notes=TRIM(COALESCE((SELECT notes FROM videos WHERE id=new.video_id), '') || ' ' ||
    COALESCE((SELECT event_name FROM videos WHERE id=new.video_id), '') || ' ' ||
    COALESCE((SELECT s.name FROM videos v LEFT JOIN styles s ON s.id=v.style_id WHERE v.id=new.video_id), '') || ' ' ||
    COALESCE((SELECT group_concat(i.name,' ') FROM video_instructors vi JOIN instructors i ON i.id=vi.instructor_id WHERE vi.video_id=new.video_id), '') || ' ' || COALESCE((SELECT group_concat(label,' ') FROM bookmarks WHERE video_id=new.video_id AND label IS NOT NULL), ''))
      WHERE rowid=(SELECT rowid FROM video_search_keys WHERE video_id=new.video_id);
    END;
      CREATE TRIGGER video_instructors_fts_delete AFTER DELETE ON video_instructors BEGIN
      UPDATE videos_fts SET notes=TRIM(COALESCE((SELECT notes FROM videos WHERE id=old.video_id), '') || ' ' ||
    COALESCE((SELECT event_name FROM videos WHERE id=old.video_id), '') || ' ' ||
    COALESCE((SELECT s.name FROM videos v LEFT JOIN styles s ON s.id=v.style_id WHERE v.id=old.video_id), '') || ' ' ||
    COALESCE((SELECT group_concat(i.name,' ') FROM video_instructors vi JOIN instructors i ON i.id=vi.instructor_id WHERE vi.video_id=old.video_id), '') || ' ' || COALESCE((SELECT group_concat(label,' ') FROM bookmarks WHERE video_id=old.video_id AND label IS NOT NULL), ''))
      WHERE rowid=(SELECT rowid FROM video_search_keys WHERE video_id=old.video_id);
    END;
      CREATE TRIGGER instructors_fts_rename AFTER UPDATE OF name ON instructors
    WHEN old.name IS NOT new.name BEGIN
      UPDATE videos_fts SET notes=TRIM(COALESCE((SELECT notes FROM videos WHERE id=(SELECT video_id FROM video_search_keys WHERE rowid=videos_fts.rowid)), '') || ' ' ||
    COALESCE((SELECT event_name FROM videos WHERE id=(SELECT video_id FROM video_search_keys WHERE rowid=videos_fts.rowid)), '') || ' ' ||
    COALESCE((SELECT s.name FROM videos v LEFT JOIN styles s ON s.id=v.style_id WHERE v.id=(SELECT video_id FROM video_search_keys WHERE rowid=videos_fts.rowid)), '') || ' ' ||
    COALESCE((SELECT group_concat(i.name,' ') FROM video_instructors vi JOIN instructors i ON i.id=vi.instructor_id WHERE vi.video_id=(SELECT video_id FROM video_search_keys WHERE rowid=videos_fts.rowid)), '') || ' ' || COALESCE((SELECT group_concat(label,' ') FROM bookmarks WHERE video_id=(SELECT video_id FROM video_search_keys WHERE rowid=videos_fts.rowid) AND label IS NOT NULL), ''))
      WHERE rowid IN (SELECT k.rowid FROM video_search_keys k JOIN video_instructors vi ON vi.video_id=k.video_id WHERE vi.instructor_id=new.id);
    END;
      CREATE TRIGGER styles_fts_rename AFTER UPDATE OF name ON styles
    WHEN old.name IS NOT new.name BEGIN
      UPDATE videos_fts SET notes=TRIM(COALESCE((SELECT notes FROM videos WHERE id=(SELECT video_id FROM video_search_keys WHERE rowid=videos_fts.rowid)), '') || ' ' ||
    COALESCE((SELECT event_name FROM videos WHERE id=(SELECT video_id FROM video_search_keys WHERE rowid=videos_fts.rowid)), '') || ' ' ||
    COALESCE((SELECT s.name FROM videos v LEFT JOIN styles s ON s.id=v.style_id WHERE v.id=(SELECT video_id FROM video_search_keys WHERE rowid=videos_fts.rowid)), '') || ' ' ||
    COALESCE((SELECT group_concat(i.name,' ') FROM video_instructors vi JOIN instructors i ON i.id=vi.instructor_id WHERE vi.video_id=(SELECT video_id FROM video_search_keys WHERE rowid=videos_fts.rowid)), '') || ' ' || COALESCE((SELECT group_concat(label,' ') FROM bookmarks WHERE video_id=(SELECT video_id FROM video_search_keys WHERE rowid=videos_fts.rowid) AND label IS NOT NULL), ''))
      WHERE rowid IN (SELECT k.rowid FROM video_search_keys k JOIN videos v ON v.id=k.video_id WHERE v.style_id=new.id);
    END;

      CREATE TRIGGER bookmarks_fts_insert AFTER INSERT ON bookmarks BEGIN
        UPDATE videos_fts SET notes=TRIM(COALESCE((SELECT notes FROM videos WHERE id=new.video_id),'') || ' ' || COALESCE((SELECT event_name FROM videos WHERE id=new.video_id),'') || ' ' || COALESCE((SELECT s.name FROM videos v LEFT JOIN styles s ON s.id=v.style_id WHERE v.id=new.video_id),'') || ' ' || COALESCE((SELECT group_concat(i.name,' ') FROM video_instructors vi JOIN instructors i ON i.id=vi.instructor_id WHERE vi.video_id=new.video_id),'') || ' ' || COALESCE((SELECT group_concat(label,' ') FROM bookmarks WHERE video_id=new.video_id AND label IS NOT NULL),'') )
        WHERE rowid=(SELECT rowid FROM video_search_keys WHERE video_id=new.video_id);
      END;
      CREATE TRIGGER bookmarks_fts_update AFTER UPDATE ON bookmarks BEGIN
        UPDATE videos_fts SET notes=TRIM(COALESCE((SELECT notes FROM videos WHERE id=old.video_id),'') || ' ' || COALESCE((SELECT event_name FROM videos WHERE id=old.video_id),'') || ' ' || COALESCE((SELECT s.name FROM videos v LEFT JOIN styles s ON s.id=v.style_id WHERE v.id=old.video_id),'') || ' ' || COALESCE((SELECT group_concat(i.name,' ') FROM video_instructors vi JOIN instructors i ON i.id=vi.instructor_id WHERE vi.video_id=old.video_id),'') || ' ' || COALESCE((SELECT group_concat(label,' ') FROM bookmarks WHERE video_id=old.video_id AND label IS NOT NULL),'') )
        WHERE rowid=(SELECT rowid FROM video_search_keys WHERE video_id=old.video_id);
        UPDATE videos_fts SET notes=TRIM(COALESCE((SELECT notes FROM videos WHERE id=new.video_id),'') || ' ' || COALESCE((SELECT event_name FROM videos WHERE id=new.video_id),'') || ' ' || COALESCE((SELECT s.name FROM videos v LEFT JOIN styles s ON s.id=v.style_id WHERE v.id=new.video_id),'') || ' ' || COALESCE((SELECT group_concat(i.name,' ') FROM video_instructors vi JOIN instructors i ON i.id=vi.instructor_id WHERE vi.video_id=new.video_id),'') || ' ' || COALESCE((SELECT group_concat(label,' ') FROM bookmarks WHERE video_id=new.video_id AND label IS NOT NULL),'') )
        WHERE rowid=(SELECT rowid FROM video_search_keys WHERE video_id=new.video_id);
      END;
      CREATE TRIGGER bookmarks_fts_delete AFTER DELETE ON bookmarks BEGIN
        UPDATE videos_fts SET notes=TRIM(COALESCE((SELECT notes FROM videos WHERE id=old.video_id),'') || ' ' || COALESCE((SELECT event_name FROM videos WHERE id=old.video_id),'') || ' ' || COALESCE((SELECT s.name FROM videos v LEFT JOIN styles s ON s.id=v.style_id WHERE v.id=old.video_id),'') || ' ' || COALESCE((SELECT group_concat(i.name,' ') FROM video_instructors vi JOIN instructors i ON i.id=vi.instructor_id WHERE vi.video_id=old.video_id),'') || ' ' || COALESCE((SELECT group_concat(label,' ') FROM bookmarks WHERE video_id=old.video_id AND label IS NOT NULL),'') )
        WHERE rowid=(SELECT rowid FROM video_search_keys WHERE video_id=old.video_id);
      END;
    `);
  },
};
