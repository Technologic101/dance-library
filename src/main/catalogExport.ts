import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { ExportFormat, ExportResult } from '../shared/api';
import { pathKey } from './indexer/paths';
import { VIDEO_EXTENSIONS } from './indexer/walk';
const CSV_DELIMITER = '; ';

type Writer = (destination: string, contents: string) => Promise<void>;

type VideoRow = {
  id: string;
  customTitle: string | null;
  displayTitle: string;
  videoType: string | null;
  style: string | null;
  level: string | null;
  eventName: string | null;
  eventDate: string | null;
  rating: number | null;
  favorite: boolean;
  notes: string | null;
  excluded: boolean;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  videoCodec: string | null;
  capturedAt: string | null;
  capturedAtSource: string | null;
  excludedAt: string | null;
  presence: 'present' | 'missing';
  instructors: string[];
  tags: string[];
};

export type CatalogExportDocument = {
  formatVersion: 1;
  exportedAt: string;
  videos: VideoRow[];
  locations: Array<{
    id: string;
    videoId: string;
    libraryId: string;
    libraryLabel: string;
    path: string;
    filename: string;
    presence: string;
    sourceKind: string;
    identityVerified: boolean;
    albums: string[];
  }>;
  lessonDemoLinks: Array<{ lessonVideoId: string; demoVideoId: string }>;
  bookmarks: Array<{
    id: string;
    videoId: string;
    timeSeconds: number;
    label: string | null;
  }>;
  playlists: Array<{ id: string; name: string }>;
  playlistEntries: Array<{
    id: string;
    playlistId: string;
    videoId: string;
    position: number;
    loopStartSeconds: number | null;
    loopEndSeconds: number | null;
    speed: number | null;
  }>;
  libraryFolders: Array<{
    id: string;
    label: string;
    path: string;
    availability: string;
    sourceKind: string;
  }>;
};

type RawVideo = Omit<VideoRow, 'favorite' | 'excluded' | 'presence' | 'instructors' | 'tags'> & {
  favorite: number;
  excluded: number;
  presence: 'present' | 'missing';
};

