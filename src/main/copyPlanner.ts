import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { CopyDryRunPlan, CopyPlanItem, CopyPlanReason } from '../shared/api';
import { isPathWithin, isTempLikePath } from './pathClassification';

const SETTING_KEY = 'managed_library_path';
const DEFAULT_YEAR = 'Unknown date';

export type PlannerFs = {
  exists: (file: string) => boolean;
  isFile: (file: string) => boolean;
  mkdir: (folder: string) => void;
  freeBytes: (folder: string) => Promise<number>;
  hashFile: (file: string) => Promise<string>;
};

const defaultFs: PlannerFs = {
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
  async freeBytes(folder) {
    const stat = await fs.promises.statfs(folder, { bigint: true });
    return Number(stat.bavail * stat.bsize);
  },
  async hashFile(file) {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(file);
    for await (const chunk of stream) hash.update(chunk as Buffer);
    return hash.digest('hex');
  },
};

type PlanRow = {
  videoId: string;
  capturedAt: string | null;
  sizeBytes: number | null;
  fullHash: string | null;
  sourcePath: string;
  filename: string;
  libraryId: string;
  sourceKind: 'folder' | 'takeout';
  identityVerified: number;
};

export function createCopyPlanner(
  db: Database.Database,
  userDataPath: string,
  io: PlannerFs = defaultFs,
) {
  const defaultPath = path.join(userDataPath, 'Managed Library');

  function getLibraryPath(): string {
    const row = db.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(SETTING_KEY) as
      { value: string } | undefined;
    const folder = row?.value ?? defaultPath;
    if (!row) {
      io.mkdir(folder);
      db.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`).run(
        SETTING_KEY,
        folder,
        new Date().toISOString(),
      );
    } else io.mkdir(folder);
    return folder;
  }

  function setLibraryPath(folder: string): string {
    if (typeof folder !== 'string' || folder.trim().length === 0)
      throw new Error('Choose a library folder.');
    const resolved = path.resolve(folder);
    if (isTempLikePath(resolved))
      throw new Error(
        'The managed library cannot be in Downloads, Desktop, or a temporary folder.',
      );
    if (io.exists(resolved) && !isDirectory(resolved))
      throw new Error('The managed library path must be a folder.');
    io.mkdir(resolved);
    db.prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(SETTING_KEY, resolved, new Date().toISOString());
    return resolved;
  }

  async function buildPlan(): Promise<CopyDryRunPlan> {
    const libraryPath = getLibraryPath();
    const rows = db
      .prepare(
        `SELECT v.id AS videoId, v.captured_at AS capturedAt, v.size_bytes AS sizeBytes,
         v.full_hash AS fullHash, vl.path AS sourcePath, vl.filename, vl.library_id AS libraryId,
         l.source_kind AS sourceKind, vl.identity_verified AS identityVerified
       FROM videos v
       JOIN video_locations vl ON vl.video_id = v.id AND vl.presence = 'present'
       JOIN libraries l ON l.id = vl.library_id
       WHERE v.excluded = 0
       ORDER BY v.id, CASE WHEN l.source_kind = 'takeout' THEN 0 ELSE 1 END, vl.created_at, vl.id`,
      )
      .all() as PlanRow[];
    const grouped = new Map<string, PlanRow[]>();
    for (const row of rows) grouped.set(row.videoId, [...(grouped.get(row.videoId) ?? []), row]);

    const candidates: CopyPlanItem[] = [];
    const skips: CopyPlanItem[] = [];
    const reserved = new Map<string, string>();
    for (const locations of grouped.values()) {
      const first = locations[0]!;
      const verified = locations.filter((item) => item.identityVerified === 1);
      const durable = verified.find(
        (item) =>
          isPathWithin(item.sourcePath, libraryPath) ||
          (item.sourceKind === 'folder' && !isTempLikePath(item.sourcePath)),
      );
      const source =
        verified.find((item) => item.sourceKind === 'takeout' || isTempLikePath(item.sourcePath)) ??
        first;
      const sizeBytes = source.sizeBytes ?? 0;
      const baseDestination = destination(libraryPath, source.filename, source.capturedAt);

      if (durable) {
        skips.push(
          item(
            source,
            baseDestination,
            sizeBytes,
            isPathWithin(durable.sourcePath, libraryPath)
              ? 'identical-verified-copy'
              : 'verified-durable-copy',
          ),
        );
        continue;
      }
      if (locations.some((entry) => entry.identityVerified === 0)) {
        skips.push(item(source, baseDestination, sizeBytes, 'verification-unknown'));
        continue;
      }
      if (await hasPriorSnapshot(db, source, io)) {
        skips.push(item(source, baseDestination, sizeBytes, 'snapshot-hit'));
        continue;
      }

      const sourceHash =
        source.fullHash ??
        (io.isFile(source.sourcePath) ? await io.hashFile(source.sourcePath) : null);
      const planned = await availableDestination(baseDestination, sourceHash, reserved, io);
      if (planned.identical) {
        skips.push(item(source, planned.path, sizeBytes, 'identical-destination'));
        continue;
      }
      reserved.set(planned.path, sourceHash ?? source.videoId);
      const reason: CopyPlanReason = source.sourceKind === 'takeout' ? 'google-only' : 'temp-only';
      candidates.push(item(source, planned.path, sizeBytes, reason));
    }
    const totalBytes = candidates.reduce((total, entry) => total + entry.sizeBytes, 0);
    const freeBytes = await io.freeBytes(libraryPath);
    return {
      libraryPath,
      candidates,
      skips,
      totalBytes,
      freeBytes,
      hasEnoughSpace: totalBytes <= freeBytes,
    };
  }

  return { getLibraryPath, setLibraryPath, buildPlan };

  function isDirectory(folder: string): boolean {
    try {
      return fs.statSync(folder).isDirectory();
    } catch {
      return false;
    }
  }
}

function destination(root: string, filename: string, capturedAt: string | null): string {
  // Unknown dates stay visible and reviewable instead of guessing a year.
  const year = capturedAt && /^\d{4}/.test(capturedAt) ? capturedAt.slice(0, 4) : DEFAULT_YEAR;
  return path.join(root, 'Takeout imports', year, filename);
}

function item(
  row: PlanRow,
  plannedDestination: string,
  sizeBytes: number,
  reason: CopyPlanReason,
): CopyPlanItem {
  return {
    videoId: row.videoId,
    sourcePath: row.sourcePath,
    plannedDestination,
    sizeBytes,
    reason,
  };
}

async function availableDestination(
  requested: string,
  sourceHash: string | null,
  reserved: Map<string, string>,
  io: PlannerFs,
): Promise<{ path: string; identical: boolean }> {
  const parsed = path.parse(requested);
  for (let suffix = 0; ; suffix += 1) {
    const candidate =
      suffix === 0 ? requested : path.join(parsed.dir, `${parsed.name} (${suffix})${parsed.ext}`);
    const reservedHash = reserved.get(candidate);
    if (reservedHash != null) {
      if (sourceHash != null && reservedHash === sourceHash)
        return { path: candidate, identical: true };
      continue;
    }
    if (!io.exists(candidate)) return { path: candidate, identical: false };
    if (io.isFile(candidate) && sourceHash != null && (await io.hashFile(candidate)) === sourceHash)
      return { path: candidate, identical: true };
  }
}

async function hasPriorSnapshot(
  db: Database.Database,
  source: PlanRow,
  io: PlannerFs,
): Promise<boolean> {
  if (!io.isFile(source.sourcePath)) return false;
  const hash = source.fullHash ?? (await io.hashFile(source.sourcePath));
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM takeout_export_files f JOIN takeout_exports e ON e.id = f.export_id
     WHERE f.content_hash = ? AND f.size_bytes = ? AND e.library_id <> ? LIMIT 1`,
      )
      .get(hash, source.sizeBytes ?? 0, source.libraryId),
  );
}

