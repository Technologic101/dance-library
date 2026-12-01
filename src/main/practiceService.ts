import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type Database from 'better-sqlite3';
import type { Bookmark, PlaybackSource, Playlist } from '../shared/api';
import { createRepository } from './indexer/repository';

export function createPracticeService(db: Database.Database) {
  const repository = createRepository(db);
  const resolve = (id: string) => repository.resolveVideoId(id);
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
    async getPlaybackSource(videoId: string): Promise<PlaybackSource> {
      const id = resolve(videoId);
      const video = db.prepare('SELECT excluded FROM videos WHERE id=?').get(id) as
        { excluded: number } | undefined;
      if (video?.excluded) return { status: 'excluded' };
      const rows = db
        .prepare(
          `SELECT loc.id,loc.path,loc.filename,loc.presence,lib.label AS libraryLabel,
             lib.path AS libraryPath,lib.availability AS libraryAvailability,
             v.frame_rate AS frameRate
           FROM video_locations loc JOIN libraries lib ON lib.id=loc.library_id
           JOIN videos v ON v.id=loc.video_id WHERE loc.video_id=? AND v.excluded=0
           ORDER BY CASE loc.presence WHEN 'present' THEN 0 ELSE 1 END, loc.created_at`,
        )
        .all(id) as {
        id: string;
        path: string;
        filename: string;
        presence: string;
        libraryLabel: string;
        libraryPath: string;
        libraryAvailability: string;
        frameRate: number | null;
      }[];
      for (const row of rows) {
        if (
          row.presence === 'present' &&
          (await fs.promises.stat(row.path).then(
            (x) => x.isFile(),
            () => false,
          ))
        )
          return {
            status: 'ready',
            url: `dl-media://location/${row.id}`,
            filename: row.filename,
            location: row.path,
            frameRate: row.frameRate,
          };
      }
      const row = rows[0];
      const libraryReachable = row
        ? await fs.promises
            .opendir(row.libraryPath)
            .then(async (directory) => {
              try {
                return (await directory.read()) !== null;
              } finally {
                await directory.close().catch(() => undefined);
              }
            })
            .catch(() => false)
        : true;
      if (row && (row.libraryAvailability === 'offline' || !libraryReachable))
        return { status: 'offline', label: row.libraryLabel, labelKind: 'drive' };
      return {
        status: 'offline',
        label: row?.libraryLabel ?? 'unknown library',
        labelKind: 'library',
      };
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
      const result = db
        .prepare('UPDATE playlists SET name=?,updated_at=? WHERE id=?')
        .run(name, new Date().toISOString(), id);
      if (!result.changes) throw new Error('Playlist not found.');
    },
    deletePlaylist(id: string) {
      db.prepare('DELETE FROM playlists WHERE id=?').run(id);
    },
    listPlaylistEntries(playlistId: string) {
      return db
        .prepare(
          `SELECT e.id,e.playlist_id AS playlistId,e.position,e.video_id AS videoId,
        e.loop_a AS loopA,e.loop_b AS loopB,e.speed,COALESCE(v.title,loc.filename,'Unavailable video') AS title,
        CASE WHEN v.excluded=0 AND EXISTS(SELECT 1 FROM video_locations present
          WHERE present.video_id=e.video_id AND present.presence='present') THEN 1 ELSE 0 END AS available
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
      const neighbor = db
        .prepare(
          `SELECT id,position FROM playlist_entries WHERE playlist_id=? AND
         position ${delta < 0 ? '<' : '>'} ? ORDER BY position ${delta < 0 ? 'DESC' : 'ASC'} LIMIT 1`,
        )
        .get(row.playlistId, row.position) as { id: string; position: number } | undefined;
      if (!neighbor) return;
      db.transaction(() => {
        const temporary = Number(
          db
            .prepare('SELECT COALESCE(MAX(position),0)+1 FROM playlist_entries WHERE playlist_id=?')
            .pluck()
            .get(row.playlistId),
        );
        db.prepare('UPDATE playlist_entries SET position=? WHERE id=?').run(temporary, id);
        db.prepare('UPDATE playlist_entries SET position=? WHERE id=?').run(
          row.position,
          neighbor.id,
        );
        db.prepare('UPDATE playlist_entries SET position=? WHERE id=?').run(neighbor.position, id);
      })();
    },
    setPlaylistEntryLoop(id: string, a: number | null, b: number | null, speed: number | null) {
      db.prepare('UPDATE playlist_entries SET loop_a=?,loop_b=?,speed=? WHERE id=?').run(
        a,
        b,
        speed,
        id,
      );
    },
  };
}
export type PracticeService = ReturnType<typeof createPracticeService>;
