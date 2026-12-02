import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openCatalog } from './db/catalog';
import { createCopyPlanner, persistTakeoutSnapshot, type PlannerFs } from './copyPlanner';
import { IpcChannels } from '../shared/api';
import { consolidationReport } from './takeoutService';

const roots: string[] = [];
const databases: Database.Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function setup(freeBytes = 1000) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dance-copy-plan-'));
  roots.push(root);
  const db = openCatalog(path.join(root, 'catalog.sqlite'));
  databases.push(db);
  const io: PlannerFs = {
    exists: fs.existsSync,
    isFile(file) {
      try {
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    },
    mkdir(folder) {
      fs.mkdirSync(folder, { recursive: true });
    },
    freeBytes: async () => freeBytes,
    hashFile: async (file) =>
      createHash('sha256')
        .update(await fs.promises.readFile(file))
        .digest('hex'),
  };
  return { root, db, io, planner: createCopyPlanner(db, root, io) };
}

function addVideo(
  db: Database.Database,
  root: string,
  options: {
    id: string;
    name?: string;
    content?: string;
    kind?: 'folder' | 'takeout';
    verified?: boolean;
    capturedAt?: string | null;
    capturedAtSource?: 'metadata' | 'filename' | 'file_time' | null;
    folder?: string;
  },
) {
  const name = options.name ?? `${options.id}.mp4`;
  const folder =
    options.folder ?? path.join(root, options.kind === 'folder' ? 'Downloads' : 'Takeout');
  const file = path.join(folder, name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, options.content ?? options.id);
  const content = fs.readFileSync(file);
  const hash = createHash('sha256').update(content).digest('hex');
  const kind = options.kind ?? 'takeout';
  db.prepare(
    `INSERT INTO libraries (id, path, label, source_kind, created_at, updated_at) VALUES (?, ?, ?, ?, 'now', 'now')`,
  ).run(`lib-${options.id}`, folder, options.id, kind);
  db.prepare(
    `INSERT INTO videos (id, content_hash, full_hash, size_bytes, captured_at, captured_at_source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'now', 'now')`,
  ).run(
    options.id,
    hash,
    hash,
    content.length,
    options.capturedAt === undefined ? '2024-04-05T00:00:00.000Z' : options.capturedAt,
    options.capturedAtSource === undefined ? 'metadata' : options.capturedAtSource,
  );
  db.prepare(
    `INSERT INTO video_locations (id, video_id, library_id, path, path_key, filename, size_bytes, presence, identity_verified, source_kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'present', ?, ?, 'now', 'now')`,
  ).run(
    `loc-${options.id}`,
    options.id,
    `lib-${options.id}`,
    file,
    file.toLowerCase(),
    name,
    content.length,
    options.verified === false ? 0 : 1,
    kind,
  );
  return { file, hash, size: content.length, libraryId: `lib-${options.id}` };
}

