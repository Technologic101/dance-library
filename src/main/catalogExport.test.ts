import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openCatalog } from './db/catalog';
import {
  assertSafeExportPath,
  buildCatalogExport,
  catalogCsv,
  chooseAndExportCatalog,
  exportCatalog,
} from './catalogExport';

const directories: string[] = [];
let renameSpy: ReturnType<typeof vi.spyOn> | undefined;

afterEach(() => {
  renameSpy?.mockRestore();
  renameSpy = undefined;
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dance-library-export-'));
  directories.push(root);
  const db = openCatalog(path.join(root, 'catalog.sqlite'));
  const now = '2026-01-02T03:04:05.000Z';
  db.prepare(
    `INSERT INTO libraries(id,path,label,availability,created_at,updated_at) VALUES(?,?,?,?,?,?)`,
  ).run('lib', path.join(root, 'videos'), 'Archive', 'online', now, now);
  db.prepare(
    `INSERT INTO styles(id,name,builtin,created_at) VALUES('style','Fusion Test',0,?)`,
  ).run(now);
  db.prepare(`INSERT INTO instructors(id,name,created_at) VALUES('teacher','Alice',?)`).run(now);
  db.prepare(`INSERT INTO tags(id,name,created_at) VALUES('tag','Workshop',?)`).run(now);
  const insertVideo = db.prepare(
    `INSERT INTO videos(id,size_bytes,duration_ms,width,height,video_codec,captured_at,captured_at_source,
      title,video_type,style_id,level,event_name,event_date,rating,favorite,notes,excluded,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  insertVideo.run(
    'lesson',
    1234,
    65000,
    1920,
    1080,
    'h264',
    '2025-05-06',
    'metadata',
    'My lesson',
    'lesson',
    'style',
    'Intermediate',
    'Spring Fest',
    '2025-05-06',
    5,
    1,
    'a, "b"\nc',
    0,
    now,
    now,
  );
  insertVideo.run(
    'demo',
    4321,
    12000,
    1280,
    720,
    'hevc',
    null,
    null,
    null,
    'demo',
    null,
    null,
    null,
    null,
    null,
    0,
    null,
    1,
    now,
    now,
  );
  const lessonPath = path.join(root, 'videos', 'lesson.mp4');
  const demoPath = path.join(root, 'videos', 'demo.mov');
  const recordedNonVideoPath = path.join(root, 'videos', 'takeout-source.csv');
  fs.mkdirSync(path.dirname(lessonPath));
  fs.writeFileSync(lessonPath, 'fixture video');
  const insertLocation = db.prepare(
    `INSERT INTO video_locations(id,video_id,library_id,path,path_key,filename,size_bytes,presence,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)`,
  );
  insertLocation.run(
    'loc1',
    'lesson',
    'lib',
    lessonPath,
    lessonPath,
    'lesson.mp4',
    1234,
    'present',
    now,
    now,
  );
  insertLocation.run(
    'loc3',
    'demo',
    'lib',
    recordedNonVideoPath,
    recordedNonVideoPath,
    'takeout-source.csv',
    4321,
    'missing',
    now,
    now,
  );
  insertLocation.run(
    'loc2',
    'demo',
    'lib',
    demoPath,
    demoPath,
    'demo.mov',
    4321,
    'missing',
    now,
    now,
  );
  db.prepare(
    `INSERT INTO video_instructors(video_id,instructor_id) VALUES('lesson','teacher')`,
  ).run();
  db.prepare(`INSERT INTO video_tags(video_id,tag_id) VALUES('lesson','tag')`).run();
  db.prepare(
    `INSERT INTO video_links(id,video_id,other_video_id,kind,created_at) VALUES('link','lesson','demo','lesson_demo',?)`,
  ).run(now);
  db.prepare(
    `INSERT INTO bookmarks(id,video_id,time_seconds,label,created_at) VALUES('mark','lesson',12.5,'Turn',?)`,
  ).run(now);
  db.prepare(
    `INSERT INTO playlists(id,name,created_at,updated_at) VALUES('playlist','Favorites',?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO playlist_entries(id,playlist_id,position,video_id,loop_a,loop_b,speed) VALUES('entry','playlist',0,'lesson',4,9,0.75)`,
  ).run();
  return { db, root, lessonPath, demoPath, recordedNonVideoPath };
}

function parseCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index];
    if (quoted) {
      if (character === '"' && csv[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"') quoted = true;
    else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\r' && csv[index + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      index += 1;
    } else cell += character;
  }
  return rows;
}

afterEach(() => {
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});

describe('catalog export', () => {
  it('builds complete JSON including excluded videos, editable metadata, locations, and related records', () => {
    const { db, root } = fixture();
    db.prepare(`UPDATE videos SET excluded_at=? WHERE id='demo'`).run('2026-01-03T00:00:00.000Z');
    db.prepare(
      `INSERT INTO takeout_location_albums(location_id,name) VALUES('loc1','Workshop album')`,
    ).run();
    const document = buildCatalogExport(db, new Date('2026-12-02T12:00:00.000Z'));
    expect(document).toMatchObject({ formatVersion: 1, exportedAt: '2026-12-02T12:00:00.000Z' });
    expect(document.videos).toHaveLength(2);
    expect(document.videos.find((video) => video.id === 'demo')).toMatchObject({
      excluded: true,
      excludedAt: '2026-01-03T00:00:00.000Z',
      displayTitle: 'demo.mov',
    });
    expect(document.videos.find((video) => video.id === 'lesson')).toMatchObject({
      customTitle: 'My lesson',
      videoType: 'lesson',
      style: 'Fusion Test',
      instructors: ['Alice'],
      level: 'Intermediate',
      eventName: 'Spring Fest',
      eventDate: '2025-05-06',
      capturedAt: '2025-05-06',
      capturedAtSource: 'metadata',
      durationMs: 65000,
      width: 1920,
      height: 1080,
      sizeBytes: 1234,
      videoCodec: 'h264',
      tags: ['Workshop'],
      rating: 5,
      favorite: true,
      notes: 'a, "b"\nc',
    });
    expect(document.locations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          videoId: 'lesson',
          libraryLabel: 'Archive',
          filename: 'lesson.mp4',
          presence: 'present',
          sourceKind: 'folder',
          identityVerified: true,
          albums: ['Workshop album'],
        }),
      ]),
    );
    expect(document.locations.find((location) => location.videoId === 'demo')).toMatchObject({
      path: path.join(root, 'videos', 'demo.mov'),
      filename: 'demo.mov',
      presence: 'missing',
    });
    expect(document.libraryFolders).toEqual([
      {
        id: 'lib',
        label: 'Archive',
        path: path.join(root, 'videos'),
        availability: 'online',
        sourceKind: 'folder',
      },
    ]);
    expect(document.lessonDemoLinks).toEqual([{ lessonVideoId: 'lesson', demoVideoId: 'demo' }]);
    expect(document.bookmarks).toEqual([
      expect.objectContaining({ videoId: 'lesson', timeSeconds: 12.5, label: 'Turn' }),
    ]);
    expect(document.playlists).toEqual([{ id: 'playlist', name: 'Favorites' }]);
    expect(document.playlistEntries).toEqual([
      expect.objectContaining({
        videoId: 'lesson',
        position: 0,
        loopStartSeconds: 4,
        loopEndSeconds: 9,
        speed: 0.75,
      }),
    ]);
    db.close();
  });

  it('writes one practical CSV row per video with stable metadata and locations', () => {
    const { db } = fixture();
    const csv = catalogCsv(buildCatalogExport(db));
    expect(csv.split('\r\n')).toHaveLength(4);
    expect(csv).toContain('custom_title,display_title,video_type,style,instructors');
    expect(csv).toContain('My lesson');
    expect(csv).toContain('"a, ""b""\nc"');
    expect(csv).toContain('Archive | ');
    expect(csv).toContain('demo.mov');
    const rows = parseCsv(csv);
    const header = rows[0];
    expect(header).toEqual([
      'id',
      'custom_title',
      'display_title',
      'video_type',
      'style',
      'instructors',
      'level',
      'event_name',
      'event_date',
      'tags',
      'rating',
      'favorite',
      'notes',
      'excluded',
      'duration_ms',
      'resolution',
      'size_bytes',
      'video_codec',
      'captured_at',
      'captured_at_source',
      'presence',
      'locations',
      'albums',
      'linked_videos',
    ]);
    expect(rows).toHaveLength(3);
    const lessonRow = rows.find((row) => row[header.indexOf('id')] === 'lesson');
    expect(lessonRow).toHaveLength(header.length);
    expect(lessonRow?.[header.indexOf('notes')]).toBe('a, "b"\nc');
    expect(lessonRow?.[header.indexOf('favorite')]).toBe('true');
    expect(lessonRow?.[header.indexOf('excluded')]).toBe('false');
    expect(lessonRow?.[header.indexOf('locations')]).toContain('Archive | ');
    expect(csv).toContain('demo.mov');
    db.close();
  });

  it('neutralizes spreadsheet formula prefixes in CSV cells', () => {
    const { db } = fixture();
    const document = buildCatalogExport(db);
    document.videos[0].eventName = '=SUM(A1)';
    document.videos[0].customTitle = '+unsafe';
    const csv = catalogCsv(document);
    expect(csv).toContain("'=SUM(A1)");
    expect(csv).toContain("'+unsafe");
    db.close();
  });

  it('does not write when the save dialog is cancelled', async () => {
    const { db } = fixture();
    const writer = vi.fn(async () => {});
    await expect(
      chooseAndExportCatalog(db, 'json', async () => ({ canceled: true }), writer),
    ).resolves.toEqual({ status: 'cancelled' });
    expect(writer).not.toHaveBeenCalled();
    db.close();
  });

  it('refuses common video extensions and paths already recorded as video locations', async () => {
    const { db, root, lessonPath, recordedNonVideoPath } = fixture();
    expect(() => assertSafeExportPath(db, path.join(root, 'catalog.MKV'))).toThrow(
      /not a video file/,
    );
    expect(() => assertSafeExportPath(db, recordedNonVideoPath)).toThrow(
      /cataloged video or Takeout source/,
    );
    const writer = vi.fn(async () => {});
    await expect(exportCatalog(db, lessonPath, 'json', writer)).rejects.toThrow(/video file/);
    expect(writer).not.toHaveBeenCalled();
    db.close();
  });

  it('refuses unscanned videos, catalog files, mismatched formats, Takeout roots, and symlinks', async () => {
    const { db, root } = fixture();
    const writer = vi.fn(async () => {});
    for (const destination of [
      path.join(root, 'new-camera.MTS'),
      path.join(root, 'catalog.sqlite'),
    ]) {
      await expect(exportCatalog(db, destination, 'json', writer)).rejects.toThrow();
    }
    await expect(exportCatalog(db, path.join(root, 'catalog.csv'), 'json', writer)).rejects.toThrow(
      /\.json/,
    );
    const takeout = path.join(root, 'videos', 'IMG_0412.MP4.json');
    fs.writeFileSync(takeout, '{"title":"sidecar"}');
    db.prepare(`UPDATE libraries SET source_kind='takeout' WHERE id='lib'`).run();
    await expect(exportCatalog(db, takeout, 'json', writer)).rejects.toThrow();
    expect(writer).not.toHaveBeenCalled();
    const dangling = path.join(root, 'dangling.json');
    fs.symlinkSync(path.join(root, 'not-created.json'), dangling);
    await expect(exportCatalog(db, dangling, 'json', writer)).rejects.toThrow(/symbolic link/);
    db.close();
  });

  it('refuses a path below a Takeout export root even when the root is not a library', () => {
    const { db, root } = fixture();
    const takeoutRoot = path.join(root, 'takeout-export');
    fs.mkdirSync(takeoutRoot);
    db.prepare(`INSERT INTO takeout_exports(id,source_path,imported_at) VALUES('export',?,?)`).run(
      takeoutRoot,
      '2026-01-01',
    );
    expect(() => assertSafeExportPath(db, path.join(takeoutRoot, 'catalog.json'))).toThrow(
      /Takeout/,
    );
    db.close();
  });

  it('writes a same-directory temporary file and renames it over the destination', async () => {
    const { db, root } = fixture();
    const destination = path.join(root, 'catalog.json');
    fs.writeFileSync(destination, 'old contents');
    renameSpy = vi.spyOn(fs.promises, 'rename');
    await exportCatalog(db, destination, 'json');
    expect(renameSpy).toHaveBeenCalledTimes(1);
    const [temporary, finalPath] = renameSpy.mock.calls[0]!;
    expect(finalPath).toBe(destination);
    expect(path.dirname(String(temporary))).toBe(path.dirname(destination));
    expect(temporary).not.toBe(destination);
    expect(fs.readFileSync(destination, 'utf8')).not.toBe('old contents');
    expect(fs.existsSync(temporary)).toBe(false);
    db.close();
  });
});
