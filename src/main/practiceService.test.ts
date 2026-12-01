import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { migrate } from './db/migrate';
import { createPracticeService } from './practiceService';
import { createRepository } from './indexer/repository';
import type { PlaylistEntry } from '../shared/api';
const dirs: string[] = [],
  dbs: Database.Database[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  dbs.splice(0).forEach((x) => x.close());
  dirs.splice(0).forEach((x) => fs.rmSync(x, { recursive: true, force: true }));
});
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-practice-'));
  dirs.push(dir);
  const file = path.join(dir, 'x.mp4');
  fs.writeFileSync(file, 'x');
  const db = new Database(':memory:');
  dbs.push(db);
  db.pragma('foreign_keys=ON');
  migrate(db);
  db.prepare(
    `INSERT INTO libraries(id,path,label,created_at,updated_at) VALUES('lib',?,'USB','t','t')`,
  ).run(dir);
  for (const id of ['keep', 'drop'])
    db.prepare(`INSERT INTO videos(id,created_at,updated_at) VALUES(?,'t','t')`).run(id);
  db.prepare(
    `INSERT INTO video_locations(id,video_id,library_id,path,path_key,filename,created_at,updated_at) VALUES('loc','keep','lib',?,?,'x.mp4','t','t')`,
  ).run(file, file);
  return { db, dir, file, s: createPracticeService(db) };
}
describe('practice service', () => {
  it('CRUDs ordered bookmarks and updates FTS', () => {
    const { db, s } = setup();
    const late = s.addBookmark('keep', 20, 'Crescent turn'),
      early = s.addBookmark('keep', 2, 'Start');
    expect(s.listBookmarks('keep').map((x) => x.id)).toEqual([early.id, late.id]);
    expect(createRepository(db).listVideoSummaries({ text: 'crescent' })).toHaveLength(1);
    s.updateBookmark(late.id, 20, 'Wave');
    expect(createRepository(db).listVideoSummaries({ text: 'crescent' })).toHaveLength(0);
    s.deleteBookmark(late.id);
    expect(s.listBookmarks('keep')).toHaveLength(1);
  });
  it('falls back to offline and manages playlist order', async () => {
    const { db, dir, file, s } = setup();
    expect(await s.getPlaybackSource('keep')).toMatchObject({ status: 'ready' });
    fs.unlinkSync(file);
    fs.writeFileSync(path.join(dir, 'other.txt'), 'still mounted');
    db.prepare("UPDATE video_locations SET volume_id='uuid:9F3C-DEAD-BEEF'").run();
    expect(await s.getPlaybackSource('keep')).toEqual({
      status: 'offline',
      label: 'USB',
      labelKind: 'library',
    });
    fs.rmSync(dir, { recursive: true, force: true });
    db.prepare("UPDATE libraries SET availability='online'").run();
    expect(await s.getPlaybackSource('keep')).toEqual({
      status: 'offline',
      label: 'USB',
      labelKind: 'drive',
    });
    db.prepare("UPDATE libraries SET availability='offline'").run();
    expect(await s.getPlaybackSource('keep')).toEqual({
      status: 'offline',
      label: 'USB',
      labelKind: 'drive',
    });
    const p = s.createPlaylist('Practice');
    s.addPlaylistEntries(p.id, ['keep', 'drop']);
    let rows = s.listPlaylistEntries(p.id) as { videoId: string }[];
    expect(rows.map((x) => x.videoId)).toEqual(['keep', 'drop']);
    s.movePlaylistEntry((rows[1] as { id?: string }).id!, -1);
    rows = s.listPlaylistEntries(p.id) as { videoId: string }[];
    expect(rows.map((x) => x.videoId)).toEqual(['drop', 'keep']);
  });
  it('treats an empty library root as a disconnected drive', async () => {
    const { db, dir, file, s } = setup();
    const openDirectory = vi.spyOn(fs.promises, 'opendir');
    fs.unlinkSync(file);
    db.prepare("UPDATE libraries SET availability='online'").run();
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(await s.getPlaybackSource('keep')).toEqual({
      status: 'offline',
      label: 'USB',
      labelKind: 'drive',
    });
    expect(openDirectory).toHaveBeenCalledWith(dir);
  });
  it('treats a library root read error as a disconnected drive and closes it', async () => {
    const { db, dir, file, s } = setup();
    const close = vi.fn(async () => undefined);
    fs.unlinkSync(file);
    db.prepare("UPDATE libraries SET availability='online'").run();
    vi.spyOn(fs.promises, 'opendir').mockResolvedValue({
      read: vi.fn(async () => {
        throw Object.assign(new Error('I/O error'), { code: 'EIO' });
      }),
      close,
    } as unknown as Awaited<ReturnType<typeof fs.promises.opendir>>);
    expect(await s.getPlaybackSource('keep')).toEqual({
      status: 'offline',
      label: 'USB',
      labelKind: 'drive',
    });
    expect(fs.promises.opendir).toHaveBeenCalledWith(dir);
    expect(close).toHaveBeenCalledOnce();
  });
  it('retargets practice data through a merge', () => {
    const { db, s } = setup();
    const mark = s.addBookmark('drop', 1, 'Merged');
    const p = s.createPlaylist('Merge');
    s.addPlaylistEntries(p.id, ['drop']);
    createRepository(db).mergeVideos('keep', ['drop'], 'now');
    expect(s.listBookmarks('drop')[0]?.id).toBe(mark.id);
    expect((s.listPlaylistEntries(p.id)[0] as { videoId: string }).videoId).toBe('keep');
  });
  it('keeps one deterministic copy of identical bookmarks when videos merge', () => {
    const { db, s } = setup();
    s.addBookmark('keep', 1, 'Twin');
    s.addBookmark('drop', 1, 'Twin');
    s.addBookmark('keep', 2, null);
    s.addBookmark('drop', 2, null);
    s.addBookmark('keep', 3, 'Distinct A');
    s.addBookmark('drop', 3, 'Distinct B');
    createRepository(db).mergeVideos('keep', ['drop'], 'now');
    expect(s.listBookmarks('keep').map(({ timeSeconds, label }) => [timeSeconds, label])).toEqual([
      [1, 'Twin'],
      [2, null],
      [3, 'Distinct A'],
      [3, 'Distinct B'],
    ]);
  });
  it('keeps full metadata searchable through bookmark changes and merges', () => {
    const { db, s } = setup();
    db.prepare("INSERT INTO styles(id,name,created_at) VALUES('style','Review Zouk','t')").run();
    db.prepare("INSERT INTO instructors(id,name,created_at) VALUES('teacher','Maria','t')").run();
    db.prepare("UPDATE videos SET style_id='style',event_name='Berlin 2024' WHERE id='keep'").run();
    db.prepare(
      "INSERT INTO video_instructors(video_id,instructor_id) VALUES('keep','teacher')",
    ).run();
    const assertTerms = () =>
      ['zouk', 'maria', 'berlin'].forEach((text) =>
        expect(createRepository(db).listVideoSummaries({ text })).toHaveLength(1),
      );
    const mark = s.addBookmark('keep', 2, 'Start');
    assertTerms();
    s.updateBookmark(mark.id, 3, 'Turn');
    assertTerms();
    s.deleteBookmark(mark.id);
    assertTerms();
    const merged = s.addBookmark('drop', 4, 'Merge');
    createRepository(db).mergeVideos('keep', ['drop'], 'now');
    expect(s.listBookmarks('keep').some((x) => x.id === merged.id)).toBe(true);
    assertTerms();
  });
  it('does not move beyond playlist ends and compacts after middle removal', () => {
    const { s } = setup();
    const p = s.createPlaylist('Order');
    s.addPlaylistEntries(p.id, ['keep', 'drop', 'keep']);
    let rows = s.listPlaylistEntries(p.id) as PlaylistEntry[];
    s.movePlaylistEntry(rows[2]!.id, 1);
    expect((s.listPlaylistEntries(p.id) as PlaylistEntry[]).map((x) => x.position)).toEqual([
      0, 1, 2,
    ]);
    s.removePlaylistEntry(rows[1]!.id);
    rows = s.listPlaylistEntries(p.id) as PlaylistEntry[];
    expect(rows.map((x) => x.position)).toEqual([0, 1]);
  });
  it('marks excluded and offline playlist entries unavailable', () => {
    const { db, s } = setup();
    const p = s.createPlaylist('Availability');
    s.addPlaylistEntries(p.id, ['keep', 'drop']);
    db.prepare(`UPDATE videos SET excluded=1 WHERE id='keep'`).run();
    db.prepare(`UPDATE video_locations SET presence='missing' WHERE video_id='drop'`).run();
    expect(
      (s.listPlaylistEntries(p.id) as PlaylistEntry[]).map((entry) => entry.available),
    ).toEqual([0, 0]);
  });
  it('retains bookmarked and playlist videos while folders are removed and re-added', () => {
    const { db, s } = setup();
    s.addBookmark('keep', 1, 'Keep me');
    const p = s.createPlaylist('Keep');
    s.addPlaylistEntries(p.id, ['drop']);
    db.prepare('DELETE FROM video_locations').run();
    createRepository(db).deleteEmptyOrphans();
    expect(db.prepare('SELECT id FROM videos ORDER BY id').pluck().all()).toEqual(['drop', 'keep']);
    expect(s.listBookmarks('keep')).toHaveLength(1);
    expect(s.listPlaylistEntries(p.id)).toHaveLength(1);
  });
});
