import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate } from './db/migrate';
import { createMediaRequestHandler, mediaMime, parseRange } from './mediaProtocol';

const dirs: string[] = [],
  dbs: Database.Database[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-media-'));
  dirs.push(dir);
  const file = path.join(dir, 'clip.mp4');
  fs.writeFileSync(file, Buffer.from('0123456789'));
  const db = new Database(':memory:');
  dbs.push(db);
  db.pragma('foreign_keys=ON');
  migrate(db);
  db.prepare(
    `INSERT INTO libraries(id,path,label,created_at,updated_at) VALUES('lib',?,'Drive','t','t')`,
  ).run(dir);
  db.prepare(`INSERT INTO videos(id,created_at,updated_at) VALUES('vid','t','t')`).run();
  db.prepare(
    `INSERT INTO video_locations(id,video_id,library_id,path,path_key,filename,presence,created_at,updated_at) VALUES('loc','vid','lib',?,?,'clip.mp4','present','t','t')`,
  ).run(file, file);
  return { db, file, handler: createMediaRequestHandler(db) };
}
describe('media protocol', () => {
  it.each([
    ['bytes=2-5', '2345', 'bytes 2-5/10'],
    ['bytes=7-', '789', 'bytes 7-9/10'],
    ['bytes=-3', '789', 'bytes 7-9/10'],
  ])('serves %s', async (range, body, contentRange) => {
    const { handler } = setup();
    const response = await handler(new Request('dl-media://location/loc', { headers: { range } }));
    expect(response.status).toBe(206);
    expect(await response.text()).toBe(body);
    expect(response.headers.get('content-range')).toBe(contentRange);
    expect(response.headers.get('accept-ranges')).toBe('bytes');
  });
  it('serves full GET and HEAD without changing the file', async () => {
    const { handler, file } = setup();
    const before = fs.statSync(file);
    const get = await handler(new Request('dl-media://location/loc'));
    expect(get.status).toBe(200);
    expect(await get.text()).toBe('0123456789');
    const head = await handler(new Request('dl-media://location/loc', { method: 'HEAD' }));
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    const after = fs.statSync(file);
    expect(fs.readFileSync(file, 'utf8')).toBe('0123456789');
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });
  it('rejects invalid ranges, unknown and path-like ids', async () => {
    const { handler } = setup();
    expect(
      (await handler(new Request('dl-media://location/loc', { headers: { range: 'bytes=99-' } })))
        .status,
    ).toBe(416);
    for (const url of [
      'dl-media://location/nope',
      'dl-media://location/../loc',
      'dl-media://location/%2e%2e',
      'dl-media://location/loc/extra',
      'dl-media://location/loc?q=x',
      'dl-media://location/%252e%252e',
      'dl-media://location/C:%5Csecret',
    ])
      expect(
        (
          await handler({
            url,
            method: 'GET',
            headers: new Headers(),
            signal: new AbortController().signal,
          } as Request)
        ).status,
        url,
      ).toBe(404);
  });
  it('rejects removed and missing locations', async () => {
    const { db, file, handler } = setup();
    db.prepare('UPDATE videos SET excluded=1 WHERE id=?').run('vid');
    expect((await handler(new Request('dl-media://location/loc'))).status).toBe(404);
    db.prepare('UPDATE videos SET excluded=0').run();
    fs.unlinkSync(file);
    expect((await handler(new Request('dl-media://location/loc'))).status).toBe(404);
  });
  it('maps MIME types and range forms', () => {
    expect(mediaMime('x.MOV')).toBe('video/quicktime');
    expect(mediaMime('x.mkv')).toBe('video/x-matroska');
    expect(parseRange('bytes=-2', 10)).toEqual({ start: 8, end: 9 });
  });
});
