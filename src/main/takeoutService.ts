import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { ConsolidationItem, ConsolidationReport, TakeoutImportResult } from '../shared/api';
import { VIDEO_EXTENSIONS, walkLibrary } from './indexer/walk';
import { pathKey } from './indexer/paths';

type JsonObject = Record<string, unknown>;
type MetadataResult = { sidecars: number; albums: number; errors: number };

/** Applies Takeout-only metadata after the normal, read-only identity scan. */
export async function applyTakeoutMetadata(
  db: Database.Database,
  root: string,
  libraryId: string,
): Promise<MetadataResult> {
  const { files } = await walkLibrary(root);
  let sidecars = 0;
  let albums = 0;
  let errors = 0;
  const findLocation = db.prepare(
    `SELECT vl.id, vl.video_id AS videoId, v.captured_at_source AS capturedAtSource
     FROM video_locations vl JOIN videos v ON v.id = vl.video_id
     WHERE vl.library_id = ? AND vl.path_key = ?`,
  );
  const updateTakenDate = db.prepare(
    `UPDATE videos SET captured_at = ?, captured_at_source = 'metadata',
       metadata_created_at = ?, updated_at = ? WHERE id = ?`,
  );
  const updateCreationDate = db.prepare(
    `UPDATE videos SET captured_at = ?, captured_at_source = 'metadata', updated_at = ?
     WHERE id = ? AND (captured_at_source IS NULL OR
       (captured_at_source = 'file_time' AND NOT EXISTS (
         SELECT 1 FROM video_locations vl
         JOIN libraries l ON l.id = vl.library_id
         WHERE vl.video_id = videos.id AND vl.presence = 'present' AND l.source_kind = 'folder'
       )))`,
  );
  const clearAlbums = db.prepare(`DELETE FROM takeout_location_albums WHERE location_id = ?`);
  const insertAlbum = db.prepare(
    `INSERT OR IGNORE INTO takeout_location_albums (location_id, name) VALUES (?, ?)`,
  );
  const apply = db.transaction(
    (locationId: string, videoId: string, date: TakeoutDate, names: string[]) => {
      if (date.kind === 'taken')
        updateTakenDate.run(date.value, date.value, new Date().toISOString(), videoId);
      else if (date.kind === 'creation')
        updateCreationDate.run(date.value, new Date().toISOString(), videoId);
      clearAlbums.run(locationId);
      for (const name of names) insertAlbum.run(locationId, name);
    },
  );

  const sidecarsByFile = await matchSidecars(files);
  for (const file of files) {
    try {
      const location = findLocation.get(libraryId, pathKey(file)) as
        { id: string; videoId: string; capturedAtSource: string | null } | undefined;
      if (!location) continue;
      const sidecar = sidecarsByFile.get(file) ?? null;
      let date: TakeoutDate = { kind: null, value: null };
      if (sidecar) {
        sidecars++;
        date = takeoutDate(await readJson(sidecar));
      }
      const names = await albumNames(root, path.dirname(file));
      albums += names.length;
      apply(location.id, location.videoId, date, names);
    } catch {
      // A bad sidecar must not prevent other files or libraries from being scanned.
      errors++;
    }
  }
  return { sidecars, albums, errors };
}

