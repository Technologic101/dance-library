import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openCatalog } from './db/catalog';
import { createCopyPlanner, persistTakeoutSnapshot, type PlannerFs } from './copyPlanner';
import { IpcChannels } from '../shared/api';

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
    `INSERT INTO videos (id, content_hash, full_hash, size_bytes, captured_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'now', 'now')`,
  ).run(options.id, hash, hash, content.length, options.capturedAt ?? '2024-04-05T00:00:00.000Z');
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
    addVideo(db, root, { id: 'google', content: '12345' });
    addVideo(db, root, { id: 'temp', content: '1234', kind: 'folder' });
    const plan = await planner.buildPlan();
    expect(plan.candidates.map((entry) => entry.reason)).toEqual(['google-only', 'temp-only']);
    expect(plan.candidates[0]?.plannedDestination).toContain(path.join('Takeout imports', '2024'));
    expect(plan.totalBytes).toBe(9);
    expect(plan.freeBytes).toBe(8);
    expect(plan.hasEnoughSpace).toBe(false);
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

  it('skips snapshot hits and identical destinations, and suffixes different content', async () => {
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
    expect(plan.skips.map((entry) => entry.reason).sort()).toEqual([
      'identical-destination',
      'snapshot-hit',
    ]);
    expect(plan.candidates).toHaveLength(1);
    expect(plan.candidates[0]?.plannedDestination).toBe(path.join(year, 'taken (1).mp4'));
  });

  it('persists the default path and rejects a temp-like chosen folder', () => {
    const { db, planner } = setup();
    expect(planner.getLibraryPath()).toBe(planner.getLibraryPath());
    expect(db.prepare(`SELECT COUNT(*) AS count FROM app_settings`).get()).toEqual({ count: 1 });
    expect(() => planner.setLibraryPath(path.join(os.tmpdir(), 'not-durable'))).toThrow(
      /temporary folder/,
    );
  });
});
