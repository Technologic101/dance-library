import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { ExportFormat, ExportResult } from '../shared/api';
import { pathKey } from './indexer/paths';

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.avi', '.webm', '.hevc']);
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
  libraryFolders: Array<{ id: string; label: string; path: string; availability: string }>;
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
        v.captured_at AS capturedAt,v.captured_at_source AS capturedAtSource,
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
    locations: db
      .prepare(
        `SELECT vl.id,vl.video_id AS videoId,vl.library_id AS libraryId,l.label AS libraryLabel,
          vl.path,vl.filename,vl.presence FROM video_locations vl JOIN libraries l ON l.id=vl.library_id
          ORDER BY vl.video_id,l.label COLLATE NOCASE,vl.path`,
      )
      .all() as CatalogExportDocument['locations'],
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
      .prepare(`SELECT id,label,path,availability FROM libraries ORDER BY label COLLATE NOCASE,id`)
      .all() as CatalogExportDocument['libraryFolders'],
  };
}

function csvCell(value: unknown): string {
  const text = value == null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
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
    'linked_videos',
  ];
  const locations = new Map<string, string[]>();
  for (const location of document.locations) {
    const values = locations.get(location.videoId) ?? [];
    values.push(
      `${location.libraryLabel} | ${location.path} | ${location.filename} | ${location.presence}`,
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
    (links.get(video.id) ?? []).join(CSV_DELIMITER),
  ]);
  return `${[headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function assertSafeExportPath(db: Database.Database, destination: string): void {
  const candidates = [destination];
  if (fs.existsSync(destination)) {
    const resolved = fs.realpathSync(destination);
    if (resolved !== destination) candidates.push(resolved);
  }
  const lookup = db.prepare('SELECT 1 FROM video_locations WHERE path=? OR path_key=? LIMIT 1');
  for (const candidate of candidates) {
    if (VIDEO_EXTENSIONS.has(path.extname(candidate).toLowerCase())) {
      throw new Error('Choose a CSV or JSON file, not a video file.');
    }
    if (lookup.get(candidate, pathKey(candidate))) {
      throw new Error(
        'That path is a cataloged video or Takeout source file. Choose another file.',
      );
    }
  }
}

export async function exportCatalog(
  db: Database.Database,
  destination: string,
  format: ExportFormat,
  writer: Writer = (file, contents) => fs.promises.writeFile(file, contents, 'utf8'),
): Promise<ExportResult> {
  assertSafeExportPath(db, destination);
  const document = buildCatalogExport(db);
  const contents =
    format === 'json' ? `${JSON.stringify(document, null, 2)}\n` : catalogCsv(document);
  await writer(destination, contents);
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
