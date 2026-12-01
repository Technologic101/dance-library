import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { CopyDryRunPlan, CopyPlanItem, CopyPlanReason } from '../shared/api';
import {
  isAncestorOfTempLikeRoot,
  isFilesystemRoot,
  isPathWithin,
  isTempLikePath,
  pathsOverlap,
} from './pathClassification';

const SETTING_KEY = 'managed_library_path';
const DEFAULT_YEAR = 'Unknown date';

export type PlannerFs = {
  exists: (file: string) => boolean;
  isFile: (file: string) => boolean;
  mkdir: (folder: string) => void;
  freeBytes: (folder: string) => Promise<number>;
  hashFile: (file: string) => Promise<string>;
  isDirectory?: (folder: string) => boolean;
  size?: (file: string) => number;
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
  isDirectory(folder) {
    try {
      return fs.statSync(folder).isDirectory();
    } catch {
      return false;
    }
  },
  size(file) {
    return fs.statSync(file).size;
  },
};

type PlanRow = {
  videoId: string;
  capturedAt: string | null;
  capturedAtSource: string | null;
  sizeBytes: number | null;
  fullHash: string | null;
  sourcePath: string;
  filename: string;
  libraryId: string;
  sourceKind: 'folder' | 'takeout';
  identityVerified: number;
  locationSizeBytes: number | null;
  availability: 'online' | 'offline';
};