describe('copy dry-run planner', () => {
  it('exposes planning only, with no copy execution IPC action', () => {
    expect(IpcChannels).toHaveProperty('buildCopyDryRunPlan');
    expect(IpcChannels).not.toHaveProperty('executeCopyPlan');
    expect(IpcChannels).not.toHaveProperty('copyVideos');
  });

  it('plans Google-only and temp-only files, totals bytes, years, and free space', async () => {
    const { root, db, planner } = setup(8);
    const google = addVideo(db, root, { id: 'google', content: '12345' });
    addVideo(db, root, { id: 'temp', content: '1234', kind: 'folder' });
    const before = { bytes: fs.readFileSync(google.file), mtime: fs.statSync(google.file).mtimeMs };
    const plan = await planner.buildPlan();
    expect(plan.candidates.map((entry) => entry.reason)).toEqual(['google-only', 'temp-only']);
    expect(plan.candidates[0]?.plannedDestination).toContain(path.join('Takeout imports', '2024'));
    expect(plan.totalBytes).toBe(9);
    expect(plan.freeBytes).toBe(8);
    expect(plan.hasEnoughSpace).toBe(false);
    expect(fs.readFileSync(google.file)).toEqual(before.bytes);
    expect(fs.statSync(google.file).mtimeMs).toBe(before.mtime);
  });

  it('agrees with the report for a relocated temporary root', async () => {
    const { root, db, io } = setup();
    const source = addVideo(db, root, { id: 'relocated', kind: 'folder' });
    const relocated = path.join(path.parse(root).root, 'Relocated Downloads', 'relocated.mp4');
    db.prepare(`UPDATE video_locations SET path = ? WHERE video_id = 'relocated'`).run(relocated);
    const planner = createCopyPlanner(
      db,
      root,
      {
        ...io,
        isFile: () => true,
        isReadable: () => true,
        stat: () => ({ size: source.size, mtimeNs: '0' }),
      },
      [path.dirname(relocated)],
    );
    expect((await planner.buildPlan()).candidates[0]?.reason).toBe('temp-only');
    expect(consolidationReport(db, [path.dirname(relocated)]).driveOnly[0]?.wouldNeedCopying).toBe(
      true,
    );
  });

  it('agrees with the report for an offline drive under a relocated temporary root', async () => {
    const { root, db, io } = setup();
    const drive = addVideo(db, root, { id: 'offline-relocated', kind: 'folder' });
    const relocated = path.join(path.parse(root).root, 'Relocated Downloads', 'offline.mp4');
    db.prepare(`UPDATE video_locations SET path = ? WHERE video_id = ?`).run(
      relocated,
      'offline-relocated',
    );
    db.prepare(`UPDATE libraries SET availability = 'offline' WHERE id = ?`).run(drive.libraryId);
    db.prepare(
      `INSERT INTO libraries (id,path,label,source_kind,created_at,updated_at)
       VALUES ('online-takeout', ?, 'takeout', 'takeout', 'now', 'now')`,
    ).run(path.join(root, 'Takeout-online'));
    const online = path.join(root, 'Takeout-online', 'offline.mp4');
    fs.mkdirSync(path.dirname(online), { recursive: true });
    fs.writeFileSync(online, 'offline-relocated');
    db.prepare(
      `INSERT INTO video_locations
       (id,video_id,library_id,path,path_key,filename,size_bytes,presence,identity_verified,source_kind,created_at,updated_at)
       VALUES ('online-location','offline-relocated','online-takeout',?,?,?,?,'present',1,'takeout','now','now')`,
    ).run(online, online.toLowerCase(), 'offline.mp4', fs.statSync(online).size);
    const tempRoots = [path.dirname(relocated)];
    const planner = createCopyPlanner(
      db,
      root,
      { ...io, stat: () => ({ size: drive.size, mtimeNs: '0' }) },
      tempRoots,
    );

    expect((await planner.buildPlan()).candidates[0]?.reason).toBe('temp-only');
    expect(consolidationReport(db, tempRoots).both[0]?.wouldNeedCopying).toBe(true);
  });

  it('skips a verified durable copy and excludes unknown verification', async () => {
    const { root, db, planner } = setup();
    addVideo(db, root, { id: 'durable', kind: 'folder' });
    db.prepare(
      `UPDATE video_locations SET path = '/Volumes/Dance Archive/durable.mp4' WHERE video_id = 'durable'`,
    ).run();
    addVideo(db, root, { id: 'unknown', verified: false });
    const plan = await planner.buildPlan();
    expect(plan.candidates).toHaveLength(0);
    expect(plan.skips.map((entry) => entry.reason)).toEqual([
      'verified-durable-copy',
      'verification-unknown',
    ]);
  });

  it('does not let a second Takeout snapshot hide a video without a durable copy', async () => {
    const { root, db, io, planner } = setup();
    const snap = addVideo(db, root, { id: 'snap', name: 'seen.mp4' });
    await persistTakeoutSnapshot(db, snap.libraryId, path.dirname(snap.file), io.hashFile);
    db.prepare(
      `INSERT INTO libraries (id, path, label, source_kind, created_at, updated_at) VALUES ('prior-lib', '/prior', 'prior', 'takeout', 'now', 'now')`,
    ).run();
    db.prepare(`UPDATE takeout_exports SET library_id = 'prior-lib'`).run();
    addVideo(db, root, { id: 'identical', name: 'same.mp4', content: 'same' });
    addVideo(db, root, { id: 'conflict', name: 'taken.mp4', content: 'new' });
    const library = planner.getLibraryPath();
    const year = path.join(library, 'Takeout imports', '2024');
    fs.mkdirSync(year, { recursive: true });
    fs.writeFileSync(path.join(year, 'same.mp4'), 'same');
    fs.writeFileSync(path.join(year, 'taken.mp4'), 'old');
    const plan = await planner.buildPlan();
    expect(plan.skips.map((entry) => entry.reason)).toEqual(['identical-destination']);
    expect(plan.candidates).toHaveLength(2);
    expect(plan.candidates.find((x) => x.videoId === 'snap')).toBeDefined();
    expect(plan.candidates.find((x) => x.videoId === 'conflict')?.plannedDestination).toBe(
      path.join(year, 'taken (1).mp4'),
    );
  });

  it('reserves planned names case- and Unicode-insensitively, including numbered sources', async () => {
    const { root, db, planner } = setup();
    for (const [id, name] of [
      ['a', 'X.mp4'],
      ['b', 'x.mp4'],
      ['c', 'café.mp4'],
      ['d', 'café.mp4'],
      ['e', 'x (1).mp4'],
    ] as const)
      addVideo(db, root, { id, name, content: id, folder: path.join(root, `Takeout-${id}`) });
    const names = (await planner.buildPlan()).candidates.map((x) =>
      path.basename(x.plannedDestination),
    );
    expect(names).toEqual(['X.mp4', 'x (1).mp4', 'café.mp4', 'café (1).mp4', 'x (2).mp4']);
  });

  it('uses Unknown date for file-time or missing dates but keeps real capture years', async () => {
    const { root, db, planner } = setup();
    addVideo(db, root, {
      id: 'real',
      capturedAt: '2020-02-03T00:00:00Z',
      capturedAtSource: 'metadata',
    });
    addVideo(db, root, {
      id: 'mtime',
      capturedAt: '2025-02-03T00:00:00Z',
      capturedAtSource: 'file_time',
    });
    addVideo(db, root, { id: 'none', capturedAt: null, capturedAtSource: null });
    const plan = await planner.buildPlan();
    expect(plan.candidates.find((x) => x.videoId === 'real')?.plannedDestination).toContain(
      path.join('Takeout imports', '2020'),
    );
    for (const id of ['mtime', 'none'])
      expect(plan.candidates.find((x) => x.videoId === id)?.plannedDestination).toContain(
        path.join('Takeout imports', 'Unknown date'),
      );
  });

  it('skips offline and unreadable sources without counting their bytes', async () => {
    const { root, db, io, planner } = setup();
    const source = addVideo(db, root, { id: 'offline', content: 'bytes' });
    db.prepare(`UPDATE libraries SET availability = 'offline' WHERE id = ?`).run(source.libraryId);
    const plan = await planner.buildPlan();
    expect(plan.candidates).toHaveLength(0);
    expect(plan.skips[0]?.reason).toBe('source-unavailable');
    expect(plan.totalBytes).toBe(0);

    db.prepare(`UPDATE libraries SET availability = 'online' WHERE id = ?`).run(source.libraryId);
    const unreadable = createCopyPlanner(db, root, {
      ...io,
      stat: () => {
        throw new Error('EACCES');
      },
    });
    expect((await unreadable.buildPlan()).skips[0]?.reason).toBe('source-unavailable');
  });

  it('does not fully hash a stored-hash source and skips a source changed since scanning', async () => {
    const { root, db, io } = setup();
    const source = addVideo(db, root, { id: 'stored', content: 'stored bytes' });
    let fullHashCalls = 0;
    const planner = createCopyPlanner(db, root, {
      ...io,
      hashFile: async () => {
        fullHashCalls += 1;
        throw new Error('stored source must not be fully hashed');
      },
    });
    expect((await planner.buildPlan()).candidates).toHaveLength(1);
    expect(fullHashCalls).toBe(0);

    fs.writeFileSync(source.file, 'changed contents with a different size');
    const changedPlan = await planner.buildPlan();
    expect(changedPlan.skips[0]).toMatchObject({
      reason: 'verification-unknown',
      sizeBytes: fs.statSync(source.file).size,
    });
    expect(fullHashCalls).toBe(0);
  });

  it('plans an unchanged stored-hash source with the scanner mtime format', async () => {
    const { root, db, planner } = setup();
    const source = addVideo(db, root, { id: 'mtime-unchanged', content: 'same bytes' });
    const scanned = fs.statSync(source.file, { bigint: true });
    db.prepare(`UPDATE video_locations SET mtime_ns = ? WHERE video_id = ?`).run(
      scanned.mtimeNs.toString(),
      'mtime-unchanged',
    );

    const plan = await planner.buildPlan();
    expect(plan.candidates[0]?.videoId).toBe('mtime-unchanged');
    expect(plan.skips).toEqual([]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'uses the default read probe to skip a chmod-unreadable source',
    async () => {
      const { root, db, planner } = setup();
      const source = addVideo(db, root, { id: 'chmod-denied', content: 'locked' });
      fs.chmodSync(source.file, 0o000);
      try {
        await expect(planner.buildPlan()).resolves.toMatchObject({
          candidates: [],
          skips: [{ videoId: 'chmod-denied', reason: 'source-unavailable' }],
          totalBytes: 0,
        });
      } finally {
        fs.chmodSync(source.file, 0o600);
      }
    },
  );

  it('skips a source that can be statted but cannot be read', async () => {
    const { root, db, io } = setup();
    const source = addVideo(db, root, { id: 'read-denied', content: 'locked' });
    const planner = createCopyPlanner(db, root, {
      ...io,
      isReadable: (file) => file !== source.file,
    });

    await expect(planner.buildPlan()).resolves.toMatchObject({
      candidates: [],
      skips: [{ videoId: 'read-denied', reason: 'source-unavailable' }],
      totalBytes: 0,
    });
  });

  it('skips a stored-hash source when its stored mtime no longer matches', async () => {
    const { root, db, planner } = setup();
    const source = addVideo(db, root, { id: 'mtime-changed', content: 'same-size' });
    const scanned = fs.statSync(source.file, { bigint: true });
    db.prepare(`UPDATE video_locations SET mtime_ns = ? WHERE video_id = ?`).run(
      scanned.mtimeNs.toString(),
      'mtime-changed',
    );
    fs.utimesSync(source.file, new Date(), new Date(Date.now() + 10_000));

    expect((await planner.buildPlan()).skips[0]?.reason).toBe('verification-unknown');
  });

  it('returns an unavailable-space plan when a saved managed folder is missing', async () => {
    const { root, db, io } = setup();
    addVideo(db, root, { id: 'candidate' });
    db.prepare(
      `INSERT INTO app_settings(key,value,updated_at) VALUES('managed_library_path', ?, 'now')`,
    ).run(path.join(root, 'missing-volume'));
    const planner = createCopyPlanner(db, root, {
      ...io,
      freeBytes: async () => Promise.reject(new Error('ENOENT')),
    });
    await expect(planner.buildPlan()).resolves.toMatchObject({
      freeBytes: null,
      hasEnoughSpace: false,
    });
    expect(fs.existsSync(path.join(root, 'missing-volume'))).toBe(false);
  });

  it('treats an unreadable occupied destination as a collision and uses a suffix', async () => {
    const { root, db, io } = setup();
    const source = addVideo(db, root, { id: 'locked', name: 'locked.mp4' });
    const library = path.join(root, 'managed');
    fs.mkdirSync(path.join(library, 'Takeout imports', '2024'), { recursive: true });
    const occupied = path.join(library, 'Takeout imports', '2024', 'locked.mp4');
    fs.writeFileSync(occupied, 'occupied');
    db.prepare(
      `INSERT INTO app_settings(key,value,updated_at) VALUES('managed_library_path', ?, 'now')`,
    ).run(library);
    const planner = createCopyPlanner(db, root, {
      ...io,
      hashFile: async (file) => {
        if (file === occupied) throw new Error('EACCES');
        return io.hashFile(file);
      },
    });
    expect((await planner.buildPlan()).candidates[0]?.plannedDestination).toBe(
      path.join(path.dirname(occupied), 'locked (1).mp4'),
    );
    expect(fs.readFileSync(source.file, 'utf8')).toBe('locked');
  });

  it('persists the default path and rejects a temp-like chosen folder', () => {
    const { db, planner } = setup();
    expect(planner.getLibraryPath()).toBe(planner.getLibraryPath());
    expect(db.prepare(`SELECT COUNT(*) AS count FROM app_settings`).get()).toEqual({ count: 1 });
    expect(() => planner.setLibraryPath(path.join(os.tmpdir(), 'not-durable'))).toThrow(
      /temporary folder/,
    );
  });

  it('accepts a bounded local folder and rejects roots and Takeout overlap before mkdir', () => {
    const { root, db, io } = setup();
    const mkdirCalls: string[] = [];
    const planner = createCopyPlanner(db, root, {
      ...io,
      mkdir: (folder) => mkdirCalls.push(folder),
    });
    const local = fs.mkdtempSync(path.join(process.cwd(), '.managed-library-test-'));
    roots.push(local);
    expect(planner.setLibraryPath(local)).toBe(local);
    expect(() => planner.setLibraryPath(path.parse(process.cwd()).root)).toThrow(/dedicated/);
    expect(() => planner.setLibraryPath('relative/library')).toThrow(/absolute local/);
    expect(() => planner.setLibraryPath('~/library')).toThrow(/absolute local/);
    expect(() => planner.setLibraryPath('\\\\server\\share')).toThrow(/absolute local/);
    expect(() => planner.setLibraryPath('//server/share/library')).toThrow(/absolute local/);
    db.prepare(
      `INSERT INTO libraries (id,path,label,source_kind,created_at,updated_at) VALUES ('take','/Volumes/Takeout','t','takeout','now','now')`,
    ).run();
    expect(() => planner.setLibraryPath('/Volumes/Takeout/Managed')).toThrow(/overlap/);
    expect(() => planner.setLibraryPath('/Volumes')).toThrow(/overlap/);
    if (process.platform === 'darwin' || process.platform === 'win32')
      expect(() => planner.setLibraryPath('/volumes/takeout/managed')).toThrow(/overlap/);
    else
      expect(planner.setLibraryPath('/volumes/takeout/managed')).toBe('/volumes/takeout/managed');
    expect(mkdirCalls).not.toContain('/Volumes/Takeout/Managed');
    expect(mkdirCalls).not.toContain('/Volumes');
    if (process.platform !== 'linux') expect(mkdirCalls).not.toContain('/volumes/takeout/managed');
  });

  it('needs no free space when there are no copy candidates', async () => {
    const { planner } = setup(0);
    await expect(planner.buildPlan()).resolves.toMatchObject({
      totalBytes: 0,
      freeBytes: 0,
      hasEnoughSpace: true,
    });
  });

  it('keeps free-space headroom for a non-empty plan', async () => {
    const { root, db, planner } = setup(100 * 1024 * 1024 + 3);
    addVideo(db, root, { id: 'fit', content: '123' });
    await expect(planner.buildPlan()).resolves.toMatchObject({
      totalBytes: 3,
      hasEnoughSpace: true,
    });
  });

  it('rejects a managed path whose symlinked parent resolves into a Takeout', () => {
    const { root, db, planner } = setup();
    const takeout = path.join(root, 'takeout');
    const link = path.join(root, 'library-link');
    fs.mkdirSync(takeout);
    fs.symlinkSync(takeout, link, 'dir');
    db.prepare(
      `INSERT INTO libraries (id,path,label,source_kind,created_at,updated_at) VALUES ('take',?,'t','takeout','now','now')`,
    ).run(takeout);
    expect(() => planner.setLibraryPath(path.join(link, 'Managed'))).toThrow(/overlap|temporary/);
    expect(fs.existsSync(path.join(takeout, 'Managed'))).toBe(false);
  });

  it('reuses snapshots and preserves them after removing the Takeout library', async () => {
    const { root, db, io } = setup();
    const source = addVideo(db, root, { id: 'history' });
    const first = await persistTakeoutSnapshot(
      db,
      source.libraryId,
      path.dirname(source.file),
      io.hashFile,
    );
    const second = await persistTakeoutSnapshot(
      db,
      source.libraryId,
      path.dirname(source.file),
      io.hashFile,
    );
    expect(second).toBe(first);
    expect(db.prepare(`SELECT COUNT(*) count FROM takeout_exports`).get()).toEqual({ count: 1 });
    db.prepare(`DELETE FROM libraries WHERE id = ?`).run(source.libraryId);
    expect(db.prepare(`SELECT library_id libraryId FROM takeout_exports`).get()).toEqual({
      libraryId: null,
    });
  });
});
