import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openCatalog } from './db/catalog';
import { createLibraryService } from './libraryService';
import { walkLibrary, walkVideos } from './indexer/walk';
import type { ScanDeps } from './indexer/scan';

const roots: string[] = [];
const databases: Database.Database[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dance-library-takeout-'));
  roots.push(root);
  return root;
}

function write(file: string, value: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value, { flag: 'wx' });
}

function deps(): ScanDeps {
  const thumbnails = new Set<string>();
  return {
    listMounts: async () => [],
    describePath: () => null,
    isDirectory: (file) => {
      try {
        return fs.statSync(file).isDirectory();
      } catch {
        return false;
      }
    },
    exists: fs.existsSync,
    readDirectory: async (dir) => {
      try {
        await fs.promises.readdir(dir);
        return true;
      } catch {
        return false;
      }
    },
    directoryHasEntries: async (dir) => (await fs.promises.readdir(dir)).length > 0,
    walkVideos,
    walkLibrary,
    stat: async (file) => {
      const stat = await fs.promises.stat(file, { bigint: true });
      return {
        size: Number(stat.size),
        mtimeNs: stat.mtimeNs.toString(),
        mtime: new Date(Number(stat.mtimeNs / 1_000_000n)),
        birthtime: null,
        fileId: null,
        volumeId: null,
      };
    },
    hash: async (file) => ({
      hash: createHash('sha256')
        .update(await fs.promises.readFile(file))
        .digest('hex'),
      kind: 'test-full',
    }),
    hashCoversFile: () => true,
    fullHash: async (file) =>
      createHash('sha256')
        .update(await fs.promises.readFile(file))
        .digest('hex'),
    probe: async () => ({
      durationMs: 1000,
      width: 320,
      height: 240,
      videoCodec: 'h264',
      metadataCreatedAt: null,
      error: null,
    }),
    writeThumbnail: async (_file, destination) => {
      thumbnails.add(path.basename(destination));
      return true;
    },
    thumbnailExists: (name) => thumbnails.has(name),
    now: () => '2026-01-02T00:00:00.000Z',
  };
}

describe('Google Photos Takeout import and consolidation', () => {
  it('reconciles a drive fixture, reads naming variants, and rescans idempotently', async () => {
    const root = fixture();
    const drive = path.join(root, 'drive');
    const takeout = path.join(root, 'takeout');
    const album = path.join(takeout, 'Dance Weekend');
    write(path.join(drive, 'shared.mp4'), 'same-content');
    write(path.join(drive, 'drive-only.mov'), 'drive-content');
    write(path.join(album, 'shared.mp4'), 'same-content');
    write(path.join(album, 'google-only (1).mp4'), 'google-content');
    const longName = `${'very-long-takeout-name-'.repeat(3)}.m4v`;
    write(path.join(album, longName), 'long-content');
    write(path.join(album, 'metadata.json'), JSON.stringify({ title: 'Friday Zouk Classes' }));
    write(
      path.join(album, 'shared.mp4.supplemental-metadata.json'),
      JSON.stringify({ photoTakenTime: { timestamp: '1704164645' } }),
    );
    write(
      path.join(album, 'google-only.mp4(1).json'),
      JSON.stringify({ creationTime: { timestamp: '1704251045' } }),
    );
    write(
      path.join(album, 'very-long-truncated.json'),
      JSON.stringify({ title: longName, photoTakenTime: { timestamp: '1704337445' } }),
    );

    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.addPaths([drive]);
    const first = await service.importTakeout(takeout);

    expect(first.scan).toMatchObject({ discovered: 3, added: 2, linked: 1, errors: 0 });
    expect(first.sidecarsRead).toBe(3);
    expect(first.report.counts).toEqual({ both: 1, driveOnly: 1, googleOnly: 2 });
    expect(first.report.both[0]?.title).toBe('shared.mp4');
    expect(first.report.googleOnly.every((item) => item.wouldNeedCopying)).toBe(true);
    expect(first.report.driveOnly.every((item) => !item.wouldNeedCopying)).toBe(true);
    expect(first.report.googleOnly.map((item) => item.albumNames)).toEqual([
      ['Friday Zouk Classes'],
      ['Friday Zouk Classes'],
    ]);
    const captured = db
      .prepare(`SELECT captured_at AS capturedAt FROM videos ORDER BY captured_at`)
      .all() as { capturedAt: string }[];
    expect(
      captured.map((row) => row.capturedAt).filter((date) => date.startsWith('2024-')),
    ).toEqual(['2024-01-02T03:04:05.000Z', '2024-01-03T03:04:05.000Z', '2024-01-04T03:04:05.000Z']);

    const second = await service.importTakeout(takeout);
    expect(second.scan).toMatchObject({ discovered: 3, added: 0, linked: 0, unchanged: 3 });
    expect(second.report.counts).toEqual(first.report.counts);
    expect(db.prepare(`SELECT COUNT(*) AS count FROM videos`).get()).toEqual({ count: 4 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM video_locations`).get()).toEqual({ count: 5 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM takeout_location_albums`).get()).toEqual({
      count: 3,
    });
  });

  it('falls back to file mtime without depending on the local time zone', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const file = path.join(takeout, 'Unfiled', 'fallback.webm');
    write(file, 'fallback');
    const instant = new Date('2023-07-08T09:10:11.000Z');
    fs.utimesSync(file, instant, instant);
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    const row = db
      .prepare(`SELECT captured_at AS capturedAt, captured_at_source AS source FROM videos`)
      .get();
    expect(row).toEqual({ capturedAt: instant.toISOString(), source: 'file_time' });
  });
});
