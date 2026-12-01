import type { Migration } from '../migrate';

/** Records whether a path still contains the content to which it is bound. */
export const migration010: Migration = {
  id: 10,
  name: '010_location_verification',
  up(db) {
    db.exec(`
      ALTER TABLE video_locations
        ADD COLUMN identity_verified INTEGER NOT NULL DEFAULT 1
        CHECK (identity_verified IN (0, 1));
      ALTER TABLE videos ADD COLUMN captured_at_location_id TEXT;

      UPDATE video_locations
      SET identity_verified = 0
      WHERE video_id IN (SELECT id FROM videos WHERE content_hash IS NULL);

      UPDATE videos
      SET captured_at_location_id = (
        SELECT vl.id
        FROM video_locations vl
        JOIN libraries l ON l.id = vl.library_id
        WHERE vl.video_id = videos.id
          AND videos.captured_at_source = 'file_time'
          AND (vl.file_created_at = videos.captured_at OR vl.file_modified_at = videos.captured_at)
        ORDER BY CASE WHEN l.source_kind = 'folder' THEN 0 ELSE 1 END, vl.created_at, vl.id
        LIMIT 1
      );
    `);
  },
};
