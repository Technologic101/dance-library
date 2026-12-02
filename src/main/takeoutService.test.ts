import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openCatalog } from './db/catalog';
import { createLibraryService } from './libraryService';
import { walkLibrary, walkVideos } from './indexer/walk';
import type { ScanDeps } from './indexer/scan';

const roots: string[] = [];
const databases: Database.Database[] = [];

afterEach(() => {
  vi.restoreAllMocks();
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
  it('marks unknown copy need and reports unverified sibling locations', async () => {
    const root = fixture();
    const drive = path.join(root, 'drive');
    const takeout = path.join(root, 'takeout');
    write(path.join(drive, 'shared.mp4'), 'shared');
    write(path.join(takeout, 'shared.mp4'), 'shared');
    write(path.join(takeout, 'unknown.mp4'), 'unknown');
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.addPaths([drive]);
    await service.importTakeout(takeout);
    db.prepare(
      `UPDATE video_locations SET identity_verified = 0
       WHERE filename IN ('shared.mp4', 'unknown.mp4') AND library_id IN
         (SELECT id FROM libraries WHERE source_kind = 'takeout')`,
    ).run();
    // Model a verified durable drive without writing outside the test temp directory.
    db.prepare(
      `UPDATE video_locations SET path = '/Volumes/Dance Archive/shared.mp4'
       WHERE filename = 'shared.mp4' AND library_id IN
         (SELECT id FROM libraries WHERE source_kind = 'folder')`,
    ).run();

    const report = service.consolidationReport();
    expect(report.driveOnly[0]).toMatchObject({
      title: 'shared.mp4',
      wouldNeedCopying: false,
      hasUnverifiedCopies: true,
    });
    expect(report.unverified[0]).toMatchObject({
      title: 'unknown.mp4',
      wouldNeedCopying: null,
      hasUnverifiedCopies: true,
    });
  });

  it('marks copy need unknown when a Google-only item has an unverified drive location', async () => {
    const root = fixture();
    const drive = path.join(root, 'drive');
    const takeout = path.join(root, 'takeout');
    write(path.join(drive, 'shared.mp4'), 'shared');
    write(path.join(takeout, 'shared.mp4'), 'shared');
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.addPaths([drive]);
    await service.importTakeout(takeout);
    db.prepare(
      `UPDATE video_locations SET identity_verified = 0
       WHERE library_id IN (SELECT id FROM libraries WHERE source_kind = 'folder')`,
    ).run();

    expect(service.consolidationReport().googleOnly[0]).toMatchObject({
      title: 'shared.mp4',
      wouldNeedCopying: null,
      hasUnverifiedCopies: true,
    });
  });

  it('keeps a Google-only copy need unknown when a Takeout sibling is unverified', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    write(path.join(takeout, 'known.mp4'), 'known');
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    db.prepare(
      `INSERT INTO video_locations (
         id, video_id, library_id, path, path_key, filename, presence, identity_verified,
         source_kind, created_at, updated_at
       )
       SELECT 'unverified-takeout-copy', video_id, library_id, path || '.duplicate',
         path_key || '.duplicate', filename, 'present', 0, 'takeout', created_at, updated_at
       FROM video_locations WHERE filename = 'known.mp4'`,
    ).run();

    expect(service.consolidationReport().googleOnly[0]).toMatchObject({
      title: 'known.mp4',
      wouldNeedCopying: null,
      hasUnverifiedCopies: true,
      unverifiedSources: ['takeout'],
    });
  });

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
    expect(first.report.counts).toEqual({
      both: 1,
      driveOnly: 1,
      googleOnly: 2,
      unverified: 0,
    });
    expect(first.report.both[0]?.title).toBe('shared.mp4');
    expect(first.report.googleOnly.every((item) => item.wouldNeedCopying)).toBe(true);
    // Test fixtures live under the OS temp directory, so the drive-only file is not durable.
    expect(first.report.driveOnly.every((item) => item.wouldNeedCopying)).toBe(true);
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
    expect(db.prepare(`SELECT COUNT(*) AS count FROM takeout_export_files`).get()).toEqual({
      count: 3,
    });
  });

  it('keeps the first snapshot files when a changed Takeout creates a second export', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const video = path.join(takeout, 'clip.mp4');
    write(video, 'first version');
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);

    write(path.join(takeout, 'added.mp4'), 'changed export');
    await service.importTakeout(takeout);

    expect(db.prepare(`SELECT COUNT(*) AS count FROM takeout_exports`).get()).toEqual({ count: 2 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM takeout_export_files`).get()).toEqual({
      count: 3,
    });
  });

  it('returns a successful import when snapshot persistence fails', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    write(path.join(takeout, 'clip.mp4'), 'clip');
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    db.exec(`
      CREATE TRIGGER fail_snapshot BEFORE INSERT ON takeout_exports
      BEGIN SELECT RAISE(ABORT, 'snapshot failed'); END
    `);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = await createLibraryService(db, path.join(root, 'thumbs'), deps()).importTakeout(
      takeout,
    );

    expect(result.scan).toMatchObject({ discovered: 1, added: 1, errors: 0 });
    expect(warning).toHaveBeenCalledWith('Could not persist Takeout snapshot:', expect.any(Error));
  });

  it('rejects a Takeout nested below the managed library', async () => {
    const root = fixture();
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(
      db,
      path.join(root, 'thumbs'),
      deps(),
      path.join(root, 'app-data'),
    );
    const managed = service.getManagedLibraryPath();
    const takeout = path.join(managed, 'nested-takeout');
    write(path.join(takeout, 'clip.mp4'), 'clip');

    await expect(service.importTakeout(takeout)).rejects.toThrow(/overlap/);
    expect(db.prepare(`SELECT COUNT(*) AS count FROM libraries`).get()).toEqual({ count: 0 });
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
      'dance.mp4',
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
    expect(byName.get('dance.mp4')?.date).toBe('2024-01-05T03:04:05.000Z');
    expect(byName.get('dance-edited.mp4')?.date).toBe('2024-01-05T03:04:05.000Z');
  });

  it('chooses deterministically between equally scored titled sidecars', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    write(path.join(takeout, 'clip.mp4'), 'clip');
    write(
      path.join(takeout, 'a.json'),
      JSON.stringify({ title: 'clip.mp4', photoTakenTime: { timestamp: '1704164645' } }),
    );
    write(
      path.join(takeout, 'b.json'),
      JSON.stringify({ title: 'clip.mp4', photoTakenTime: { timestamp: '1704251045' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    const result = await service.importTakeout(takeout);
    expect(result.sidecarsRead).toBe(1);
    expect(db.prepare(`SELECT captured_at AS date FROM videos`).get()).toEqual({
      date: '2024-01-02T03:04:05.000Z',
    });
  });

  it('assigns a tied sidecar after the other video is matched at a higher score', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    write(path.join(takeout, 'clip(1).mp4'), 'first');
    write(path.join(takeout, 'clip (1).mp4'), 'second');
    write(
      path.join(takeout, 'clip(1).mp4.json'),
      JSON.stringify({
        title: 'clip(1).mp4',
        photoTakenTime: { timestamp: '1704164645' },
      }),
    );
    write(
      path.join(takeout, 'clip.mp4.supplemental-metadata(1).json'),
      JSON.stringify({ title: 'clip.mp4', photoTakenTime: { timestamp: '1704251045' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);

    const result = await createLibraryService(db, path.join(root, 'thumbs'), deps()).importTakeout(
      takeout,
    );

    expect(result.sidecarsRead).toBe(2);
    const rows = db
      .prepare(
        `SELECT vl.filename, v.captured_at AS date
         FROM video_locations vl JOIN videos v ON v.id = vl.video_id`,
      )
      .all() as { filename: string; date: string }[];
    expect(Object.fromEntries(rows.map((row) => [row.filename, row.date]))).toEqual({
      'clip(1).mp4': '2024-01-02T03:04:05.000Z',
      'clip (1).mp4': '2024-01-03T03:04:05.000Z',
    });
  });

  it('assigns modern supplemental sidecars before resolving same-score ties', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    write(path.join(takeout, 'clip(1).mp4'), 'first');
    write(path.join(takeout, 'clip (1).mp4'), 'second');
    write(
      path.join(takeout, 'clip(1).mp4.supplemental-metadata.json'),
      JSON.stringify({ title: 'clip(1).mp4', photoTakenTime: { timestamp: '1704164645' } }),
    );
    write(
      path.join(takeout, 'clip.mp4.supplemental-metadata(1).json'),
      JSON.stringify({ title: 'clip.mp4', photoTakenTime: { timestamp: '1704251045' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);

    const result = await createLibraryService(db, path.join(root, 'thumbs'), deps()).importTakeout(
      takeout,
    );

    expect(result.sidecarsRead).toBe(2);
    const rows = db
      .prepare(
        `SELECT vl.filename, v.captured_at AS date
         FROM video_locations vl JOIN videos v ON v.id = vl.video_id`,
      )
      .all() as { filename: string; date: string }[];
    expect(Object.fromEntries(rows.map((row) => [row.filename, row.date]))).toEqual({
      'clip(1).mp4': '2024-01-02T03:04:05.000Z',
      'clip (1).mp4': '2024-01-03T03:04:05.000Z',
    });
  });

  it('does not mark every video ambiguous when a titled outer-duplicate sidecar ties', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    write(path.join(takeout, 'clip(1).mp4'), 'first');
    write(path.join(takeout, 'clip (1).mp4'), 'second');
    write(
      path.join(takeout, 'a(1).json'),
      JSON.stringify({ title: 'clip(1).mp4', photoTakenTime: { timestamp: '1704164645' } }),
    );
    write(
      path.join(takeout, 'clip.mp4.supplemental-metadata(1).json'),
      JSON.stringify({ title: 'clip.mp4', photoTakenTime: { timestamp: '1704251045' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);

    const result = await createLibraryService(db, path.join(root, 'thumbs'), deps()).importTakeout(
      takeout,
    );

    expect(result.sidecarsRead).toBe(2);
    const dates = db
      .prepare(`SELECT captured_at AS date FROM videos ORDER BY captured_at`)
      .all() as { date: string }[];
    expect(dates).toEqual([
      { date: '2024-01-02T03:04:05.000Z' },
      { date: '2024-01-03T03:04:05.000Z' },
    ]);
  });

  it('yields while building indexes and resolving a tie group', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    write(path.join(takeout, 'clip(1).mp4'), 'first');
    write(path.join(takeout, 'clip (1).mp4'), 'second');
    write(
      path.join(takeout, 'clip(1).mp4.json'),
      JSON.stringify({ title: 'clip(1).mp4', photoTakenTime: { timestamp: '1704164645' } }),
    );
    write(
      path.join(takeout, 'clip.mp4.supplemental-metadata(1).json'),
      JSON.stringify({ title: 'clip.mp4', photoTakenTime: { timestamp: '1704251045' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    let clock = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (clock += 11));
    const immediate = vi.spyOn(global, 'setImmediate');

    await service.importTakeout(takeout);

    expect(immediate.mock.calls.length).toBeGreaterThanOrEqual(4);
  });

  it('does not record container or year folders without album metadata', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    write(path.join(takeout, 'Google Photos', 'Photos from 2024', 'clip.mp4'), 'clip');
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    const result = await service.importTakeout(takeout);
    expect(result.albumReferences).toBe(0);
    expect(db.prepare(`SELECT COUNT(*) AS count FROM takeout_location_albums`).get()).toEqual({
      count: 0,
    });
  });

  it('shares a numbered original sidecar with only its numbered edited copy', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    for (const name of ['dance(1).mp4', 'dance-edited(1).mp4'])
      write(path.join(takeout, name), name);
    write(
      path.join(takeout, 'dance.mp4(1).json'),
      JSON.stringify({ title: 'dance.mp4', photoTakenTime: { timestamp: '1704164645' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    const rows = db.prepare(`SELECT captured_at AS date FROM videos`).all();
    expect(rows).toEqual([
      { date: '2024-01-02T03:04:05.000Z' },
      { date: '2024-01-02T03:04:05.000Z' },
    ]);
  });

  it('matches genuinely truncated Takeout sidecars before parsing incomplete extensions', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const noExtensionLeft = `${'a'.repeat(47)}.mp4`;
    const partialSupplemental = `${'b'.repeat(40)}.mp4`;
    const duplicateStem = 'c'.repeat(47);
    const duplicate = `${duplicateStem} (1).mp4`;
    for (const name of [noExtensionLeft, partialSupplemental, duplicate]) {
      write(path.join(takeout, name), name);
    }
    write(
      path.join(takeout, `${noExtensionLeft.slice(0, 46)}.json`),
      JSON.stringify({ photoTakenTime: { timestamp: '1704164645' } }),
    );
    write(
      path.join(takeout, `${`${partialSupplemental}.supplemental-metadata`.slice(0, 46)}.json`),
      JSON.stringify({ title: partialSupplemental, photoTakenTime: { timestamp: '1704251045' } }),
    );
    write(
      path.join(takeout, `${`${duplicateStem}.mp4.supplemental-metadata`.slice(0, 46)}(1).json`),
      JSON.stringify({
        title: `${duplicateStem}.mp4`,
        photoTakenTime: { timestamp: '1704337445' },
      }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    const result = await service.importTakeout(takeout);
    expect(result.sidecarsRead).toBe(3);
    const rows = db
      .prepare(
        `SELECT vl.filename, v.captured_at AS date
         FROM video_locations vl JOIN videos v ON v.id = vl.video_id`,
      )
      .all() as { filename: string; date: string }[];
    expect(Object.fromEntries(rows.map((row) => [row.filename, row.date]))).toMatchObject({
      [noExtensionLeft]: '2024-01-02T03:04:05.000Z',
      [partialSupplemental]: '2024-01-03T03:04:05.000Z',
      [duplicate]: '2024-01-04T03:04:05.000Z',
    });
  });

  it('matches Takeout-replaced punctuation in truncated and shortened titles', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const originalAmpersand = `Ana & Luis ${'a'.repeat(30)}.mp4`;
    const videoAmpersand = originalAmpersand.replace('&', '_');
    const originalApostrophe = `Dancer's ${'b'.repeat(55)}.mp4`;
    const videoApostrophe = `${originalApostrophe.replace("'", '_').slice(0, 46)}.mp4`;
    write(path.join(takeout, videoAmpersand), 'ampersand');
    write(path.join(takeout, videoApostrophe), 'apostrophe');
    write(
      path.join(takeout, `${`${videoAmpersand}.supplemental-metadata`.slice(0, 46)}.json`),
      JSON.stringify({
        title: originalAmpersand,
        photoTakenTime: { timestamp: '1704164645' },
      }),
    );
    write(
      path.join(takeout, `${`${videoApostrophe}.supplemental-metadata`.slice(0, 46)}.json`),
      JSON.stringify({
        title: originalApostrophe,
        photoTakenTime: { timestamp: '1704251045' },
      }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());

    const result = await service.importTakeout(takeout);

    expect(result.sidecarsRead).toBe(2);
    const rows = db
      .prepare(
        `SELECT vl.filename, v.captured_at AS date
         FROM video_locations vl JOIN videos v ON v.id = vl.video_id`,
      )
      .all() as { filename: string; date: string }[];
    expect(Object.fromEntries(rows.map((row) => [row.filename, row.date]))).toMatchObject({
      [videoAmpersand]: '2024-01-02T03:04:05.000Z',
      [videoApostrophe]: '2024-01-03T03:04:05.000Z',
    });
  });

  it('prefers an original over its edited sibling for an untitled truncated sidecar', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const stem = 'o'.repeat(47);
    write(path.join(takeout, `${stem}.mp4`), 'original');
    write(path.join(takeout, `${stem}-edited.mp4`), 'edited');
    write(
      path.join(takeout, `${stem.slice(0, 46)}.json`),
      JSON.stringify({ photoTakenTime: { timestamp: '1704164645' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());

    const result = await service.importTakeout(takeout);

    expect(result.sidecarsRead).toBe(2);
    const rows = db
      .prepare(
        `SELECT vl.filename, v.captured_at AS date
         FROM video_locations vl JOIN videos v ON v.id = vl.video_id`,
      )
      .all() as { filename: string; date: string }[];
    expect(rows.map((row) => row.date)).toEqual([
      '2024-01-02T03:04:05.000Z',
      '2024-01-02T03:04:05.000Z',
    ]);
  });

  it('does not resolve an untitled sidecar when a second unrelated original ties', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const prefix = 'x'.repeat(46);
    for (const name of [`${prefix}1.mp4`, `${prefix}1-edited.mp4`, `${prefix}2.mp4`])
      write(path.join(takeout, name), name);
    write(
      path.join(takeout, `${prefix}.json`),
      JSON.stringify({ photoTakenTime: { timestamp: '1704164645' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    await createLibraryService(db, path.join(root, 'thumbs'), deps()).importTakeout(takeout);

    expect(
      db
        .prepare(`SELECT COUNT(*) AS count FROM videos WHERE captured_at_source = 'metadata'`)
        .get(),
    ).toEqual({ count: 0 });
  });

  it('does not apply replacement sidecar metadata after the replacement hash fails', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const album = path.join(takeout, 'Album');
    const video = path.join(album, 'clip.mp4');
    const sidecar = path.join(album, 'clip.mp4.json');
    write(video, 'old');
    write(sidecar, JSON.stringify({ photoTakenTime: { timestamp: '1704164645' } }));
    write(path.join(album, 'metadata.json'), JSON.stringify({ title: 'Old album' }));
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const custom = deps();
    const service = createLibraryService(db, path.join(root, 'thumbs'), custom);
    await service.importTakeout(takeout);

    fs.writeFileSync(video, 'replacement-content');
    fs.writeFileSync(sidecar, JSON.stringify({ photoTakenTime: { timestamp: '1704251045' } }));
    fs.writeFileSync(path.join(album, 'metadata.json'), JSON.stringify({ title: 'New album' }));
    custom.hash = async (file) => {
      if (file === video) throw new Error('EIO');
      return deps().hash(file);
    };
    await service.importTakeout(takeout);

    expect(db.prepare(`SELECT captured_at AS date FROM videos`).get()).toEqual({
      date: '2024-01-02T03:04:05.000Z',
    });
    expect(db.prepare(`SELECT name FROM takeout_location_albums`).all()).toEqual([
      { name: 'Old album' },
    ]);
  });

  it('does not match a longer video to a shorter titled stem', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const titleStem = 'q'.repeat(46);
    const video = `${titleStem}x.mp4`;
    write(path.join(takeout, video), 'unrelated');
    write(
      path.join(takeout, `${titleStem}.json`),
      JSON.stringify({
        title: `${titleStem}.mp4`,
        photoTakenTime: { timestamp: '1704164645' },
      }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());

    const result = await service.importTakeout(takeout);

    expect(result.sidecarsRead).toBe(0);
    expect(db.prepare(`SELECT captured_at_source AS source FROM videos`).get()).toEqual({
      source: 'file_time',
    });
  });

  it("does not give an absent duplicate's titled sidecar to the original", async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    write(path.join(takeout, 'clip(1).mp4'), 'original');
    write(
      path.join(takeout, 'clip(1).mp4(1).json'),
      JSON.stringify({ title: 'clip(1).mp4', photoTakenTime: { timestamp: '1704164645' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    expect(db.prepare(`SELECT captured_at_source AS source FROM videos`).get()).toEqual({
      source: 'file_time',
    });
  });

  it("keeps an original's own sidecar separate from its numbered duplicate", async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    write(path.join(takeout, 'clip(1).mp4'), 'original');
    write(path.join(takeout, 'clip(1)(1).mp4'), 'duplicate');
    write(
      path.join(takeout, 'clip(1).mp4.json'),
      JSON.stringify({ title: 'clip(1).mp4', photoTakenTime: { timestamp: '1704251045' } }),
    );
    write(
      path.join(takeout, 'clip(1).mp4(1).json'),
      JSON.stringify({ title: 'clip(1).mp4', photoTakenTime: { timestamp: '1704164645' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    const rows = db
      .prepare(
        `SELECT vl.filename, v.captured_at AS date
         FROM video_locations vl JOIN videos v ON v.id = vl.video_id`,
      )
      .all() as { filename: string; date: string }[];
    expect(Object.fromEntries(rows.map((row) => [row.filename, row.date]))).toEqual({
      'clip(1).mp4': '2024-01-03T03:04:05.000Z',
      'clip(1)(1).mp4': '2024-01-02T03:04:05.000Z',
    });
  });

  it('rejects truncated photo sidecars and unrelated edited-video prefixes', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const prefix = 'x'.repeat(46);
    write(path.join(takeout, `${prefix}b.mp4`), 'video-b');
    write(path.join(takeout, `${prefix}c.mp4`), 'video-c');
    write(path.join(takeout, `${prefix}c-edited.mp4`), 'video-c-edit');
    write(
      path.join(takeout, `${prefix}.json`),
      JSON.stringify({ title: `${prefix}a.jpg`, photoTakenTime: { timestamp: '1704164645' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    const rows = db
      .prepare(
        `SELECT vl.filename, v.captured_at_source AS source
         FROM video_locations vl JOIN videos v ON v.id = vl.video_id`,
      )
      .all() as { filename: string; source: string }[];
    expect(rows.every((row) => row.source !== 'metadata')).toBe(true);
  });

  it('lets an edited video share only the sidecar matched by its sibling', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const prefix = 'p'.repeat(46);
    for (const name of [`${prefix}a.mp4`, `${prefix}b.mp4`, `${prefix}b-edited.mp4`])
      write(path.join(takeout, name), name);
    write(
      path.join(takeout, `${prefix}.json`),
      JSON.stringify({ title: `${prefix}a.mp4`, photoTakenTime: { timestamp: '1704164645' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    const rows = db
      .prepare(
        `SELECT vl.filename, v.captured_at_source AS source
         FROM video_locations vl JOIN videos v ON v.id = vl.video_id`,
      )
      .all() as { filename: string; source: string }[];
    const byName = new Map(rows.map((row) => [row.filename, row.source]));
    expect(byName.get(`${prefix}a.mp4`)).toBe('metadata');
    expect(byName.get(`${prefix}b.mp4`)).not.toBe('metadata');
    expect(byName.get(`${prefix}b-edited.mp4`)).not.toBe('metadata');
  });

  it('keeps distinct Unicode titles matched to their own sidecars', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    for (const [name, timestamp] of [
      ['Сальса.mp4', '1704164645'],
      ['Зук.mp4', '1704251045'],
      ['Aula é.mp4', '1704337445'],
      ['Aula ü.mp4', '1704423845'],
    ]) {
      write(path.join(takeout, name), name);
      write(
        path.join(takeout, `${name}.supplemental-metadata.json`),
        JSON.stringify({ title: name, photoTakenTime: { timestamp } }),
      );
    }
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    const rows = db
      .prepare(
        `SELECT vl.filename, v.captured_at AS date
         FROM video_locations vl JOIN videos v ON v.id = vl.video_id`,
      )
      .all() as { filename: string; date: string }[];
    expect(Object.fromEntries(rows.map((row) => [row.filename, row.date]))).toEqual({
      'Сальса.mp4': '2024-01-02T03:04:05.000Z',
      'Зук.mp4': '2024-01-03T03:04:05.000Z',
      'Aula é.mp4': '2024-01-04T03:04:05.000Z',
      'Aula ü.mp4': '2024-01-05T03:04:05.000Z',
    });
  });

  it('matches a decomposed sidecar name to an NFC video name', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const videoName = 'Caf\u00e9.mp4';
    const decomposedName = 'Cafe\u0301.mp4';
    write(path.join(takeout, videoName), 'clip');
    write(
      path.join(takeout, `${decomposedName}.json`),
      JSON.stringify({ photoTakenTime: { timestamp: '1704164645' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());

    expect((await service.importTakeout(takeout)).sidecarsRead).toBe(1);
    expect(db.prepare(`SELECT captured_at AS date FROM videos`).get()).toEqual({
      date: '2024-01-02T03:04:05.000Z',
    });
  });

  it("does not give an absent Unicode video's sidecar to another title", async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    write(path.join(takeout, 'Зук.mp4'), 'zouk');
    write(
      path.join(takeout, 'Сальса.mp4.json'),
      JSON.stringify({ title: 'Сальса.mp4', photoTakenTime: { timestamp: '1704164645' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    expect(db.prepare(`SELECT captured_at_source AS source FROM videos`).get()).toEqual({
      source: 'file_time',
    });
  });

  it('matches titled shortened video stems, plain and numbered', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const fullStem = 'a'.repeat(60);
    const shortStem = fullStem.slice(0, 47);
    for (const [index, suffix] of ['', ' (1)'].entries())
      write(path.join(takeout, `${shortStem}${suffix}.mp4`), `video-${index}`);
    write(
      path.join(takeout, `${fullStem.slice(0, 46)}.json`),
      JSON.stringify({ title: `${fullStem}.mp4`, photoTakenTime: { timestamp: '1704164645' } }),
    );
    write(
      path.join(takeout, `${fullStem.slice(0, 46)}(1).json`),
      JSON.stringify({ title: `${fullStem}.mp4`, photoTakenTime: { timestamp: '1704251045' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    const dates = db.prepare(`SELECT captured_at AS date FROM videos ORDER BY captured_at`).all();
    expect(dates).toEqual([
      { date: '2024-01-02T03:04:05.000Z' },
      { date: '2024-01-03T03:04:05.000Z' },
    ]);
  });

  it('uses an edited video own sidecar before inheriting from its sibling', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    for (const name of ['Workshop.mp4', 'Workshop-edited.mp4'])
      write(path.join(takeout, name), name);
    write(
      path.join(takeout, 'Workshop.mp4.json'),
      JSON.stringify({ photoTakenTime: { timestamp: '1704164645' } }),
    );
    write(
      path.join(takeout, 'Workshop-edited.mp4.json'),
      JSON.stringify({ photoTakenTime: { timestamp: '1704251045' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    const rows = db
      .prepare(
        `SELECT vl.filename, v.captured_at AS date
         FROM video_locations vl JOIN videos v ON v.id = vl.video_id`,
      )
      .all() as { filename: string; date: string }[];
    expect(Object.fromEntries(rows.map((row) => [row.filename, row.date]))).toEqual({
      'Workshop.mp4': '2024-01-02T03:04:05.000Z',
      'Workshop-edited.mp4': '2024-01-03T03:04:05.000Z',
    });
  });

  it('matches an edited video own sidecar when no sibling exists', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    write(path.join(takeout, 'Workshop-edited.mp4'), 'edited');
    write(
      path.join(takeout, 'Workshop-edited.mp4.json'),
      JSON.stringify({ photoTakenTime: { timestamp: '1704164645' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    expect(db.prepare(`SELECT captured_at AS date FROM videos`).get()).toEqual({
      date: '2024-01-02T03:04:05.000Z',
    });
  });

  it('keeps supplemental sidecars for an inner-number name and its duplicate separate', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    for (const name of ['clip(1).mp4', 'clip(1)(1).mp4']) write(path.join(takeout, name), name);
    write(
      path.join(takeout, 'clip(1).mp4.supplemental-metadata.json'),
      JSON.stringify({ title: 'clip(1).mp4', photoTakenTime: { timestamp: '1704251045' } }),
    );
    write(
      path.join(takeout, 'clip(1).mp4.supplemental-metadata(1).json'),
      JSON.stringify({ title: 'clip(1).mp4', photoTakenTime: { timestamp: '1704164645' } }),
    );
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    const rows = db
      .prepare(
        `SELECT vl.filename, v.captured_at AS date
         FROM video_locations vl JOIN videos v ON v.id = vl.video_id`,
      )
      .all() as { filename: string; date: string }[];
    expect(Object.fromEntries(rows.map((row) => [row.filename, row.date]))).toEqual({
      'clip(1).mp4': '2024-01-03T03:04:05.000Z',
      'clip(1)(1).mp4': '2024-01-02T03:04:05.000Z',
    });
  });

  it.each(['clip(1).mp4.json', 'clip(1).mp4.supplemental-metadata.json'])(
    "does not give an inner-number original's %s sidecar to its absent duplicate",
    async (sidecarName) => {
      const root = fixture();
      const takeout = path.join(root, 'takeout');
      write(path.join(takeout, 'clip(1)(1).mp4'), 'duplicate');
      write(
        path.join(takeout, sidecarName),
        JSON.stringify({ title: 'clip(1).mp4', photoTakenTime: { timestamp: '1704164645' } }),
      );
      const db = openCatalog(path.join(root, 'catalog.sqlite'));
      databases.push(db);
      const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
      await service.importTakeout(takeout);
      expect(db.prepare(`SELECT captured_at_source AS source FROM videos`).get()).toEqual({
        source: 'file_time',
      });
    },
  );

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
    expect(service.consolidationReport().counts).toEqual({
      both: 0,
      driveOnly: 0,
      googleOnly: 0,
      unverified: 0,
    });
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

  it('only lets a linked Takeout copy replace a strictly weaker drive date', async () => {
    const root = fixture();
    const drive = path.join(root, 'drive');
    const takeout = path.join(root, 'takeout');
    write(path.join(drive, 'file-time.mov'), 'file-time-content');
    write(path.join(takeout, 'exported-file-time.mov'), 'file-time-content');
    write(path.join(drive, '2018-03-04 missing.mov'), 'missing-content');
    write(path.join(takeout, 'missing.mov'), 'missing-content');
    write(path.join(drive, 'embedded.mov'), 'probe-content');
    write(path.join(takeout, '2024-05-06 probe-failed.mov'), 'probe-content');
    const custom = deps();
    const baseStat = custom.stat;
    custom.stat = async (file) => ({
      ...(await baseStat(file)),
      mtime: new Date(
        file.includes('exported-file-time')
          ? '2026-01-02T00:00:00.000Z'
          : file.endsWith(`${path.sep}missing.mov`)
            ? '2201-01-02T00:00:00.000Z'
            : '2019-01-02T00:00:00.000Z',
      ),
    });
    custom.probe = async (file) => {
      if (file.includes('probe-failed')) throw new Error('transient probe failure');
      return {
        durationMs: 1000,
        width: 320,
        height: 240,
        videoCodec: 'h264',
        metadataCreatedAt: file.endsWith(`${path.sep}embedded.mov`)
          ? '2017-02-03T04:05:06.000Z'
          : null,
        error: null,
      };
    };
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), custom);
    await service.addPaths([drive]);
    await service.importTakeout(takeout);
    const rows = db
      .prepare(
        `SELECT vl.filename, v.captured_at AS date, v.captured_at_source AS source
         FROM video_locations vl JOIN videos v ON v.id = vl.video_id
         WHERE vl.library_id = (SELECT id FROM libraries WHERE source_kind = 'folder')`,
      )
      .all() as { filename: string; date: string; source: string }[];
    const byName = new Map(rows.map((row) => [row.filename, row]));
    expect(byName.get('file-time.mov')).toMatchObject({
      date: '2019-01-02T00:00:00.000Z',
      source: 'file_time',
    });
    expect(byName.get('2018-03-04 missing.mov')).toMatchObject({
      date: '2018-03-04',
      source: 'filename',
    });
    expect(byName.get('embedded.mov')).toMatchObject({
      date: '2017-02-03T04:05:06.000Z',
      source: 'metadata',
    });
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

  it('keeps a Takeout sidecar date when the matching drive is scanned later', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const drive = path.join(root, 'drive');
    write(path.join(takeout, 'export.mp4'), 'same');
    write(
      path.join(takeout, 'export.mp4.json'),
      JSON.stringify({ photoTakenTime: { timestamp: '1704164645' } }),
    );
    write(path.join(drive, '2025-06-07 renamed.mp4'), 'same');
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
    await service.importTakeout(takeout);
    await service.addPaths([drive]);
    expect(
      db
        .prepare(
          `SELECT captured_at AS date, captured_at_source AS source,
             metadata_created_at AS metadata FROM videos`,
        )
        .get(),
    ).toEqual({
      date: '2024-01-02T03:04:05.000Z',
      source: 'metadata',
      metadata: '2024-01-02T03:04:05.000Z',
    });
  });

  it('keeps a Takeout photoTakenTime over equal-rank embedded metadata from a later copy', async () => {
    const root = fixture();
    const takeout = path.join(root, 'takeout');
    const drive = path.join(root, 'drive');
    write(path.join(takeout, 'export.mp4'), 'same');
    write(
      path.join(takeout, 'export.mp4.json'),
      JSON.stringify({ photoTakenTime: { timestamp: '1704164645' } }),
    );
    write(path.join(drive, 'copy.mp4'), 'same');
    const custom = deps();
    custom.probe = async (file) => ({
      durationMs: 1000,
      width: 320,
      height: 240,
      videoCodec: 'h264',
      metadataCreatedAt: file.includes(`${path.sep}drive${path.sep}`)
        ? '2018-02-03T04:05:06.000Z'
        : null,
      error: null,
    });
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), custom);

    await service.importTakeout(takeout);
    await service.addPaths([drive]);

    expect(
      db.prepare(`SELECT captured_at AS date, metadata_created_at AS metadata FROM videos`).get(),
    ).toEqual({
      date: '2024-01-02T03:04:05.000Z',
      metadata: '2024-01-02T03:04:05.000Z',
    });
  });

  it('keeps the first equal-rank filename date when a differently named copy is linked', async () => {
    const root = fixture();
    const first = path.join(root, 'first');
    const second = path.join(root, 'second');
    write(path.join(first, '2019-05-01 clip.mp4'), 'same');
    write(path.join(second, '2021-06-02 copy.mp4'), 'same');
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), deps());

    await service.addPaths([first]);
    await service.addPaths([second]);

    expect(
      db.prepare(`SELECT captured_at AS date, captured_at_source AS source FROM videos`).get(),
    ).toEqual({ date: '2019-05-01', source: 'filename' });
  });

  it('prefers drive file time to Takeout file time in either scan order', async () => {
    for (const takeoutFirst of [false, true]) {
      const root = fixture();
      const drive = path.join(root, 'drive');
      const takeout = path.join(root, 'takeout');
      write(path.join(drive, 'drive.mp4'), 'same');
      write(path.join(takeout, 'export.mp4'), 'same');
      const custom = deps();
      const baseStat = custom.stat;
      custom.stat = async (file) => ({
        ...(await baseStat(file)),
        mtime: new Date(file.includes(`${path.sep}drive${path.sep}`) ? '2019-01-02' : '2026-01-02'),
      });
      const db = openCatalog(path.join(root, 'catalog.sqlite'));
      databases.push(db);
      const service = createLibraryService(db, path.join(root, 'thumbs'), custom);
      if (takeoutFirst) {
        await service.importTakeout(takeout);
        await service.addPaths([drive]);
      } else {
        await service.addPaths([drive]);
        await service.importTakeout(takeout);
      }
      expect(db.prepare(`SELECT captured_at AS date FROM videos`).get()).toEqual({
        date: '2019-01-02T00:00:00.000Z',
      });
    }
  });

  it('prefers a filename date to Takeout creationTime in either scan order', async () => {
    for (const takeoutFirst of [false, true]) {
      const root = fixture();
      const drive = path.join(root, 'drive');
      const takeout = path.join(root, 'takeout');
      write(path.join(drive, '2019-05-01 Zouk.mp4'), 'same');
      write(path.join(takeout, 'export.mp4'), 'same');
      write(
        path.join(takeout, 'export.mp4.json'),
        JSON.stringify({ creationTime: { timestamp: '1704164645' } }),
      );
      const db = openCatalog(path.join(root, 'catalog.sqlite'));
      databases.push(db);
      const service = createLibraryService(db, path.join(root, 'thumbs'), deps());
      if (takeoutFirst) {
        await service.importTakeout(takeout);
        await service.addPaths([drive]);
      } else {
        await service.addPaths([drive]);
        await service.importTakeout(takeout);
      }
      expect(
        db.prepare(`SELECT captured_at AS date, captured_at_source AS source FROM videos`).get(),
      ).toEqual({ date: '2019-05-01', source: 'filename' });
    }
  });

  it('keeps a drive file time above Takeout creationTime across scan orders and scanAll', async () => {
    for (const takeoutFirst of [false, true]) {
      const root = fixture();
      const drive = path.join(root, 'drive');
      const takeout = path.join(root, 'takeout');
      write(path.join(drive, 'drive.mp4'), 'same');
      write(path.join(takeout, 'export.mp4'), 'same');
      write(
        path.join(takeout, 'export.mp4.json'),
        JSON.stringify({ creationTime: { timestamp: '1704164645' } }),
      );
      const custom = deps();
      const baseStat = custom.stat;
      custom.stat = async (file) => ({
        ...(await baseStat(file)),
        mtime: new Date(file.includes(`${path.sep}drive${path.sep}`) ? '2019-01-02' : '2026-01-02'),
      });
      const db = openCatalog(path.join(root, 'catalog.sqlite'));
      databases.push(db);
      const service = createLibraryService(db, path.join(root, 'thumbs'), custom);
      if (takeoutFirst) {
        await service.importTakeout(takeout);
        await service.addPaths([drive]);
      } else {
        await service.addPaths([drive]);
        await service.importTakeout(takeout);
      }
      await service.scanAll();
      expect(
        db.prepare(`SELECT captured_at AS date, captured_at_source AS source FROM videos`).get(),
      ).toEqual({ date: '2019-01-02T00:00:00.000Z', source: 'file_time' });
    }
  });

  it('re-ranks a drive date when a missing location returns unchanged', async () => {
    const root = fixture();
    const drive = path.join(root, 'drive');
    const takeout = path.join(root, 'takeout');
    write(path.join(drive, 'drive.mp4'), 'same');
    write(path.join(takeout, 'export.mp4'), 'same');
    write(
      path.join(takeout, 'export.mp4.json'),
      JSON.stringify({ creationTime: { timestamp: '1704164645' } }),
    );
    const custom = deps();
    const baseStat = custom.stat;
    custom.stat = async (file) => ({
      ...(await baseStat(file)),
      mtime: new Date(file.includes(`${path.sep}drive${path.sep}`) ? '2019-01-02' : '2026-01-02'),
    });
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), custom);
    await service.addPaths([drive]);
    await service.importTakeout(takeout);
    db.prepare(
      `UPDATE video_locations SET presence = 'missing'
       WHERE library_id = (SELECT id FROM libraries WHERE source_kind = 'folder')`,
    ).run();
    await service.importTakeout(takeout);
    expect(db.prepare(`SELECT captured_at AS date FROM videos`).get()).toEqual({
      date: '2024-01-02T03:04:05.000Z',
    });

    await service.scanAll();

    expect(
      db.prepare(`SELECT captured_at AS date, captured_at_source AS source FROM videos`).get(),
    ).toEqual({ date: '2019-01-02T00:00:00.000Z', source: 'file_time' });
  });

  it('uses the stored supplier id when another location shared its old timestamp', async () => {
    const root = fixture();
    const drive = path.join(root, 'drive');
    const takeout = path.join(root, 'takeout');
    const takeoutFile = path.join(takeout, 'export.mp4');
    write(path.join(drive, 'drive.mp4'), 'same');
    write(takeoutFile, 'same');
    let takeoutTime = new Date('2019-01-02T00:00:00.000Z');
    const custom = deps();
    const baseStat = custom.stat;
    custom.stat = async (file) => ({
      ...(await baseStat(file)),
      mtime: file === takeoutFile ? takeoutTime : new Date('2019-01-02T00:00:00.000Z'),
    });
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), custom);
    await service.importTakeout(takeout);
    await service.addPaths([drive]);
    const supplier = db.prepare(`SELECT captured_at_location_id AS id FROM videos`).get() as {
      id: string;
    };
    expect(
      db.prepare(`SELECT source_kind AS source FROM video_locations WHERE id = ?`).get(supplier.id),
    ).toEqual({ source: 'folder' });

    takeoutTime = new Date('2025-06-07T00:00:00.000Z');
    const changed = new Date('2027-01-01T00:00:00.000Z');
    fs.utimesSync(takeoutFile, changed, changed);
    await service.importTakeout(takeout);

    expect(
      db.prepare(`SELECT captured_at AS date, captured_at_location_id AS id FROM videos`).get(),
    ).toEqual({ date: '2019-01-02T00:00:00.000Z', id: supplier.id });
  });

  it('accepts a corrected file time when rescanning the supplying location', async () => {
    const root = fixture();
    const drive = path.join(root, 'drive');
    const file = path.join(drive, 'clip.mp4');
    write(file, 'clip');
    let fileTime = new Date('2025-01-02T00:00:00.000Z');
    const custom = deps();
    const baseStat = custom.stat;
    custom.stat = async (candidate) => ({
      ...(await baseStat(candidate)),
      mtime: fileTime,
    });
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), custom);
    await service.addPaths([drive]);
    fileTime = new Date('2018-03-04T00:00:00.000Z');
    const changed = new Date('2027-01-01T00:00:00.000Z');
    fs.utimesSync(file, changed, changed);
    await service.scanAll();
    expect(db.prepare(`SELECT captured_at AS date FROM videos`).get()).toEqual({
      date: '2018-03-04T00:00:00.000Z',
    });
  });

  it('accepts Takeout creationTime after the supplying drive library is removed', async () => {
    const root = fixture();
    const drive = path.join(root, 'drive');
    const takeout = path.join(root, 'takeout');
    write(path.join(drive, 'clip.mp4'), 'same');
    write(path.join(takeout, 'export.mp4'), 'same');
    write(
      path.join(takeout, 'export.mp4.json'),
      JSON.stringify({ creationTime: { timestamp: '1704164645' } }),
    );
    const custom = deps();
    const baseStat = custom.stat;
    custom.stat = async (file) => ({
      ...(await baseStat(file)),
      mtime: new Date(file.includes(`${path.sep}drive${path.sep}`) ? '2019-01-02' : '2026-01-02'),
    });
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, path.join(root, 'thumbs'), custom);
    const added = await service.addPaths([drive]);
    await service.importTakeout(takeout);
    expect(db.prepare(`SELECT captured_at AS date FROM videos`).get()).toEqual({
      date: '2019-01-02T00:00:00.000Z',
    });

    await service.removeLibrary(added.added[0]!.id);
    await service.importTakeout(takeout);

    expect(
      db.prepare(`SELECT captured_at AS date, captured_at_source AS source FROM videos`).get(),
    ).toEqual({ date: '2024-01-02T03:04:05.000Z', source: 'metadata' });
  });
});
