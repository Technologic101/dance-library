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

  it('ignores malformed and out-of-range timestamps without aborting later scans', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const bad = ['1704164645000000', '1e20', '', '1704164645000'];
    for (const [index, timestamp] of bad.entries()) {
      write(path.join(takeout, `bad-${index}.mp4`), `bad-${index}`);
      write(
        path.join(takeout, `bad-${index}.mp4.json`),
        JSON.stringify({
          photoTakenTime: { timestamp },
          creationTime: { timestamp: '1704164645' },
        }),
      );
    }
    write(path.join(takeout, 'good.mp4'), 'good');
    write(
      path.join(takeout, 'good.mp4.json'),
      JSON.stringify({ photoTakenTime: { timestamp: '1704251045' } }),
    );
    const later = path.join(root, 'later');
    write(path.join(later, 'later.mp4'), 'later');
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    await service.addPaths([later]);
    const result = await service.scanAll();
    expect(result.errors).toBe(0);
    const dates = db
      .prepare(`SELECT captured_at AS date FROM videos ORDER BY captured_at`)
      .all() as {
      date: string;
    }[];
    expect(dates.filter((row) => row.date === '2024-01-02T03:04:05.000Z')).toHaveLength(4);
    expect(dates.some((row) => row.date === '2024-01-03T03:04:05.000Z')).toBe(true);
  });

  it('matches duplicate, truncated, conflicting, and edited sidecars one-to-one', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const prefix = 'PXL_20230708_091011123_really_long_shared_prefix_';
    const videos = [
      'clip.mp4',
      'clip (1).mp4',
      'clip1.mp4',
      `${prefix}a.mp4`,
      `${prefix}b.mp4`,
      'dance-edited.mp4',
    ];
    for (const name of videos) write(path.join(takeout, name), name);
    write(
      path.join(takeout, 'clip.mp4(1).json'),
      JSON.stringify({ title: 'clip.mp4', photoTakenTime: { timestamp: '1704164645' } }),
    );
    write(
      path.join(takeout, 'clip1.mp4.json'),
      JSON.stringify({ photoTakenTime: { timestamp: '1704251045' } }),
    );
    write(
      path.join(takeout, `${prefix.slice(0, 46)}.json`),
      JSON.stringify({ title: `${prefix}a.mp4`, photoTakenTime: { timestamp: '1704337445' } }),
    );
    write(
      path.join(takeout, 'dance.mp4.json'),
      JSON.stringify({ photoTakenTime: { timestamp: '1704423845' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    const rows = db
      .prepare(
        `SELECT vl.filename, v.captured_at AS date, v.captured_at_source AS source
         FROM video_locations vl JOIN videos v ON v.id = vl.video_id`,
      )
      .all() as { filename: string; date: string; source: string }[];
    const byName = new Map(rows.map((row) => [row.filename, row]));
    expect(byName.get('clip.mp4')?.source).toBe('file_time');
    expect(byName.get('clip (1).mp4')?.date).toBe('2024-01-02T03:04:05.000Z');
    expect(byName.get('clip1.mp4')?.date).toBe('2024-01-03T03:04:05.000Z');
    expect(byName.get(`${prefix}a.mp4`)?.date).toBe('2024-01-04T03:04:05.000Z');
    expect(byName.get(`${prefix}b.mp4`)?.source).toBe('filename');
    expect(byName.get('dance-edited.mp4')?.date).toBe('2024-01-05T03:04:05.000Z');
  });

  it('filters excluded videos from every report bucket and preserves comma album names', async () => {
    const root = fixture();
    const drive = path.join(root, 'drive');
    const takeout = path.join(root, 'takeout', 'album');
    write(path.join(drive, 'both.mp4'), 'both');
    write(path.join(drive, 'drive.mp4'), 'drive');
    write(path.join(takeout, 'both.mp4'), 'both');
    write(path.join(takeout, 'google.mp4'), 'google');
    write(path.join(takeout, 'metadata.json'), JSON.stringify({ title: 'Lisbon, May 2024' }));
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.addPaths([drive]);
    const imported = await service.importTakeout(path.dirname(takeout));
    expect(imported.report.googleOnly[0]?.albumNames).toEqual(['Lisbon, May 2024']);
    const ids = db.prepare(`SELECT id FROM videos`).all() as { id: string }[];
    await service.excludeVideos(ids.map((row) => row.id));
    expect(service.consolidationReport().counts).toEqual({ both: 0, driveOnly: 0, googleOnly: 0 });
  });

  it('uses Takeout mtime, preserves a linked filename date, and records takeout locations', async () => {
    const root = fixture();
    const drive = path.join(root, 'drive');
    const takeout = path.join(root, 'takeout');
    write(path.join(drive, '2019-05-01 Zouk.mp4'), 'same');
    write(path.join(takeout, 'video.mp4'), 'same');
    const custom = deps();
    const baseStat = custom.stat;
    custom.stat = async (file) => ({
      ...(await baseStat(file)),
      mtime: new Date('2020-01-02T00:00:00.000Z'),
      birthtime: new Date('2025-01-02T00:00:00.000Z'),
    });
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), custom);
    await service.addPaths([drive]);
    await service.importTakeout(takeout);
    expect(
      db.prepare(`SELECT captured_at AS date, captured_at_source AS source FROM videos`).get(),
    ).toEqual({ date: '2019-05-01', source: 'filename' });
    expect(
      db
        .prepare(`SELECT source_kind AS kind FROM video_locations WHERE filename = 'video.mp4'`)
        .get(),
    ).toEqual({ kind: 'takeout' });
  });

  it('does not let creationTime replace embedded metadata and accepts a UTF-8 BOM', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    write(path.join(takeout, 'clip.mp4'), 'clip');
    write(
      path.join(takeout, 'clip.mp4.json'),
      `\uFEFF${JSON.stringify({ creationTime: { timestamp: '1704164645' } })}`,
    );
    const custom = deps();
    custom.probe = async () => ({
      durationMs: 1000,
      width: 320,
      height: 240,
      videoCodec: 'h264',
      metadataCreatedAt: '2018-02-03T04:05:06.000Z',
      error: null,
    });
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), custom);
    const result = await service.importTakeout(takeout);
    expect(result.sidecarsRead).toBe(1);
    expect(
      db.prepare(`SELECT captured_at AS date, metadata_created_at AS metadata FROM videos`).get(),
    ).toEqual({ date: '2018-02-03T04:05:06.000Z', metadata: '2018-02-03T04:05:06.000Z' });
  });
});
