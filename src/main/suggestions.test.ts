import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate } from './db/migrate';
import { createCatalogEditor } from './catalogEditing';
import { dismissSuggestion, listSuggestions } from './suggestions';

let db: Database.Database;
const now = '2026-01-01T00:00:00.000Z';

function setup() {
  db = new Database(':memory:');
  db.pragma('foreign_keys=ON');
  migrate(db);
  db.prepare(
    `INSERT INTO libraries(id,path,label,created_at,updated_at) VALUES('lib','/fixture','fixture',?,?)`,
  ).run(now, now);
  db.prepare(`INSERT INTO videos(id,created_at,updated_at) VALUES('v',?,?)`).run(now, now);
  db.prepare(
    `INSERT INTO video_locations(id,video_id,library_id,path,path_key,filename,source_kind,created_at,updated_at) VALUES('loc','v','lib','/fixture/2026 Dance Workshop/Brazilian Zouk Beginner - Alice.mp4','/fixture/2026 Dance Workshop/Brazilian Zouk Beginner - Alice.mp4','Brazilian Zouk Beginner - Alice.mp4','folder',?,?)`,
  ).run(now, now);
  db.prepare(`INSERT INTO instructors(id,name,created_at) VALUES('alice','Alice',?)`).run(now);
  db.prepare(`INSERT INTO tags(id,name,created_at) VALUES('workshop','Workshop',?)`).run(now);
}

afterEach(() => db?.close());

describe('catalog suggestions', () => {
  it('uses filename and folders conservatively, preferring the longer style and never writes', () => {
    setup();
    const before = db.prepare(`SELECT style_id,level,event_name FROM videos WHERE id='v'`).get();
    const suggestions = listSuggestions(db, 'v');
    expect(suggestions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: 'style',
          value: 'Brazilian Zouk',
          sources: expect.arrayContaining(['filename']),
        }),
        expect.objectContaining({
          field: 'instructors',
          value: 'Alice',
          sources: expect.arrayContaining(['filename']),
        }),
        expect.objectContaining({ field: 'level', value: 'Beginner' }),
        expect.objectContaining({
          field: 'eventName',
          value: '2026 Dance Workshop',
          sources: ['folder'],
        }),
      ]),
    );
    expect(suggestions).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'style', value: 'Zouk' })]),
    );
    expect(db.prepare(`SELECT style_id,level,event_name FROM videos WHERE id='v'`).get()).toEqual(
      before,
    );
  });

  it('reads Takeout albums, rejects loose substrings, and persists dismissal', () => {
    setup();
    db.prepare(`UPDATE video_locations SET source_kind='takeout' WHERE id='loc'`).run();
    db.prepare(
      `INSERT INTO takeout_location_albums(location_id,name) VALUES('loc','Salsa Congress 2026')`,
    ).run();
    db.prepare(`INSERT INTO instructors(id,name,created_at) VALUES('ali','Ali',?)`).run(now);
    const first = listSuggestions(db, 'v');
    expect(first).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: 'eventName',
          value: 'Salsa Congress 2026',
          sources: ['album'],
        }),
      ]),
    );
    expect(first).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'instructors', value: 'Ali' })]),
    );
    const alice = first.find((item) => item.field === 'instructors' && item.value === 'Alice')!;
    dismissSuggestion(db, 'v', alice.field, alice.value);
    expect(listSuggestions(db, 'v')).not.toContainEqual(alice);
  });

  it('accepts through the editor path so the change is undoable', () => {
    setup();
    const suggestion = listSuggestions(db, 'v').find((item) => item.field === 'instructors')!;
    const editor = createCatalogEditor(db);
    const updated = editor.updateVideo('v', { instructorIds: [suggestion.valueId!] });
    expect(updated.instructors.map((item) => item.name)).toEqual(['Alice']);
    expect(editor.undoLastEdit()).toMatchObject({ status: 'undone', restored: 1 });
    expect(editor.getVideoDetails('v').instructors).toEqual([]);
  });
});