export function buildCatalogExport(
  db: Database.Database,
  exportedAt = new Date(),
): CatalogExportDocument {
  const rawVideos = db
    .prepare(
      `SELECT v.id,v.title AS customTitle,
        COALESCE(NULLIF(v.title,''),(SELECT vl.filename FROM video_locations vl WHERE vl.video_id=v.id ORDER BY vl.created_at,vl.id LIMIT 1),'Untitled video') AS displayTitle,
        v.video_type AS videoType,s.name AS style,v.level,v.event_name AS eventName,
        v.event_date AS eventDate,v.rating,v.favorite,v.notes,v.excluded,v.duration_ms AS durationMs,
        v.width,v.height,v.size_bytes AS sizeBytes,v.video_codec AS videoCodec,
        v.captured_at AS capturedAt,v.captured_at_source AS capturedAtSource,v.excluded_at AS excludedAt,
        CASE WHEN EXISTS(SELECT 1 FROM video_locations vl WHERE vl.video_id=v.id AND vl.presence='present') THEN 'present' ELSE 'missing' END AS presence
       FROM videos v LEFT JOIN styles s ON s.id=v.style_id ORDER BY displayTitle COLLATE NOCASE,v.id`,
    )
    .all() as RawVideo[];
  const names = (
    table: 'instructors' | 'tags',
    join: 'video_instructors' | 'video_tags',
    key: string,
  ) =>
    db.prepare(
      `SELECT n.name FROM ${join} j JOIN ${table} n ON n.id=j.${key} WHERE j.video_id=? ORDER BY n.name COLLATE NOCASE,n.id`,
    );
  const instructorNames = names('instructors', 'video_instructors', 'instructor_id');
  const tagNames = names('tags', 'video_tags', 'tag_id');
  const videos = rawVideos.map((video) => ({
    ...video,
    favorite: Boolean(video.favorite),
    excluded: Boolean(video.excluded),
    instructors: (instructorNames.all(video.id) as Array<{ name: string }>).map((row) => row.name),
    tags: (tagNames.all(video.id) as Array<{ name: string }>).map((row) => row.name),
  }));

  return {
    formatVersion: 1,
    exportedAt: exportedAt.toISOString(),
    videos,
    locations: (() => {
      const rows = db
        .prepare(
          `SELECT vl.id,vl.video_id AS videoId,vl.library_id AS libraryId,l.label AS libraryLabel,
            vl.path,vl.filename,vl.presence,vl.source_kind AS sourceKind,
            vl.identity_verified AS identityVerified
           FROM video_locations vl JOIN libraries l ON l.id=vl.library_id
           ORDER BY vl.video_id,l.label COLLATE NOCASE,vl.path`,
        )
        .all() as Array<Omit<CatalogExportDocument['locations'][number], 'albums'>>;
      const albums = db
        .prepare(
          `SELECT location_id AS locationId,name FROM takeout_location_albums ORDER BY name COLLATE NOCASE,name`,
        )
        .all() as Array<{ locationId: string; name: string }>;
      const byLocation = new Map<string, string[]>();
      for (const album of albums) {
        byLocation.set(album.locationId, [...(byLocation.get(album.locationId) ?? []), album.name]);
      }
      return rows.map((row) => ({
        ...row,
        identityVerified: Boolean(row.identityVerified),
        albums: byLocation.get(row.id) ?? [],
      }));
    })(),
    lessonDemoLinks: db
      .prepare(
        `SELECT video_id AS lessonVideoId,other_video_id AS demoVideoId FROM video_links
         WHERE kind='lesson_demo' ORDER BY video_id,other_video_id`,
      )
      .all() as CatalogExportDocument['lessonDemoLinks'],
    bookmarks: db
      .prepare(
        `SELECT id,video_id AS videoId,time_seconds AS timeSeconds,label FROM bookmarks
         ORDER BY video_id,time_seconds,created_at,id`,
      )
      .all() as CatalogExportDocument['bookmarks'],
    playlists: db
      .prepare(`SELECT id,name FROM playlists ORDER BY name COLLATE NOCASE,id`)
      .all() as CatalogExportDocument['playlists'],
    playlistEntries: db
      .prepare(
        `SELECT id,playlist_id AS playlistId,video_id AS videoId,position,
          loop_a AS loopStartSeconds,loop_b AS loopEndSeconds,speed
         FROM playlist_entries ORDER BY playlist_id,position,id`,
      )
      .all() as CatalogExportDocument['playlistEntries'],
    libraryFolders: db
      .prepare(
        `SELECT id,label,path,availability,source_kind AS sourceKind
         FROM libraries ORDER BY label COLLATE NOCASE,id`,
      )
      .all() as CatalogExportDocument['libraryFolders'],
  };
}

function csvCell(value: unknown): string {
  const text = value == null ? '' : String(value);
  const safeText = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safeText) ? `"${safeText.replaceAll('"', '""')}"` : safeText;
}

