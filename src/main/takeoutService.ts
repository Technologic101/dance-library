import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { ConsolidationItem, ConsolidationReport, TakeoutImportResult } from '../shared/api';
import { walkLibrary } from './indexer/walk';
import { pathKey } from './indexer/paths';

type JsonObject = Record<string, unknown>;

/** Applies Takeout-only metadata after the normal content-identity scan. */
export async function applyTakeoutMetadata(
  db: Database.Database,
  root: string,
  libraryId: string,
): Promise<{ sidecars: number; albums: number }> {
  const { files } = await walkLibrary(root);
  let sidecars = 0;
  let albums = 0;
  const findLocation = db.prepare(
    `SELECT id, video_id AS videoId FROM video_locations
     WHERE library_id = ? AND path_key = ?`,
  );
  const updateDate = db.prepare(
    `UPDATE videos SET captured_at = ?, captured_at_source = 'metadata',
       metadata_created_at = ?, updated_at = ? WHERE id = ?`,
  );
  const clearAlbums = db.prepare(`DELETE FROM takeout_location_albums WHERE location_id = ?`);
  const insertAlbum = db.prepare(
    `INSERT OR IGNORE INTO takeout_location_albums (location_id, name) VALUES (?, ?)`,
  );
  const apply = db.transaction(
    (locationId: string, videoId: string, capturedAt: string | null, names: string[]) => {
      if (capturedAt) updateDate.run(capturedAt, capturedAt, new Date().toISOString(), videoId);
      clearAlbums.run(locationId);
      for (const name of names) insertAlbum.run(locationId, name);
    },
  );

  for (const file of files) {
    const location = findLocation.get(libraryId, pathKey(file)) as
      { id: string; videoId: string } | undefined;
    if (!location) continue;
    const metadata = await readMediaMetadata(file);
    if (metadata.sidecar) sidecars++;
    const names = await albumNames(root, path.dirname(file));
    albums += names.length;
    apply(location.id, location.videoId, metadata.capturedAt, names);
  }
  return { sidecars, albums };
}

export function consolidationReport(db: Database.Database): ConsolidationReport {
  const rows = db
    .prepare(
      `SELECT v.id, COALESCE(v.title, MIN(vl.filename)) AS title,
         MAX(CASE WHEN l.source_kind = 'folder' AND vl.presence = 'present' THEN 1 ELSE 0 END) AS onDrive,
         MAX(CASE WHEN l.source_kind = 'takeout' AND vl.presence = 'present' THEN 1 ELSE 0 END) AS inTakeout,
         GROUP_CONCAT(DISTINCT a.name) AS albums
       FROM videos v
       JOIN video_locations vl ON vl.video_id = v.id
       JOIN libraries l ON l.id = vl.library_id
       LEFT JOIN takeout_location_albums a ON a.location_id = vl.id
       GROUP BY v.id
       HAVING onDrive = 1 OR inTakeout = 1
       ORDER BY title COLLATE NOCASE, v.id`,
    )
    .all() as {
    id: string;
    title: string;
    onDrive: number;
    inTakeout: number;
    albums: string | null;
  }[];
  const both: ConsolidationItem[] = [];
  const driveOnly: ConsolidationItem[] = [];
  const googleOnly: ConsolidationItem[] = [];
  for (const row of rows) {
    const item: ConsolidationItem = {
      videoId: row.id,
      title: row.title,
      albumNames: row.albums ? row.albums.split(',').sort() : [],
      wouldNeedCopying: Boolean(row.inTakeout && !row.onDrive),
    };
    if (row.onDrive && row.inTakeout) both.push(item);
    else if (row.onDrive) driveOnly.push(item);
    else googleOnly.push(item);
  }
  return {
    counts: { both: both.length, driveOnly: driveOnly.length, googleOnly: googleOnly.length },
    both,
    driveOnly,
    googleOnly,
  };
}

export function takeoutResult(
  libraryId: string,
  scan: TakeoutImportResult['scan'],
  metadata: { sidecars: number; albums: number },
  report: ConsolidationReport,
): TakeoutImportResult {
  return {
    libraryId,
    scan,
    sidecarsRead: metadata.sidecars,
    albumReferences: metadata.albums,
    report,
  };
}

async function readMediaMetadata(
  file: string,
): Promise<{ sidecar: string | null; capturedAt: string | null }> {
  const sidecar = await findSidecar(file);
  if (!sidecar) return { sidecar: null, capturedAt: null };
  const json = await readJson(sidecar);
  return { sidecar, capturedAt: takeoutDate(json) };
}

async function findSidecar(file: string): Promise<string | null> {
  const dir = path.dirname(file);
  const name = path.basename(file);
  const parsed = path.parse(name);
  const duplicate = /^(.*?)(?: ?\((\d+)\))$/.exec(parsed.name);
  const candidates = [
    `${name}.json`,
    `${name}.supplemental-metadata.json`,
    ...(duplicate
      ? [
          `${duplicate[1]}${parsed.ext}(${duplicate[2]}).json`,
          `${duplicate[1]}${parsed.ext}.supplemental-metadata(${duplicate[2]}).json`,
        ]
      : []),
  ];
  for (const candidate of candidates) {
    const full = path.join(dir, candidate);
    if (await existsFile(full)) return full;
  }
  let entries: string[];
  try {
    entries = await fs.promises.readdir(dir);
  } catch {
    return null;
  }
  const jsonFiles = entries.filter((entry) => entry.toLowerCase().endsWith('.json'));
  for (const entry of jsonFiles) {
    const json = await readJson(path.join(dir, entry));
    if (typeof json.title === 'string' && json.title === name) return path.join(dir, entry);
  }
  const normalizedVideo = normalizeDuplicate(name).toLowerCase();
  const prefix = normalizedVideo.slice(0, Math.min(46, normalizedVideo.length));
  const matches = jsonFiles.filter((entry) =>
    normalizeDuplicate(entry.replace(/(?:\.supplemental-metadata)?\.json$/i, ''))
      .toLowerCase()
      .startsWith(prefix),
  );
  return matches.length === 1 ? path.join(dir, matches[0]!) : null;
}

function normalizeDuplicate(value: string): string {
  return value.replace(/ ?\((\d+)\)(?=\.[^.]+$)/, '$1').replace(/\((\d+)\)$/, '$1');
}

function takeoutDate(json: JsonObject): string | null {
  for (const key of ['photoTakenTime', 'creationTime']) {
    const value = json[key];
    if (!value || typeof value !== 'object') continue;
    const timestamp = (value as JsonObject).timestamp;
    if (typeof timestamp !== 'string' && typeof timestamp !== 'number') continue;
    const seconds = Number(timestamp);
    if (Number.isFinite(seconds)) return new Date(seconds * 1000).toISOString();
  }
  return null;
}

async function albumNames(root: string, dir: string): Promise<string[]> {
  if (path.resolve(root) === path.resolve(dir)) return [];
  const metadata = await readJson(path.join(dir, 'metadata.json'));
  const title = typeof metadata.title === 'string' ? metadata.title.trim() : '';
  return [title || path.basename(dir)].filter(Boolean);
}

async function readJson(file: string): Promise<JsonObject> {
  try {
    const text = await fs.promises.readFile(file, 'utf8');
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};
  } catch {
    return {};
  }
}

async function existsFile(file: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(file)).isFile();
  } catch {
    return false;
  }
}