export function createCopyPlanner(
  db: Database.Database,
  userDataPath: string,
  io: PlannerFs = defaultFs,
  tempRoots: readonly string[] = [],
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
    }
    return folder;
  }

  function setLibraryPath(folder: string): string {
    if (typeof folder !== 'string' || folder.trim().length === 0)
      throw new Error('Choose a library folder.');
    if (
      folder.length > 4096 ||
      folder.includes('\0') ||
      folder.startsWith('~') ||
      !path.isAbsolute(folder) ||
      /^\\\\/.test(folder)
    )
      throw new Error('Choose an absolute local library folder.');
    const resolved = path.resolve(folder);
    if (
      isFilesystemRoot(resolved) ||
      resolved === path.resolve(os.homedir()) ||
      isAncestorOfTempLikeRoot(resolved)
    )
      throw new Error('Choose a dedicated library folder, not a filesystem root or home folder.');
    if (isTempLikePath(resolved, { roots: tempRoots }))
      throw new Error(
        'The managed library cannot be in Downloads, Desktop, or a temporary folder.',
      );
    const takeouts = db
      .prepare(`SELECT path FROM libraries WHERE source_kind = 'takeout'`)
      .all() as { path: string }[];
    if (takeouts.some((entry) => pathsOverlap(resolved, entry.path)))
      throw new Error('The managed library cannot overlap a Google Takeout folder.');
    if (io.exists(resolved) && !(io.isDirectory?.(resolved) ?? isDirectory(resolved)))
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
        `SELECT v.id AS videoId, v.captured_at AS capturedAt, v.captured_at_source AS capturedAtSource, v.size_bytes AS sizeBytes,
         v.full_hash AS fullHash, vl.path AS sourcePath, vl.filename, vl.library_id AS libraryId,
         l.source_kind AS sourceKind, vl.identity_verified AS identityVerified,
         vl.size_bytes AS locationSizeBytes, l.availability AS availability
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
          item.sourceKind === 'folder' &&
          !isTempLikePath(item.sourcePath, { roots: tempRoots }) &&
          (isPathWithin(item.sourcePath, libraryPath) ||
            !isTempLikePath(item.sourcePath, { roots: tempRoots })),
      );
      const source =
        verified.find((entry) => entry.availability === 'online' && io.isFile(entry.sourcePath)) ??
        first;
      let sizeBytes: number;
      try {
        sizeBytes =
          source.sizeBytes ??
          source.locationSizeBytes ??
          io.size?.(source.sourcePath) ??
          fs.statSync(source.sourcePath).size;
      } catch {
        sizeBytes = 0;
      }
      const baseDestination = destination(
        libraryPath,
        source.filename,
        source.capturedAt,
        source.capturedAtSource,
      );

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
      if (source.availability !== 'online' || !io.isFile(source.sourcePath) || sizeBytes <= 0) {
        skips.push(item(source, baseDestination, sizeBytes, 'source-unavailable'));
        continue;
      }
      let sourceHash: string | null;
      let planned: { path: string; identical: boolean };
      try {
        sourceHash = source.fullHash ?? (await io.hashFile(source.sourcePath));
        planned = await availableDestination(baseDestination, sourceHash, reserved, io);
      } catch {
        skips.push(item(source, baseDestination, sizeBytes, 'source-unavailable'));
        continue;
      }
      if (planned.identical) {
        skips.push(item(source, planned.path, sizeBytes, 'identical-destination'));
        continue;
      }
      reserved.set(reservationKey(planned.path), sourceHash ?? source.videoId);
      const reason: CopyPlanReason =
        source.sourceKind === 'takeout' && !locations.some((x) => x.sourceKind === 'folder')
          ? 'google-only'
          : 'temp-only';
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

function destination(
  root: string,
  filename: string,
  capturedAt: string | null,
  capturedAtSource: string | null,
): string {
  // Unknown dates stay visible and reviewable instead of guessing a year.
  const year =
    capturedAtSource !== 'file_time' && capturedAt && /^\d{4}/.test(capturedAt)
      ? capturedAt.slice(0, 4)
      : DEFAULT_YEAR;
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
  const numbered = /^(.*) \((\d+)\)$/.exec(parsed.name);
  const stem = numbered?.[1] ?? parsed.name;
  const firstSuffix = numbered ? Number(numbered[2]) + 1 : 1;
  for (let attempt = 0; ; attempt += 1) {
    const candidate =
      attempt === 0
        ? requested
        : path.join(parsed.dir, `${stem} (${firstSuffix + attempt - 1})${parsed.ext}`);
    const reservedHash = reserved.get(reservationKey(candidate));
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

function reservationKey(value: string): string {
  return value.normalize('NFC').toLowerCase();
}

export async function persistTakeoutSnapshot(
  db: Database.Database,
  libraryId: string,
  sourcePath: string,
  hashFile: (file: string) => Promise<string> = defaultFs.hashFile,
  scanGeneration?: number,
): Promise<string> {
  const existing = db
    .prepare(`SELECT id FROM takeout_exports WHERE source_path = ?`)
    .get(sourcePath) as { id: string } | undefined;
  const exportId = existing?.id ?? randomUUID();
  const rows = db
    .prepare(
      `SELECT vl.path, vl.filename AS name, COALESCE(v.size_bytes, vl.size_bytes, 0) AS sizeBytes,
       v.full_hash AS fullHash
     FROM video_locations vl JOIN videos v ON v.id = vl.video_id
     WHERE vl.library_id = ? AND vl.presence = 'present' AND vl.identity_verified = 1
       AND (? IS NULL OR vl.last_scan_generation = ?)`,
    )
    .all(libraryId, scanGeneration ?? null, scanGeneration ?? null) as {
    path: string;
    name: string;
    sizeBytes: number;
    fullHash: string | null;
  }[];
  const files: { path: string; name: string; sizeBytes: number; hash: string }[] = [];
  for (const row of rows) {
    try {
      files.push({ ...row, hash: row.fullHash ?? (await hashFile(row.path)) });
    } catch {
      /* Snapshotting is best effort. */
    }
  }
  db.transaction(() => {
    db.prepare(
      `INSERT INTO takeout_exports (id, library_id, source_path, imported_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(source_path) DO UPDATE SET library_id=excluded.library_id, imported_at=excluded.imported_at`,
    ).run(exportId, libraryId, sourcePath, new Date().toISOString());
    db.prepare(`DELETE FROM takeout_export_files WHERE export_id = ?`).run(exportId);
    const insert = db.prepare(
      `INSERT INTO takeout_export_files (export_id, content_hash, size_bytes, name, source_path)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const file of files) insert.run(exportId, file.hash, file.sizeBytes, file.name, file.path);
  })();
  return exportId;
}