export async function persistTakeoutSnapshot(
  db: Database.Database,
  libraryId: string,
  sourcePath: string,
  hashFile: (file: string) => Promise<string> = defaultFs.hashFile,
): Promise<string> {
  const exportId = randomUUID();
  const rows = db
    .prepare(
      `SELECT vl.path, vl.filename AS name, COALESCE(v.size_bytes, vl.size_bytes, 0) AS sizeBytes,
       v.full_hash AS fullHash
     FROM video_locations vl JOIN videos v ON v.id = vl.video_id
     WHERE vl.library_id = ? AND vl.presence = 'present' AND vl.identity_verified = 1`,
    )
    .all(libraryId) as { path: string; name: string; sizeBytes: number; fullHash: string | null }[];
  const files: { path: string; name: string; sizeBytes: number; hash: string }[] = [];
  for (const row of rows) files.push({ ...row, hash: row.fullHash ?? (await hashFile(row.path)) });
  db.transaction(() => {
    db.prepare(
      `INSERT INTO takeout_exports (id, library_id, source_path, imported_at) VALUES (?, ?, ?, ?)`,
    ).run(exportId, libraryId, sourcePath, new Date().toISOString());
    const insert = db.prepare(
      `INSERT INTO takeout_export_files (export_id, content_hash, size_bytes, name, source_path)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const file of files) insert.run(exportId, file.hash, file.sizeBytes, file.name, file.path);
  })();
  return exportId;
}
