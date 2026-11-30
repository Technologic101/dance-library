import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
    ['bytes=0-0', '0', 'bytes 0-0/10'],
    ['bytes=8-999', '89', 'bytes 8-9/10'],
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
    expect(
      (
        await handler(
          new Request('dl-media://location/loc', { headers: { range: 'bytes=0-1,4-5' } }),
        )
      ).status,
    ).toBe(416);
    for (const url of [
      'dl-media://location/nope',
      'dl-media://location/../loc',
      'dl-media://location/%2e%2e',
      'dl-media://location/loc/extra',
      'dl-media://location/loc?q=x',
      'dl-media://location/%252e%252e',
      'dl-media://location/C:%5Csecret',
      'dl-media://location/%20loc',
      'dl-media://location/loc#fragment',
      'dl-media://user@location/loc',
      'dl-media://location:99/loc',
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
  it('serves only the exact catalog symlink target, including an outside target', async (context) => {
    const { db, file } = setup();
    const root = path.dirname(file);
    const outside = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'dl-media-target-')),
      'outside.mp4',
    );
    dirs.push(path.dirname(outside));
    fs.writeFileSync(outside, 'outside');
    const link = path.join(root, 'linked.mp4');
    try {
      fs.symlinkSync(outside, link, process.platform === 'win32' ? 'file' : undefined);
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
        context.skip('Windows user lacks symlink permission');
        return;
      }
      throw error;
    }
    db.prepare('UPDATE video_locations SET path=?,path_key=?,filename=? WHERE id=?').run(
      link,
      link,
      'linked.mp4',
      'loc',
    );
    expect(
      await (await createMediaRequestHandler(db)(new Request('dl-media://location/loc'))).text(),
    ).toBe('outside');
  });
  it('opens read-only and closes the descriptor when aborted', async () => {
    const { db } = setup();
    const opened: string[] = [];
    let handleClose: ReturnType<typeof vi.spyOn> | undefined;
    let close!: () => void;
    const closed = new Promise<void>((resolve) => (close = resolve));
    const handler = createMediaRequestHandler(db, {
      async open(file, flags) {
        opened.push(String(flags));
        const handle = await fs.promises.open(file, flags);
        handleClose = vi.spyOn(handle, 'close');
        return handle;
      },
      createReadStream(handle, options) {
        const stream = handle.createReadStream(options);
        stream.once('close', close);
        return stream;
      },
    });
    const controller = new AbortController();
    const response = await handler(
      new Request('dl-media://location/loc', { signal: controller.signal }),
    );
    controller.abort();
    await closed;
    expect(response.status).toBe(200);
    expect(opened).toEqual(['r']);
    expect(handleClose).toHaveBeenCalledOnce();
  });
  it.each([
    ['HEAD', undefined, 200],
    ['GET', 'bytes=99-100', 416],
  ])('closes the descriptor for %s %s responses', async (method, range, status) => {
    const { db } = setup();
    const closes: Array<ReturnType<typeof vi.fn>> = [];
    const handler = createMediaRequestHandler(db, {
      async open(file, flags) {
        const handle = await fs.promises.open(file, flags);
        closes.push(vi.spyOn(handle, 'close'));
        return handle;
      },
    });
    const response = await handler(
      new Request('dl-media://location/loc', {
        method,
        headers: range ? { range } : undefined,
      }),
    );
    expect(response.status).toBe(status);
    expect(closes[0]).toHaveBeenCalledOnce();
  });
  it('checks the path type before opening it', async () => {
    const { db } = setup();
    const open = vi.fn(fs.promises.open);
    const handler = createMediaRequestHandler(db, {
      stat: async () => ({ isFile: () => false }),
      open,
    });
    expect((await handler(new Request('dl-media://location/loc'))).status).toBe(404);
    expect(open).not.toHaveBeenCalled();
  });
  it('closes the descriptor when the response body is cancelled', async () => {
    const { db } = setup();
    let close!: () => void;
    const closed = new Promise<void>((resolve) => (close = resolve));
    const handler = createMediaRequestHandler(db, {
      createReadStream(handle, options) {
        const stream = handle.createReadStream(options);
        stream.once('close', close);
        return stream;
      },
    });
    const response = await handler(new Request('dl-media://location/loc'));
    await response.body?.cancel();
    await closed;
  });
  it('contains an injected mid-stream read error', async () => {
    const { db } = setup();
    const stream = new Readable({ read() {} }) as fs.ReadStream;
    const destroy = vi.spyOn(stream, 'destroy');
    const handler = createMediaRequestHandler(db, {
      createReadStream: (handle) => {
        stream.once('close', () => void handle.close());
        return stream;
      },
    });
    const response = await handler(new Request('dl-media://location/loc'));
    stream.push('01');
    stream.destroy(new Error('drive unplugged'));
    await expect(response.text()).rejects.toThrow();
    expect(destroy).toHaveBeenCalled();
  });
  it('serves an empty file and rejects a range on it', async () => {
    const { db, file } = setup();
    fs.truncateSync(file, 0);
    const closes: Array<ReturnType<typeof vi.fn>> = [];
    const handler = createMediaRequestHandler(db, {
      async open(openedFile, flags) {
        const handle = await fs.promises.open(openedFile, flags);
        closes.push(vi.spyOn(handle, 'close'));
        return handle;
      },
    });
    const full = await handler(new Request('dl-media://location/loc'));
    expect(full.status).toBe(200);
    expect(full.headers.get('content-length')).toBe('0');
    expect(await full.text()).toBe('');
    expect(closes[0]).toHaveBeenCalledOnce();
    expect(
      (await handler(new Request('dl-media://location/loc', { headers: { range: 'bytes=0-0' } })))
        .status,
    ).toBe(416);
    expect(closes[1]).toHaveBeenCalledOnce();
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
