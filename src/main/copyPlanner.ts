import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { CopyDryRunPlan, CopyPlanItem, CopyPlanReason } from '../shared/api';
import {
  createTempPathClassifier,
  isAncestorOfTempLikeRoot,
  isFilesystemRoot,
  isPathWithin,
  isTempLikePath,
  pathsOverlapLexicallyOrPhysically,
  realPathWithMissingTail,
} from './pathClassification';

const SETTING_KEY = 'managed_library_path';
const DEFAULT_YEAR = 'Unknown date';
const FREE_SPACE_MARGIN_BYTES = 100 * 1024 * 1024;

export type PlannerFs = {
  exists: (file: string) => boolean;
  isFile: (file: string) => boolean;
  mkdir: (folder: string) => void;
  freeBytes: (folder: string) => Promise<number>;
  hashFile: (file: string) => Promise<string>;
  stat?: (file: string) => { size: number; mtimeNs: string };
  isReadable?: (file: string) => boolean;
  isDirectory?: (folder: string) => boolean;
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
  stat(file) {
    const value = fs.statSync(file, { bigint: true });
    return { size: Number(value.size), mtimeNs: value.mtimeNs.toString() };
  },
  isReadable(file) {
    let descriptor: number | null = null;
    try {
      descriptor = fs.openSync(file, 'r');
      return true;
    } catch {
      return false;
    } finally {
      if (descriptor != null) fs.closeSync(descriptor);
    }
  },
  isDirectory(folder) {
    try {
      return fs.statSync(folder).isDirectory();
    } catch {
      return false;
    }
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
  locationMtimeNs: string | null;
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
      validateLibraryPath(folder, true);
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
      /^[/\\]{2}/.test(folder) ||
      !path.isAbsolute(folder)
    )
      throw new Error('Choose an absolute local library folder.');
    const resolved = path.resolve(folder);
    if (/^[/\\]{2}/.test(resolved)) throw new Error('Choose an absolute local library folder.');
    validateLibraryPath(resolved);
    if (io.exists(resolved) && !(io.isDirectory?.(resolved) ?? isDirectory(resolved)))
      throw new Error('The managed library path must be a folder.');
    io.mkdir(resolved);
    db.prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(SETTING_KEY, resolved, new Date().toISOString());
    return resolved;
  }

  function validateLibraryPath(resolved: string, isDefault = false): void {
    const physical = realPathWithMissingTail(resolved);
    if (
      isFilesystemRoot(resolved) ||
      (pathsOverlapLexicallyOrPhysically(resolved, os.homedir()) &&
        (isPathWithin(os.homedir(), resolved) || isPathWithin(os.homedir(), physical))) ||
      isAncestorOfTempLikeRoot(resolved, tempRoots) ||
      isAncestorOfTempLikeRoot(physical, tempRoots)
    )
      throw new Error('Choose a dedicated library folder, not a filesystem root or home folder.');
    if (!isDefault && isTempLikePath(resolved, { roots: tempRoots }))
      throw new Error(
        'The managed library cannot be in Downloads, Desktop, or a temporary folder.',
      );
    const takeouts = db
      .prepare(`SELECT path FROM libraries WHERE source_kind = 'takeout'`)
      .all() as { path: string }[];
    if (takeouts.some((entry) => pathsOverlapLexicallyOrPhysically(resolved, entry.path)))
      throw new Error('The managed library cannot overlap a Google Takeout folder.');
  }

  async function buildPlan(): Promise<CopyDryRunPlan> {
    const libraryPath = getLibraryPath();
    const isTemporary = createTempPathClassifier(tempRoots);
    const rows = db
      .prepare(
        `SELECT v.id AS videoId, v.captured_at AS capturedAt, v.captured_at_source AS capturedAtSource, v.size_bytes AS sizeBytes,
         v.full_hash AS fullHash, vl.path AS sourcePath, vl.filename, vl.library_id AS libraryId,
         l.source_kind AS sourceKind, vl.identity_verified AS identityVerified,
         vl.size_bytes AS locationSizeBytes, vl.mtime_ns AS locationMtimeNs, l.availability AS availability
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
        (item) => item.sourceKind === 'folder' && !isTemporary(item.sourcePath),
      );
      const source =
        verified.find((entry) => entry.availability === 'online' && io.isFile(entry.sourcePath)) ??
        first;
      let sizeBytes = source.locationSizeBytes ?? source.sizeBytes ?? 0;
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
      if (source.availability !== 'online' || !io.isFile(source.sourcePath)) {
        skips.push(item(source, baseDestination, sizeBytes, 'source-unavailable'));
        continue;
      }
      let current: { size: number; mtimeNs: string };
      try {
        current = (io.stat ?? defaultFs.stat!)(source.sourcePath);
        sizeBytes = current.size;
      } catch {
        skips.push(item(source, baseDestination, sizeBytes, 'source-unavailable'));
        continue;
      }
      if (sizeBytes <= 0) {
        skips.push(item(source, baseDestination, sizeBytes, 'source-unavailable'));
        continue;
      }
      if (!(io.isReadable ?? defaultFs.isReadable!)(source.sourcePath)) {
        skips.push(item(source, baseDestination, sizeBytes, 'source-unavailable'));
        continue;
      }
      const storedSize = source.locationSizeBytes ?? source.sizeBytes;
      if (
        (storedSize != null && current.size !== storedSize) ||
        (source.locationMtimeNs != null && current.mtimeNs !== source.locationMtimeNs)
      ) {
        skips.push(item(source, baseDestination, sizeBytes, 'verification-unknown'));
        continue;
      }
      let sourceHash: string;
      let planned: { path: string; identical: boolean };
      try {
        // A future copy executor must hash again immediately before and after copying;
        // this metadata check only makes the dry-run plan honest without re-hashing every file.
        if (source.fullHash != null) {
          sourceHash = source.fullHash;
        } else {
          sourceHash = await io.hashFile(source.sourcePath);
        }
        planned = await availableDestination(baseDestination, sourceHash, reserved, io);
      } catch {
        skips.push(item(source, baseDestination, sizeBytes, 'source-unavailable'));
        continue;
      }
      if (planned.identical) {
        skips.push(item(source, planned.path, sizeBytes, 'identical-destination'));
        continue;
      }
      reserved.set(reservationKey(planned.path), sourceHash);
      const reason: CopyPlanReason =
        source.sourceKind === 'takeout' && !locations.some((x) => x.sourceKind === 'folder')
          ? 'google-only'
          : 'temp-only';
      candidates.push(item(source, planned.path, sizeBytes, reason));
    }
    const totalBytes = candidates.reduce((total, entry) => total + entry.sizeBytes, 0);
    let freeBytes: number | null = null;
    try {
      freeBytes = await io.freeBytes(libraryPath);
    } catch {
      // A saved folder may be on an unplugged volume. Planning remains inspectable.
    }
    return {
      libraryPath,
      candidates,
      skips,
      totalBytes,
      freeBytes,
      hasEnoughSpace:
        totalBytes === 0 ||
        (freeBytes != null && totalBytes + FREE_SPACE_MARGIN_BYTES <= freeBytes),
    };
  }

  function libraryPathForValidation(): string {
    const row = db.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(SETTING_KEY) as
      { value: string } | undefined;
    return row?.value ?? defaultPath;
  }

  return { getLibraryPath, setLibraryPath, buildPlan, libraryPathForValidation };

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
  const firstSuffix = numbered ? BigInt(numbered[2]!) + 1n : 1n;
  for (let attempt = 0; ; attempt += 1) {
    const candidate =
      attempt === 0
        ? requested
        : path.join(parsed.dir, `${stem} (${firstSuffix + BigInt(attempt) - 1n})${parsed.ext}`);
    const reservedHash = reserved.get(reservationKey(candidate));
    if (reservedHash != null) {
      continue;
    }
    if (!io.exists(candidate)) return { path: candidate, identical: false };
    if (io.isFile(candidate) && sourceHash != null) {
      try {
        if ((await io.hashFile(candidate)) === sourceHash)
          return { path: candidate, identical: true };
      } catch {
        // An unreadable destination is occupied, not evidence that the source is unavailable.
      }
    }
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
  void scanGeneration; // Kept for call-site compatibility; generation is not proof a file was seen.
  const rows = db
    .prepare(
      `SELECT vl.path, vl.filename AS name, COALESCE(v.size_bytes, vl.size_bytes, 0) AS sizeBytes,
       v.full_hash AS fullHash
     FROM video_locations vl JOIN videos v ON v.id = vl.video_id
     WHERE vl.library_id = ? AND vl.presence = 'present' AND vl.identity_verified = 1`,
    )
    .all(libraryId) as {
    path: string;
    name: string;
    sizeBytes: number;
    fullHash: string | null;
  }[];
  const prior = db
    .prepare(
      `SELECT f.source_path AS path, f.name, f.size_bytes AS sizeBytes, f.content_hash AS hash
       FROM takeout_export_files f JOIN takeout_exports e ON e.id = f.export_id
       WHERE e.source_path = ? ORDER BY e.imported_at DESC`,
    )
    .all(sourcePath) as { path: string; name: string; sizeBytes: number; hash: string }[];
  const priorByPath = new Map<string, (typeof prior)[number]>();
  for (const file of prior) if (!priorByPath.has(file.path)) priorByPath.set(file.path, file);
  const files: { path: string; name: string; sizeBytes: number; hash: string }[] = [];
  for (const row of rows) {
    try {
      files.push({ ...row, hash: row.fullHash ?? (await hashFile(row.path)) });
    } catch {
      const old = priorByPath.get(row.path);
      if (old) files.push(old);
    }
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifestHash = createHash('sha256')
    .update(files.map((file) => `${file.path}\0${file.hash}\0${file.sizeBytes}`).join('\n'))
    .digest('hex');
  const existing = db
    .prepare(`SELECT id FROM takeout_exports WHERE source_path = ? AND manifest_hash = ?`)
    .get(sourcePath, manifestHash) as { id: string } | undefined;
  const exportId = existing?.id ?? randomUUID();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO takeout_exports (id, library_id, source_path, imported_at, manifest_hash) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(source_path, manifest_hash) DO UPDATE SET
         library_id=excluded.library_id, imported_at=excluded.imported_at`,
    ).run(exportId, libraryId, sourcePath, new Date().toISOString(), manifestHash);
    const insert = db.prepare(
      `INSERT INTO takeout_export_files (export_id, content_hash, size_bytes, name, source_path)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(export_id, source_path) DO UPDATE SET content_hash=excluded.content_hash,
         size_bytes=excluded.size_bytes, name=excluded.name`,
    );
    for (const file of files) insert.run(exportId, file.hash, file.sizeBytes, file.name, file.path);
  })();
  return exportId;
}
