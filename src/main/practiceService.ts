import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type Database from 'better-sqlite3';
import type { Bookmark, PlaybackSource, Playlist } from '../shared/api';

export function createPracticeService(db: Database.Database) {
  const resolve = (id: string) => {
    const seen = new Set<string>();
    let current = id;
    while (!seen.has(current)) {
      seen.add(current);
      const next = db
        .prepare('SELECT to_id FROM video_redirects WHERE from_id=?')
        .pluck()
        .get(current);
      if (typeof next !== 'string') break;
      current = next;
    }
    return current;
  };
  const listBookmarks = (videoId: string) =>
    db
      .prepare(
        `SELECT id,video_id AS videoId,time_seconds AS timeSeconds,label,created_at AS createdAt
         FROM bookmarks WHERE video_id=? ORDER BY time_seconds,created_at`,
      )
      .all(resolve(videoId)) as Bookmark[];
  const listPlaylists = () =>
    db
      .prepare(
        `SELECT id,name,created_at AS createdAt,updated_at AS updatedAt FROM playlists ORDER BY name COLLATE NOCASE`,
      )
      .all() as Playlist[];
  return {
    getPlaybackSource(videoId: string): PlaybackSource {
      const id = resolve(videoId);
      const rows = db
        .prepare(
          `SELECT loc.id,loc.path,loc.filename,loc.presence,lib.label AS volumeLabel,v.frame_rate AS frameRate
           FROM video_locations loc JOIN libraries lib ON lib.id=loc.library_id
           JOIN videos v ON v.id=loc.video_id WHERE loc.video_id=? AND v.excluded=0
           ORDER BY CASE loc.presence WHEN 'present' THEN 0 ELSE 1 END, loc.created_at`,
        )
        .all(id) as {
        id: string;
        path: string;
        filename: string;
        presence: string;
        volumeLabel: string;
        frameRate: number | null;
      }[];
      for (const row of rows) {
        if (row.presence === 'present' && fs.existsSync(row.path))
          return {
            status: 'ready',
            url: `dl-media://location/${row.id}`,
            filename: row.filename,
            location: row.path,
            frameRate: row.frameRate,
          };
      }
      return { status: 'offline', volumeLabel: rows[0]?.volumeLabel ?? 'unknown drive' };
    },
    listBookmarks,
    addBookmark(videoId: string, timeSeconds: number, label: string | null) {
      const row = {
        id: randomUUID(),
        videoId: resolve(videoId),
        timeSeconds,
        label,
        createdAt: new Date().toISOString(),
      };
      db.prepare(
        `INSERT INTO bookmarks(id,video_id,time_seconds,label,created_at) VALUES(?,?,?,?,?)`,
      ).run(row.id, row.videoId, row.timeSeconds, row.label, row.createdAt);
      return row;
    },
    updateBookmark(id: string, timeSeconds: number, label: string | null) {
      if (
        !db
          .prepare(`UPDATE bookmarks SET time_seconds=?,label=? WHERE id=?`)
          .run(timeSeconds, label, id).changes
      )
        throw new Error('Bookmark not found.');
      return db
        .prepare(
          `SELECT id,video_id AS videoId,time_seconds AS timeSeconds,label,created_at AS createdAt FROM bookmarks WHERE id=?`,
        )
        .get(id) as Bookmark;
    },
    deleteBookmark(id: string) {
      db.prepare('DELETE FROM bookmarks WHERE id=?').run(id);
    },
    listPlaylists,
    createPlaylist(name: string) {
      const now = new Date().toISOString(),
        id = randomUUID();
      db.prepare('INSERT INTO playlists(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(
        id,
        name,
        now,
        now,
      );
      return { id, name, createdAt: now, updatedAt: now };
    },
    renamePlaylist(id: string, name: string) {
      db.prepare('UPDATE playlists SET name=?,updated_at=? WHERE id=?').run(
        name,
        new Date().toISOString(),
        id,
      );
    },
    deletePlaylist(id: string) {
      db.prepare('DELETE FROM playlists WHERE id=?').run(id);
    },
    listPlaylistEntries(playlistId: string) {
      return db
        .prepare(
          `SELECT e.id,e.playlist_id AS playlistId,e.position,e.video_id AS videoId,
        e.loop_a AS loopA,e.loop_b AS loopB,e.speed,COALESCE(v.title,loc.filename,'Unavailable video') AS title,
        CASE WHEN v.id IS NULL THEN 0 ELSE 1 END AS available
        FROM playlist_entries e LEFT JOIN videos v ON v.id=e.video_id
        LEFT JOIN video_locations loc ON loc.id=(SELECT id FROM video_locations WHERE video_id=e.video_id ORDER BY created_at LIMIT 1)
        WHERE e.playlist_id=? ORDER BY e.position`,
        )
        .all(playlistId);
    },
    addPlaylistEntries(playlistId: string, videoIds: string[]) {
      const insert = db.prepare(
        `INSERT INTO playlist_entries(id,playlist_id,position,video_id) VALUES(?,?,?,?)`,
      );
      const start = Number(
        db
          .prepare('SELECT COALESCE(MAX(position)+1,0) FROM playlist_entries WHERE playlist_id=?')
          .pluck()
          .get(playlistId),
      );
      db.transaction(() =>
        videoIds.forEach((id, index) =>
          insert.run(randomUUID(), playlistId, start + index, resolve(id)),
        ),
      )();
    },
    removePlaylistEntry(id: string) {
      const row = db
        .prepare('SELECT playlist_id AS playlistId,position FROM playlist_entries WHERE id=?')
        .get(id) as { playlistId: string; position: number } | undefined;
      if (!row) return;
      db.transaction(() => {
        db.prepare('DELETE FROM playlist_entries WHERE id=?').run(id);
        db.prepare(
          'UPDATE playlist_entries SET position=position-1 WHERE playlist_id=? AND position>?',
        ).run(row.playlistId, row.position);
      })();
    },
    movePlaylistEntry(id: string, delta: number) {
      const row = db
        .prepare('SELECT playlist_id AS playlistId,position FROM playlist_entries WHERE id=?')
        .get(id) as { playlistId: string; position: number } | undefined;
      if (!row) return;
      const target = row.position + delta;
      if (target < 0) return;
      db.transaction(() => {
        const temporary = Number(
          db
            .prepare('SELECT COALESCE(MAX(position),0)+1 FROM playlist_entries WHERE playlist_id=?')
            .pluck()
            .get(row.playlistId),
        );
        db.prepare('UPDATE playlist_entries SET position=? WHERE id=?').run(temporary, id);
        db.prepare('UPDATE playlist_entries SET position=? WHERE playlist_id=? AND position=?').run(
          row.position,
          row.playlistId,
          target,
        );
        db.prepare('UPDATE playlist_entries SET position=? WHERE id=?').run(target, id);
      })();
    },
    setPlaylistEntryLoop(id: string, a: number | null, b: number | null) {
      db.prepare('UPDATE playlist_entries SET loop_a=?,loop_b=? WHERE id=?').run(a, b, id);
    },
  };
}
export type PracticeService = ReturnType<typeof createPracticeService>;