export function catalogCsv(document: CatalogExportDocument): string {
  const headers = [
    'id',
    'custom_title',
    'display_title',
    'video_type',
    'style',
    'instructors',
    'level',
    'event_name',
    'event_date',
    'tags',
    'rating',
    'favorite',
    'notes',
    'excluded',
    'duration_ms',
    'resolution',
    'size_bytes',
    'video_codec',
    'captured_at',
    'captured_at_source',
    'presence',
    'locations',
    'albums',
    'linked_videos',
  ];
  const locations = new Map<string, string[]>();
  for (const location of document.locations) {
    const values = locations.get(location.videoId) ?? [];
    values.push(
      `${location.libraryLabel} | ${location.path} | ${location.filename} | ${location.presence} | ${location.sourceKind} | ${location.identityVerified}`,
    );
    locations.set(location.videoId, values);
  }
  const links = new Map<string, string[]>();
  for (const link of document.lessonDemoLinks) {
    links.set(link.lessonVideoId, [...(links.get(link.lessonVideoId) ?? []), link.demoVideoId]);
    links.set(link.demoVideoId, [...(links.get(link.demoVideoId) ?? []), link.lessonVideoId]);
  }
  const rows = document.videos.map((video) => [
    video.id,
    video.customTitle,
    video.displayTitle,
    video.videoType,
    video.style,
    video.instructors.join(CSV_DELIMITER),
    video.level,
    video.eventName,
    video.eventDate,
    video.tags.join(CSV_DELIMITER),
    video.rating,
    video.favorite,
    video.notes,
    video.excluded,
    video.durationMs,
    video.width && video.height ? `${video.width}x${video.height}` : '',
    video.sizeBytes,
    video.videoCodec,
    video.capturedAt,
    video.capturedAtSource,
    video.presence,
    (locations.get(video.id) ?? []).join(CSV_DELIMITER),
    [
      ...new Set(
        document.locations
          .filter((location) => location.videoId === video.id)
          .flatMap((location) => location.albums),
      ),
    ].join(CSV_DELIMITER),
    (links.get(video.id) ?? []).join(CSV_DELIMITER),
  ]);
  return `${[headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function assertSafeExportPath(db: Database.Database, destination: string): void {
  const absolute = path.resolve(destination);
  try {
    if (fs.lstatSync(absolute).isSymbolicLink()) {
      throw new Error('Choose a regular CSV or JSON file, not a symbolic link.');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const resolved = path.join(fs.realpathSync(path.dirname(absolute)), path.basename(absolute));
  const candidates = [absolute, resolved];
  for (const candidate of candidates) {
    if (VIDEO_EXTENSIONS.has(path.extname(candidate).toLowerCase().slice(1))) {
      throw new Error('Choose a CSV or JSON file, not a video file.');
    }
    if (!['.csv', '.json'].includes(path.extname(candidate).toLowerCase())) {
      throw new Error('Choose a CSV or JSON file.');
    }
  }
  const lookup = db.prepare('SELECT 1 FROM video_locations WHERE path=? OR path_key=? LIMIT 1');
  const roots = db
    .prepare(
      `SELECT path AS rootPath FROM libraries
       UNION ALL SELECT source_path AS rootPath FROM takeout_exports
       UNION ALL SELECT source_path AS rootPath FROM takeout_export_files`,
    )
    .all() as Array<{ rootPath: string }>;
  const isInside = (root: string, candidate: string): boolean => {
    let resolvedRoot = path.resolve(root);
    try {
      resolvedRoot = fs.realpathSync(resolvedRoot);
    } catch {
      // A removed/offline library can still be present in the catalog.
    }
    const relative = path.relative(resolvedRoot, candidate);
    return (
      relative === '' ||
      (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
    );
  };
  for (const candidate of candidates) {
    if (lookup.get(candidate, pathKey(candidate))) {
      throw new Error(
        'That path is a cataloged video or Takeout source file. Choose another file.',
      );
    }
    for (const root of roots) {
      if (isInside(root.rootPath, candidate)) {
        throw new Error('Choose a path outside registered library and Takeout folders.');
      }
    }
  }
}

export async function exportCatalog(
  db: Database.Database,
  destination: string,
  format: ExportFormat,
  writer?: Writer,
): Promise<ExportResult> {
  if (format !== 'csv' && format !== 'json') throw new Error('Choose CSV or JSON.');
  assertSafeExportPath(db, destination);
  if (path.extname(destination).toLowerCase() !== `.${format}`) {
    throw new Error(`Choose a .${format} file for this export.`);
  }
  const document = buildCatalogExport(db);
  const contents =
    format === 'json' ? `${JSON.stringify(document, null, 2)}\n` : catalogCsv(document);
  if (writer) {
    await writer(destination, contents);
  } else {
    const temporary = path.join(
      path.dirname(path.resolve(destination)),
      `.${path.basename(destination)}.${process.pid}.${Date.now()}.tmp`,
    );
    try {
      await fs.promises.writeFile(temporary, contents, { encoding: 'utf8', flag: 'wx' });
      await fs.promises.rename(temporary, destination);
    } finally {
      await fs.promises.rm(temporary, { force: true });
    }
  }
  return { status: 'exported', path: destination, videoCount: document.videos.length };
}

export async function chooseAndExportCatalog(
  db: Database.Database,
  format: ExportFormat,
  pickDestination: () => Promise<{ canceled: boolean; filePath?: string }>,
  writer?: Writer,
): Promise<ExportResult> {
  const picked = await pickDestination();
  if (picked.canceled || !picked.filePath) return { status: 'cancelled' };
  return exportCatalog(db, picked.filePath, format, writer);
}