export function consolidationReport(db: Database.Database): ConsolidationReport {
  const rows = db
    .prepare(
      `SELECT v.id, COALESCE(v.title, MIN(vl.filename)) AS title,
         MAX(CASE WHEN l.source_kind = 'folder' AND vl.presence = 'present' THEN 1 ELSE 0 END) AS onDrive,
         MAX(CASE WHEN l.source_kind = 'takeout' AND vl.presence = 'present' THEN 1 ELSE 0 END) AS inTakeout,
         json_group_array(DISTINCT CASE WHEN al.source_kind = 'takeout' AND avl.presence = 'present' THEN a.name END) AS albums
       FROM videos v
       JOIN video_locations vl ON vl.video_id = v.id
       JOIN libraries l ON l.id = vl.library_id
       LEFT JOIN video_locations avl ON avl.video_id = v.id
       LEFT JOIN libraries al ON al.id = avl.library_id
       LEFT JOIN takeout_location_albums a ON a.location_id = avl.id
       WHERE v.excluded = 0
       GROUP BY v.id
       HAVING onDrive = 1 OR inTakeout = 1
       ORDER BY title COLLATE NOCASE, v.id`,
    )
    .all() as {
    id: string;
    title: string;
    onDrive: number;
    inTakeout: number;
    albums: string;
  }[];
  const both: ConsolidationItem[] = [];
  const driveOnly: ConsolidationItem[] = [];
  const googleOnly: ConsolidationItem[] = [];
  for (const row of rows) {
    const parsed = JSON.parse(row.albums) as (string | null)[];
    const item: ConsolidationItem = {
      videoId: row.id,
      title: row.title,
      albumNames: parsed.filter((name): name is string => typeof name === 'string').sort(),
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
  metadata: MetadataResult,
  report: ConsolidationReport,
): TakeoutImportResult {
  scan.errors += metadata.errors;
  return {
    libraryId,
    scan,
    sidecarsRead: metadata.sidecars,
    albumReferences: metadata.albums,
    report,
  };
}

type TakeoutDate = { kind: 'taken' | 'creation' | null; value: string | null };

function takeoutDate(json: JsonObject): TakeoutDate {
  for (const [key, kind] of [
    ['photoTakenTime', 'taken'],
    ['creationTime', 'creation'],
  ] as const) {
    const value = json[key];
    if (!value || typeof value !== 'object') continue;
    const timestamp = (value as JsonObject).timestamp;
    if (
      (typeof timestamp !== 'string' && typeof timestamp !== 'number') ||
      (typeof timestamp === 'string' && !/^-?\d+$/.test(timestamp)) ||
      (typeof timestamp === 'number' && !Number.isInteger(timestamp))
    )
      continue;
    const seconds = Number(timestamp);
    if (!Number.isSafeInteger(seconds)) continue;
    const date = new Date(seconds * 1000);
    const year = date.getUTCFullYear();
    if (!Number.isFinite(date.getTime()) || year < 1971 || year > 2100) continue;
    return { kind, value: date.toISOString() };
  }
  return { kind: null, value: null };
}

type NamedPart = { stem: string; ext: string; duplicate: number };

type SidecarPart = NamedPart & { base: string; truncated: boolean; outerDuplicate: number };

function mediaPart(name: string): NamedPart | null {
  const parsed = path.parse(name);
  if (!parsed.ext) return null;
  const match = /^(.*?)(?: ?\((\d+)\))?$/.exec(parsed.name);
  if (!match) return null;
  return { stem: match[1]!, ext: parsed.ext, duplicate: Number(match[2] ?? 0) };
}

function sidecarPart(name: string): SidecarPart | null {
  if (!/\.json$/i.test(name)) return null;
  let base = name.replace(/\.json$/i, '');
  let duplicate = 0;
  let outerDuplicate = 0;
  const trailing = /\((\d+)\)$/.exec(base);
  if (trailing) {
    outerDuplicate = Number(trailing[1]);
    duplicate = outerDuplicate;
    base = base.slice(0, trailing.index);
  }
  const rawBase = base;
  const truncated = rawBase.length === 46;
  base = base.replace(/\.supplemental-[a-z-]*$/i, '');
  // Google truncates the whole sidecar name, sometimes in the middle of
  // "supplemental-metadata". Recover the media extension before that suffix.
  const lower = base.toLowerCase();
  for (const extension of VIDEO_EXTENSIONS) {
    const marker = `.${extension}.supp`;
    const index = lower.indexOf(marker);
    if (index >= 0) {
      base = base.slice(0, index + extension.length + 1);
      break;
    }
  }
  const parsed = path.parse(base);
  if (!parsed.ext) return null;
  const beforeExtension = /^(.*?)(?: ?\((\d+)\))?$/.exec(parsed.name);
  if (!beforeExtension) return null;
  // A number outside the extension is Takeout's duplicate number. If it was
  // present, an inner number is part of the user's original filename.
  if (!trailing && beforeExtension[2] != null) duplicate = Number(beforeExtension[2]);
  const stem = trailing && beforeExtension[2] != null ? parsed.name : beforeExtension[1]!;
  return { stem, ext: parsed.ext, duplicate, base: rawBase, truncated, outerDuplicate };
}

async function matchSidecars(files: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const byDir = new Map<string, string[]>();
  for (const file of files) {
    const dir = path.dirname(file);
    const group = byDir.get(dir) ?? [];
    group.push(file);
    byDir.set(dir, group);
  }
  for (const [dir, videos] of byDir) {
    let entries: string[];
    try {
      entries = await fs.promises.readdir(dir);
    } catch {
      continue;
    }
    const sidecars: {
      file: string;
      name: string;
      part: SidecarPart | null;
      base: string;
      truncated: boolean;
      duplicate: number;
      title: string | null;
    }[] = [];
    for (const name of entries.filter((entry) => /\.json$/i.test(entry))) {
      const full = path.join(dir, name);
      if (!(await isRegularFile(full))) continue;
      const part = sidecarPart(name);
      const json = await readJson(full);
      const trailingDuplicate = /\((\d+)\)(?:\.json)$/i.exec(name);
      const base = name.replace(/\.json$/i, '').replace(/\((\d+)\)$/, '');
      sidecars.push({
        file: full,
        name,
        part,
        base,
        truncated: base.length === 46,
        duplicate: part?.duplicate ?? Number(trailingDuplicate?.[1] ?? 0),
        title: typeof json.title === 'string' ? json.title : null,
      });
    }
    const proposals: { video: string; sidecar: string; score: number }[] = [];
    for (const [videoIndex, video] of videos.entries()) {
      if (videoIndex > 0 && videoIndex % 100 === 0)
        await new Promise<void>((resolve) => setImmediate(resolve));
      const videoName = path.basename(video);
      const part = mediaPart(videoName);
      if (!part) continue;
      for (const sidecar of sidecars) {
        if (part.duplicate !== sidecar.duplicate) continue;
        const videoBase = `${part.stem}${part.ext}`.toLowerCase();
        const videoNameLower = videoName.toLowerCase();
        const sidecarBase = sidecar.part
          ? `${sidecar.part.stem}${sidecar.part.ext}`.toLowerCase()
          : '';
        const titleMatch = sidecar.title
          ? titleMatchScore(sidecar.title, videoName, sidecar.part?.outerDuplicate ?? 0)
          : 0;
        const titleCompatible = sidecar.title ? titleMatch > 0 : true;
        let score = 0;
        const exactRaw =
          sidecar.base.toLowerCase() === videoNameLower &&
          sidecar.part?.stem.toLowerCase() === part.stem.toLowerCase();
        const truncatedPrefix =
          sidecar.truncated &&
          titleCompatible &&
          `${videoBase}.supplemental-metadata`.startsWith(sidecar.base.toLowerCase());
        // Exact raw names must win before interpreting duplicate-looking text
        // inside the media filename. Truncated names may end mid-extension, so
        // their parsed extension is not meaningful.
        if (exactRaw) score = 6;
        else if (titleMatch === 2) score = 5;
        else if (titleMatch === 1) score = 4;
        else if (truncatedPrefix) score = 3;
        else if (sidecar.part && part.ext.toLowerCase() !== sidecar.part.ext.toLowerCase())
          continue;
        else if (sidecarBase === videoBase) score = 4;
        if (score) proposals.push({ video, sidecar: sidecar.file, score });
      }
    }
    proposals.sort((a, b) => b.score - a.score);
    const usedVideos = new Set<string>();
    const usedSidecars = new Set<string>();
    const ambiguousVideos = new Set<string>();
    for (const proposal of proposals) {
      if (
        usedVideos.has(proposal.video) ||
        ambiguousVideos.has(proposal.video) ||
        usedSidecars.has(proposal.sidecar)
      )
        continue;
      const tiedForVideo = proposals.some(
        (other) =>
          other !== proposal &&
          other.video === proposal.video &&
          other.score === proposal.score &&
          !usedSidecars.has(other.sidecar),
      );
      const tiedForSidecar = proposals.some(
        (other) =>
          other !== proposal &&
          other.sidecar === proposal.sidecar &&
          other.score === proposal.score &&
          !usedVideos.has(other.video),
      );
      // Stable filename ordering resolves equally good exports instead of
      // dropping metadata entirely.
      if (tiedForVideo) {
        const preferred = proposals
          .filter(
            (other) =>
              other.video === proposal.video &&
              other.score === proposal.score &&
              !usedSidecars.has(other.sidecar),
          )
          .sort((a, b) => a.sidecar.localeCompare(b.sidecar))[0];
        if (preferred !== proposal) continue;
      }
      if (tiedForSidecar) {
        const tied = proposals.filter(
          (other) =>
            other.sidecar === proposal.sidecar &&
            other.score === proposal.score &&
            !usedVideos.has(other.video),
        );
        const original = tied.find((candidate) =>
          tied.some(
            (other) =>
              editedSiblingName(path.basename(other.video)) === path.basename(candidate.video),
          ),
        );
        if (original) {
          if (proposal !== original) continue;
        } else {
          ambiguousVideos.add(proposal.video);
          continue;
        }
      }
      result.set(proposal.video, proposal.sidecar);
      usedVideos.add(proposal.video);
      usedSidecars.add(proposal.sidecar);
    }
    const byName = new Map(videos.map((video) => [path.basename(video).toLowerCase(), video]));
    for (const video of videos) {
      const siblingName = editedSiblingName(path.basename(video));
      if (!siblingName || result.has(video)) continue;
      const sibling = byName.get(siblingName.toLowerCase());
      const siblingSidecar = sibling ? result.get(sibling) : null;
      if (siblingSidecar) result.set(video, siblingSidecar);
    }
  }
  return result;
}

function editedSiblingName(name: string): string | null {
  const part = mediaPart(name);
  if (!part || !part.stem.toLowerCase().endsWith('-edited')) return null;
  const spaced =
    part.duplicate &&
    new RegExp(` \\(${part.duplicate}\\)${escapeRegex(part.ext)}$`, 'i').test(name);
  const duplicate = part.duplicate ? `${spaced ? ' ' : ''}(${part.duplicate})` : '';
  return `${part.stem.slice(0, -7)}${duplicate}${part.ext}`;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function comparableName(value: string): string {
  // Takeout replaces these ASCII filename characters with underscores. Keep
  // all other Unicode characters intact so unrelated titles remain distinct.
  return value
    .normalize('NFC')
    .toLowerCase()
    .replace(/[&'":?*<>|%\\/]/g, '_');
}

/** 2 is an exact title, 1 is Takeout-normalised or shortened, 0 is incompatible. */
function titleMatchScore(title: string, videoName: string, outerDuplicate: number): number {
  const titlePart = mediaPart(title);
  const videoPart = mediaPart(videoName);
  if (!titlePart || !videoPart || titlePart.ext.toLowerCase() !== videoPart.ext.toLowerCase())
    return 0;
  const expectedNames = outerDuplicate
    ? [
        `${path.parse(title).name}(${outerDuplicate})${path.extname(title)}`,
        `${path.parse(title).name} (${outerDuplicate})${path.extname(title)}`,
      ]
    : [title];
  const foldedVideo = videoName.normalize('NFC').toLowerCase();
  if (expectedNames.some((expected) => expected.normalize('NFC').toLowerCase() === foldedVideo))
    return 2;
  const expectedPart = mediaPart(expectedNames[0]!);
  if (!expectedPart) return 0;
  const expectedStem = comparableName(expectedPart.stem);
  const videoStem = comparableName(videoPart.stem);
  if (expectedStem === videoStem) return 1;
  // Google shortens the media stem and the sidecar independently. Compare
  // stems so the extension cannot interrupt the 46-character prefix rule.
  return videoStem.length >= 46 && expectedStem.startsWith(videoStem) ? 1 : 0;
}

async function albumNames(root: string, dir: string): Promise<string[]> {
  if (path.resolve(root) === path.resolve(dir)) return [];
  const metadata = await readJson(path.join(dir, 'metadata.json'));
  const title = typeof metadata.title === 'string' ? metadata.title.trim() : '';
  return title ? [title] : [];
}

async function readJson(file: string): Promise<JsonObject> {
  try {
    // Metadata sidecars are tiny in practice. Avoid loading an accidental or
    // hostile multi-gigabyte .json file into the Electron main process.
    if ((await fs.promises.stat(file)).size > 10 * 1024 * 1024) return {};
    const text = (await fs.promises.readFile(file, 'utf8')).replace(/^\uFEFF/, '');
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};
  } catch {
    return {};
  }
}

async function isRegularFile(file: string): Promise<boolean> {
  try {
    return (await fs.promises.lstat(file)).isFile();
  } catch {
    return false;
  }
}
