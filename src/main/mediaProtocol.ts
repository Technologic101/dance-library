import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import type Database from 'better-sqlite3';
import type { FileHandle } from 'node:fs/promises';
import { protocol } from 'electron';

const LOCATION_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;

export function registerAppSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'dance-thumb',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
    {
      scheme: 'dl-media',
      privileges: { standard: true, secure: true, stream: true },
    },
  ]);
}

export function mediaMime(filename: string): string {
  return (
    {
      '.mp4': 'video/mp4',
      '.m4v': 'video/mp4',
      '.mov': 'video/quicktime',
      '.webm': 'video/webm',
      '.mkv': 'video/x-matroska',
      '.avi': 'video/x-msvideo',
      '.mpeg': 'video/mpeg',
      '.mpg': 'video/mpeg',
      '.ogv': 'video/ogg',
    }[path.extname(filename).toLowerCase()] ?? 'application/octet-stream'
  );
}

type LocationRow = { path: string; filename: string };
export type MediaDeps = {
  lookup: (id: string) => LocationRow | undefined;
  realpath: typeof fs.promises.realpath;
  stat: (path: string) => Promise<{ isFile(): boolean }>;
  open: typeof fs.promises.open;
  createReadStream: (
    handle: FileHandle,
    options: Parameters<FileHandle['createReadStream']>[0],
  ) => fs.ReadStream;
};

export function createMediaRequestHandler(
  db: Database.Database,
  overrides: Partial<MediaDeps> = {},
) {
  const deps: MediaDeps = {
    lookup(id) {
      return db
        .prepare(
          `SELECT loc.path, loc.filename FROM video_locations loc
           JOIN videos v ON v.id=loc.video_id
           WHERE loc.id=? AND loc.presence='present' AND v.excluded=0`,
        )
        .get(id) as LocationRow | undefined;
    },
    realpath: fs.promises.realpath,
    stat: fs.promises.stat,
    open: fs.promises.open,
    createReadStream: (handle, options) => handle.createReadStream(options),
    ...overrides,
  };
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return safeResponse(405, { Allow: 'GET, HEAD' });
    let id: string;
    try {
      if (/(?:^|\/)\.\.(?:\/|$)|%2e|%25(?:2e|5c)|%5c|\\/i.test(request.url))
        return safeResponse(404);
      const url = new URL(request.url);
      const parts = url.pathname.split('/').filter(Boolean);
      if (
        url.protocol !== 'dl-media:' ||
        url.hostname !== 'location' ||
        parts.length !== 1 ||
        url.username ||
        url.password ||
        url.port
      )
        return safeResponse(404);
      if (url.search || url.hash || !LOCATION_ID.test(parts[0]!)) return safeResponse(404);
      id = parts[0]!;
    } catch {
      return safeResponse(400);
    }
    const row = deps.lookup(id);
    if (!row) return safeResponse(404);
    let handle: FileHandle | undefined;
    try {
      if (request.signal.aborted) return safeResponse(499);
      const real = await deps.realpath(row.path);
      if (request.signal.aborted) return safeResponse(499);
      const pathInfo = await deps.stat(real);
      if (!pathInfo.isFile()) return safeResponse(404);
      if (request.signal.aborted) return safeResponse(499);
      handle = await deps.open(real, 'r');
      const info = await handle.stat();
      if (request.signal.aborted) {
        await handle.close();
        return safeResponse(499);
      }
      if (!info.isFile()) {
        await handle.close();
        return safeResponse(404);
      }
      const size = info.size;
      const parsed = parseRange(request.headers.get('range'), size);
      if (parsed === 'invalid') {
        await handle.close();
        return safeResponse(416, { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' });
      }
      const start = parsed?.start ?? 0;
      const end = parsed?.end ?? Math.max(0, size - 1);
      const length = size === 0 ? 0 : end - start + 1;
      const headers = new Headers({
        'Accept-Ranges': 'bytes',
        'Content-Type': mediaMime(row.filename),
        'Content-Length': String(length),
      });
      if (parsed) headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
      if (request.method === 'HEAD') {
        await handle.close();
        return new Response(null, { status: parsed ? 206 : 200, headers });
      }
      if (size === 0) {
        await handle.close();
        return new Response(null, { status: 200, headers });
      }
      const stream = deps.createReadStream(handle, { start, end, autoClose: true });
      handle = undefined;
      const abort = () => stream.destroy();
      request.signal.addEventListener('abort', abort, { once: true });
      stream.once('close', () => request.signal.removeEventListener('abort', abort));
      // A disappearing drive can fail after headers have been returned. Destroying the stream
      // reports the body failure to the consumer without rejecting or throwing from this handler.
      stream.once('error', () => stream.destroy());
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        status: parsed ? 206 : 200,
        headers,
      });
    } catch {
      await handle?.close().catch(() => undefined);
      return safeResponse(404);
    }
  };
}

export function parseRange(value: string | null, size: number) {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2]) || size <= 0) return 'invalid' as const;
  let start: number, end: number;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid' as const;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size)
      return 'invalid' as const;
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

function safeResponse(status: number, headers?: HeadersInit): Response {
  return new Response(status === 405 ? 'Method not allowed' : 'Not found', { status, headers });
}

export function handleMediaProtocol(db: Database.Database): void {
  const handler = createMediaRequestHandler(db);
  protocol.handle('dl-media', handler);
}
