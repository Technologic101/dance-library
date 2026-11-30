import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate } from './db/migrate';
import { createPracticeService } from './practiceService';
import { createRepository } from './indexer/repository';
const dirs: string[] = [],
  dbs: Database.Database[] = [];
afterEach(() => {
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
  return { db, file, s: createPracticeService(db) };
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
  it('falls back to offline and manages playlist order', () => {
    const { file, s } = setup();
    expect(s.getPlaybackSource('keep')).toMatchObject({ status: 'ready' });
    fs.unlinkSync(file);
    expect(s.getPlaybackSource('keep')).toEqual({ status: 'offline', volumeLabel: 'USB' });
    const p = s.createPlaylist('Practice');
    s.addPlaylistEntries(p.id, ['keep', 'drop']);
    let rows = s.listPlaylistEntries(p.id) as { videoId: string }[];
    expect(rows.map((x) => x.videoId)).toEqual(['keep', 'drop']);
    s.movePlaylistEntry((rows[1] as { id?: string }).id!, -1);
    rows = s.listPlaylistEntries(p.id) as { videoId: string }[];
    expect(rows.map((x) => x.videoId)).toEqual(['drop', 'keep']);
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
});
