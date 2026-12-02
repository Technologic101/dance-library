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
    'Practice this',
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
  return { db, root, lessonPath, recordedNonVideoPath };
}

afterEach(() => {
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});

describe('catalog export', () => {
  it('builds complete JSON including excluded videos, editable metadata, locations, and related records', () => {
    const { db } = fixture();
    const document = buildCatalogExport(db, new Date('2026-12-02T12:00:00.000Z'));
    expect(document).toMatchObject({ formatVersion: 1, exportedAt: '2026-12-02T12:00:00.000Z' });
    expect(document.videos).toHaveLength(2);
    expect(document.videos.find((video) => video.id === 'demo')).toMatchObject({
      excluded: true,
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
      tags: ['Workshop'],
      rating: 5,
      favorite: true,
      notes: 'Practice this',
    });
    expect(document.locations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          videoId: 'lesson',
          libraryLabel: 'Archive',
          filename: 'lesson.mp4',
          presence: 'present',
        }),
      ]),
    );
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
    expect(csv).toContain('Practice this');
    expect(csv).toContain('Archive | ');
    expect(csv).toContain('demo.mov');
    expect(csv).toContain(',true,');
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
});
