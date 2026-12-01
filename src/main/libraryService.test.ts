import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openCatalog } from './db/catalog';
import { createLibraryService } from './libraryService';
import type { ScanDeps } from './indexer/scan';
import { createRepository } from './indexer/repository';

const directories: string[] = [];
const databases: Database.Database[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dance-library-lib-'));
  directories.push(dir);
  return dir;
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function idleDeps(): ScanDeps {
  return {
    listMounts: async () => [],
    describePath: () => null,
    isDirectory: (filePath) => {
      try {
        return fs.statSync(filePath).isDirectory();
      } catch {
        return false;
      }
    },
    exists: (filePath) => fs.existsSync(filePath),
    readDirectory: async () => true,
    directoryHasEntries: async (dir) => {
      try {
        return fs.readdirSync(dir).some((name) => !name.startsWith('.'));
      } catch {
        return null;
      }
    },
    walkVideos: async function* () {},
    stat: async () => {
      throw new Error('no files');
    },
    hash: async () => ({ hash: 'x', kind: 'test' }),
    hashCoversFile: () => true,
    fullHash: async () => 'full',
    probe: async () => ({
      durationMs: null,
      width: null,
      height: null,
      videoCodec: null,
      metadataCreatedAt: null,
      error: null,
    }),
    writeThumbnail: async () => false,
    thumbnailExists: () => false,
    now: () => '2024-06-02T00:00:00.000Z',
  };
}

describe('createLibraryService', () => {
  it('applies single and bulk edits through merged video redirects', async () => {
    const db = openCatalog(path.join(tempDir(), 'catalog.sqlite'));
    databases.push(db);
    for (const id of ['keep', 'drop'])
      db.prepare(`INSERT INTO videos(id,created_at,updated_at) VALUES(?, 't','t')`).run(id);
    createRepository(db).mergeVideos('keep', ['drop'], 'now');
    const service = createLibraryService(db, tempDir(), idleDeps());
    await service.updateVideo('drop', { title: 'Redirected' });
    expect(service.getVideoDetails('keep').title).toBe('Redirected');
    const tag = service.createCatalogValue('tag', 'Merged tag');
    expect(await service.bulkUpdateVideos(['drop'], { addTagIds: [tag.id] })).toMatchObject({
      changed: 1,
      requested: 1,
    });
    expect(service.getVideoDetails('keep').tags.map((x) => x.name)).toEqual(['Merged tag']);
  });
  it('undoes onto a redirect target and skips a removed item without losing other restores', async () => {
    const db = openCatalog(path.join(tempDir(), 'catalog.sqlite'));
    databases.push(db);
    for (const id of ['keep', 'drop', 'removed'])
      db.prepare(`INSERT INTO videos(id,title,created_at,updated_at) VALUES(?, ?, 't','t')`).run(
        id,
        `${id} before`,
      );
    const repo = createRepository(db);
    const service = createLibraryService(db, tempDir(), idleDeps());
    await service.bulkUpdateVideos(['drop', 'removed'], { title: 'edited' });
    repo.mergeVideos('keep', ['drop'], 'now');
    db.prepare(`DELETE FROM videos WHERE id='removed'`).run();
    expect(await service.undoLastEdit()).toMatchObject({
      status: 'undone',
      restored: 1,
      skipped: 1,
      conflicts: 1,
    });
    expect(service.getVideoDetails('keep').title).toBe('keep before');
    expect(await service.undoLastEdit()).toBeNull();
  });
  it('undoes safely after a merge adds data to the edited target', async () => {
    const db = openCatalog(path.join(tempDir(), 'catalog.sqlite'));
    databases.push(db);
    for (const [id, title] of [
      ['keep', 'Keep title'],
      ['drop', null],
    ] as const)
      db.prepare(`INSERT INTO videos(id,title,created_at,updated_at) VALUES(?,?,'t','t')`).run(
        id,
        title,
      );
    const service = createLibraryService(db, tempDir(), idleDeps());
    const original = service.createCatalogValue('tag', 'Original');
    const added = service.createCatalogValue('tag', 'Added');
    db.prepare(`INSERT INTO video_tags(video_id,tag_id) VALUES('keep',?),('keep',?)`).run(
      original.id,
      added.id,
    );
    await service.bulkUpdateVideos(['drop'], { title: 'Edited', addTagIds: [added.id] });
    createRepository(db).mergeVideos('keep', ['drop'], 'now');
    expect(await service.undoLastEdit()).toMatchObject({ status: 'undone', conflicts: 2 });
    expect(service.getVideoDetails('keep').title).toBe('Keep title');
    expect(service.getVideoDetails('keep').tags.map((value) => value.name)).toEqual([
      'Added',
      'Original',
    ]);
  });
  it('rejects a missing folder, a duplicate, and a nested folder', async () => {
    const root = tempDir();
    const child = path.join(root, 'lessons');
    fs.mkdirSync(child);
    const db = openCatalog(path.join(tempDir(), 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, tempDir(), idleDeps());

    const missing = await service.addPaths([path.join(root, 'nope')]);
    expect(missing.added).toEqual([]);
    expect(missing.skipped[0]?.message).toMatch(/does not exist/);

    const added = await service.addPaths([root]);
    expect(added.added).toHaveLength(1);
    expect(added.scan?.libraries).toBe(1);

    const duplicate = await service.addPaths([root, child]);
    expect(duplicate.added).toEqual([]);
    expect(duplicate.skipped.map((item) => item.message).join(' ')).toMatch(
      /already in the library/,
    );
    expect(duplicate.skipped.map((item) => item.message).join(' ')).toMatch(/inside a folder/);
  });

  it('does not read Takeout metadata after a single-library scan reports offline', async () => {
    const root = tempDir();
    const video = path.join(root, 'clip.mp4');
    fs.writeFileSync(video, 'clip');
    fs.writeFileSync(
      `${video}.json`,
      JSON.stringify({ photoTakenTime: { timestamp: '1704164645' } }),
    );
    const db = openCatalog(path.join(tempDir(), 'catalog.sqlite'));
    databases.push(db);
    db.prepare(
      `INSERT INTO libraries (
         id, path, label, source_kind, availability, created_at, updated_at
       ) VALUES ('takeout', ?, 'Takeout', 'takeout', 'online', 't', 't')`,
    ).run(root);
    db.prepare(
      `INSERT INTO videos (
         id, captured_at, captured_at_source, created_at, updated_at
       ) VALUES ('video', '2019-01-02T00:00:00.000Z', 'file_time', 't', 't')`,
    ).run();
    db.prepare(
      `INSERT INTO video_locations (
         id, video_id, library_id, path, path_key, filename, presence, created_at, updated_at
       ) VALUES ('location', 'video', 'takeout', ?, ?, 'clip.mp4', 'present', 't', 't')`,
    ).run(video, video.normalize('NFC'));
    const offline = idleDeps();
    offline.isDirectory = () => false;
    const service = createLibraryService(db, tempDir(), offline);
    const result = await service.scanLibrary('takeout');
    expect(result.offline).toBe(1);
    expect(db.prepare(`SELECT captured_at AS date FROM videos`).get()).toEqual({
      date: '2019-01-02T00:00:00.000Z',
    });
  });

  it('removes a folder from the catalog and leaves the video file alone', async () => {
    const root = tempDir();
    const source = path.join(root, 'videos');
    const video = path.join(source, 'clip.mp4');
    fs.mkdirSync(source);
    fs.writeFileSync(video, 'video-bytes');
    const db = openCatalog(path.join(root, 'catalog.sqlite'));
    databases.push(db);
    const thumbs = tempDir();
    const service = createLibraryService(db, thumbs, idleDeps());
    const added = await service.addPaths([source]);
    const libraryId = added.added[0]?.id;
    if (!libraryId) throw new Error('library was not added');
    db.prepare(
      `INSERT INTO videos (id, title, created_at, updated_at) VALUES ('vid', 'Keep me', 't', 't')`,
    ).run();
    db.prepare(
      `INSERT INTO videos (id, thumbnail_file, created_at, updated_at) VALUES ('plain', 'plain.jpg', 't', 't')`,
    ).run();
    db.prepare(
      `INSERT INTO video_locations (
         id, video_id, library_id, path, filename, created_at, updated_at
       ) VALUES ('loc', 'vid', ?, ?, 'clip.mp4', 't', 't'),
              ('plain-loc', 'plain', ?, ?, 'other.mp4', 't', 't')`,
    ).run(libraryId, video, libraryId, path.join(source, 'other.mp4'));
    fs.writeFileSync(path.join(thumbs, 'plain.jpg'), 'jpeg');

    expect(await service.removeLibrary(libraryId)).toBe(true);
    expect(service.listLibraries()).toEqual([]);
    expect(service.listVideos().items.map((item) => item.id)).toEqual(['vid']);
    expect(service.listVideos().items[0]).toMatchObject({
      displayTitle: 'Keep me',
      locations: [],
    });
    expect(fs.existsSync(path.join(thumbs, 'plain.jpg'))).toBe(false);
    expect(fs.readFileSync(video, 'utf8')).toBe('video-bytes');
    expect(await service.removeLibrary(libraryId)).toBe(false);
  });

  it('excludes videos without changing the file and restores them later', async () => {
    const root = tempDir();
    const video = path.join(root, 'clip.mp4');
    fs.writeFileSync(video, 'video-bytes');
    const db = openCatalog(path.join(tempDir(), 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, tempDir(), idleDeps());
    db.prepare(
      `INSERT INTO libraries (id, path, label, created_at, updated_at) VALUES ('lib', ?, 'clips', 't', 't')`,
    ).run(root);
    db.prepare(
      `INSERT INTO videos (id, title, created_at, updated_at) VALUES ('vid', 'Not dance', 't', 't')`,
    ).run();
    db.prepare(
      `INSERT INTO video_locations (
         id, video_id, library_id, path, filename, created_at, updated_at
       ) VALUES ('loc', 'vid', 'lib', ?, 'clip.mp4', 't', 't')`,
    ).run(video);

    expect(await service.excludeVideos(['vid'])).toEqual({ changed: 1, requested: 1 });
    expect(service.listVideos().items).toEqual([]);
    expect(service.listVideos({ excluded: true }).items).toHaveLength(1);
    expect(service.countVideos()).toEqual({ visible: 0, excluded: 1 });
    expect(fs.readFileSync(video, 'utf8')).toBe('video-bytes');

    expect(await service.restoreVideos(['vid'])).toEqual({ changed: 1, requested: 1 });
    expect(service.listVideos().items).toHaveLength(1);
    expect(service.listVideos({ excluded: true }).items).toEqual([]);
    expect(fs.readFileSync(video, 'utf8')).toBe('video-bytes');
  });

  it('keeps undoable excluded metadata through the real library removal path', async () => {
    const root = tempDir();
    const video = path.join(root, 'clip.mp4');
    fs.writeFileSync(video, 'video-bytes');
    const db = openCatalog(path.join(tempDir(), 'catalog.sqlite'));
    databases.push(db);
    const service = createLibraryService(db, tempDir(), idleDeps());
    db.prepare(
      `INSERT INTO libraries(id,path,label,created_at,updated_at) VALUES('lib',?,'clips','t','t')`,
    ).run(root);
    db.prepare(
      `INSERT INTO videos(id,title,created_at,updated_at) VALUES('vid','Restore me','t','t')`,
    ).run();
    db.prepare(
      `INSERT INTO video_locations(id,video_id,library_id,path,filename,created_at,updated_at) VALUES('loc','vid','lib',?,'clip.mp4','t','t')`,
    ).run(video);
    await service.updateVideo('vid', { title: null });
    await service.excludeVideos(['vid']);
    await service.removeLibrary('lib');
    expect(await service.undoLastEdit()).toMatchObject({ status: 'undone', restored: 1 });
    expect(service.getVideoDetails('vid').title).toBe('Restore me');
    expect(fs.readFileSync(video, 'utf8')).toBe('video-bytes');
  });
});
