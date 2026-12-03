export const IpcChannels = {
  getHealth: 'app:get-health',
  viewReady: 'app:view-ready',
  listLibraries: 'library:list',
  addLibraries: 'library:add',
  removeLibrary: 'library:remove',
  scanLibrary: 'library:scan',
  scanAll: 'library:scan-all',
  listVideos: 'video:list',
  listFacets: 'catalog:facets',
  countVideos: 'video:count',
  excludeVideos: 'video:exclude',
  restoreVideos: 'video:restore',
  getVideoDetails: 'video:details',
  updateVideo: 'video:update',
  bulkUpdateVideos: 'video:bulk-update',
  undoLastEdit: 'video:undo-last-edit',
  searchCatalogValues: 'catalog-values:search',
  createCatalogValue: 'catalog-values:create',
  linkLessonDemo: 'video-links:lesson-demo:add',
  unlinkLessonDemo: 'video-links:lesson-demo:remove',
  scanProgress: 'library:scan-progress',
  getPlaybackSource: 'practice:source',
  listBookmarks: 'bookmark:list',
  addBookmark: 'bookmark:add',
  updateBookmark: 'bookmark:update',
  deleteBookmark: 'bookmark:delete',
  listPlaylists: 'playlist:list',
  createPlaylist: 'playlist:create',
  renamePlaylist: 'playlist:rename',
  deletePlaylist: 'playlist:delete',
  listPlaylistEntries: 'playlist-entries:list',
  addPlaylistEntries: 'playlist-entries:add',
  removePlaylistEntry: 'playlist-entries:remove',
  movePlaylistEntry: 'playlist-entries:move',
  setPlaylistEntryLoop: 'playlist-entries:loop',
  importTakeout: 'takeout:import',
  consolidationReport: 'takeout:report',
  getManagedLibraryPath: 'copy-planner:library-path:get',
  setManagedLibraryPath: 'copy-planner:library-path:set',
  buildCopyDryRunPlan: 'copy-planner:build',
  exportCatalog: 'catalog:export',
  listSuggestions: 'catalog:suggestions:list',
  dismissSuggestion: 'catalog:suggestions:dismiss',
} as const;

export type DatabaseHealth = {
  ok: boolean;
  schemaVersion: number;
  path: string;
  error?: string;
};

export type FfprobeHealth =
  { ok: true; version: string } | { ok: false; version: string | null; error: string };

export type AppHealth = {
  appVersion: string;
  database: DatabaseHealth;
  ffprobe: FfprobeHealth;
  autoUpdate: 'disabled';
};

export type CaptureDateSource = 'metadata' | 'filename' | 'file_time';

export const videoTypes = ['lesson', 'demo', 'social dance', 'performance'] as const;
export type VideoType = (typeof videoTypes)[number];

export const levels = ['Beginner', 'Intermediate', 'Advanced', 'Master', 'All levels'] as const;
export type Level = (typeof levels)[number];

export const videoSorts = [
  'newest',
  'oldest',
  'title',
  'title-desc',
  'longest',
  'shortest',
  'relevance',
] as const;
export type VideoSort = (typeof videoSorts)[number];

export type LibrarySummary = {
  id: string;
  path: string;
  label: string;
  availability: 'online' | 'offline';
  videoCount: number;
  missingCount: number;
  lastScannedAt: string | null;
  lastError: string | null;
};

export type VideoLocationItem = {
  id: string;
  libraryId: string;
  libraryLabel: string;
  path: string;
  filename: string;
  presence: 'present' | 'missing';
};

export type VideoListItem = {
  id: string;
  /** Custom title. Falls back to the filename until someone edits it. */
  title: string | null;
  displayTitle: string;
  videoType: VideoType | null;
  styleName: string | null;
  level: Level | null;
  favorite: boolean;
  instructors: string[];
  tags: string[];
  sizeBytes: number | null;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  frameRate?: number | null;
  capturedAt: string | null;
  capturedAtSource: CaptureDateSource | null;
  /** Present when any location is online. Missing when every location is gone. */
  presence: 'present' | 'missing';
  metadataError: string | null;
  thumbnailUrl: string | null;
  /** Hidden from the library until the user restores it. The files stay on disk. */
  excluded: boolean;
  locations: VideoLocationItem[];
};

export type VideoCounts = {
  visible: number;
  excluded: number;
};

export type VideoListPage = {
  items: VideoListItem[];
  total: number;
};

export type VideoQuery = {
  excluded?: boolean;
  /** Matched against titles, notes, tags, and filenames. */
  text?: string;
  /** Inclusive UTC instant for the start of a local day. */
  capturedFrom?: string;
  /** Exclusive UTC instant for the end of a local day. */
  capturedTo?: string;
  /** Local calendar day, used for date-only capture values that have no time. */
  capturedFromDay?: string;
  capturedToDay?: string;
  videoTypes?: VideoType[];
  styleIds?: string[];
  instructorIds?: string[];
  levels?: Level[];
  /** A video must have every selected tag. */
  tagIds?: string[];
  libraryIds?: string[];
  durationMinMs?: number;
  durationMaxMs?: number;
  favorite?: boolean;
  sort?: VideoSort;
  limit?: number;
  offset?: number;
};

export type CatalogFacet = { id: string; name: string };

export type CatalogValueKind = 'style' | 'instructor' | 'tag';
export type CatalogValue = CatalogFacet & { builtin?: boolean };
export type VideoLinkItem = { id: string; title: string; videoType: VideoType | null };
export type VideoDetails = {
  id: string;
  displayTitle: string;
  title: string | null;
  videoType: VideoType | null;
  style: CatalogValue | null;
  instructors: CatalogValue[];
  level: Level | null;
  eventName: string | null;
  eventDate: string | null;
  tags: CatalogValue[];
  rating: number | null;
  favorite: boolean;
  notes: string | null;
  /** lesson_demo is stored lesson -> demo; this list is symmetric for display. */
  lessonDemos: VideoLinkItem[];
};

export type VideoScalarPatch = {
  title?: string | null;
  videoType?: VideoType | null;
  styleId?: string | null;
  level?: Level | null;
  eventName?: string | null;
  eventDate?: string | null;
  rating?: number | null;
  favorite?: boolean;
  notes?: string | null;
};
export type VideoUpdate = VideoScalarPatch & {
  instructorIds?: string[];
  tagIds?: string[];
};
export const suggestionFields = [
  'style',
  'instructors',
  'level',
  'videoType',
  'tags',
  'eventName',
] as const;
export type SuggestionField = (typeof suggestionFields)[number];
export type CatalogSuggestion = {
  field: SuggestionField;
  value: string;
  valueId?: string;
  sources: ('filename' | 'folder' | 'album')[];
};
export type BulkVideoUpdate = VideoScalarPatch & {
  addInstructorIds?: string[];
  removeInstructorIds?: string[];
  addTagIds?: string[];
  removeTagIds?: string[];
};

export type CatalogFacets = {
  styles: CatalogFacet[];
  instructors: CatalogFacet[];
  tags: CatalogFacet[];
  libraries: { id: string; label: string }[];
};

export type VideoChangeResult = {
  changed: number;
  requested: number;
  undoToken?: string | null;
};

export type EditUndoResult = {
  status: 'undone';
  restored: number;
  skipped: number;
  conflicts: number;
  title?: string;
  canUndo: boolean;
  undoToken?: string;
  undoDescription?: string;
};
export type StaleUndoResult = { status: 'stale' };

export type ScanProgress = {
  state: 'running' | 'done' | 'error';
  libraryId: string | null;
  libraryLabel: string | null;
  discovered: number;
  completed: number;
  currentFile: string | null;
  message: string;
};

export type ScanSummary = {
  libraries: number;
  discovered: number;
  added: number;
  updated: number;
  unchanged: number;
  /** Extra copies attached to a video already in the catalog. */
  linked: number;
  missing: number;
  offline: number;
  errors: number;
};

export type ConsolidationItem = {
  videoId: string;
  title: string;
  albumNames: string[];
  /** Reporting flag only. Null means an unverified location makes the answer unknown. */
  wouldNeedCopying: boolean | null;
  /** A location exists whose identity could not be verified, even if another copy was verified. */
  hasUnverifiedCopies: boolean;
  /** Sources whose possible copies could not be identity-verified; non-empty exactly when hasUnverifiedCopies is true. */
  unverifiedSources: ('drive' | 'takeout')[];
};
export type ConsolidationReport = {
  counts: { both: number; driveOnly: number; googleOnly: number; unverified: number };
  both: ConsolidationItem[];
  driveOnly: ConsolidationItem[];
  googleOnly: ConsolidationItem[];
  unverified: ConsolidationItem[];
};
export type TakeoutImportResult = {
  libraryId: string;
  scan: ScanSummary;
  sidecarsRead: number;
  albumReferences: number;
  report: ConsolidationReport;
};

export type CopyPlanReason =
  | 'google-only'
  | 'temp-only'
  | 'verified-durable-copy'
  | 'identical-destination'
  | 'identical-verified-copy'
  | 'verification-unknown'
  | 'source-unavailable';
export type CopyPlanItem = {
  videoId: string;
  sourcePath: string;
  plannedDestination: string;
  sizeBytes: number;
  reason: CopyPlanReason;
};
export type CopyDryRunPlan = {
  libraryPath: string;
  candidates: CopyPlanItem[];
  skips: CopyPlanItem[];
  totalBytes: number;
  freeBytes: number | null;
  hasEnoughSpace: boolean;
};

export type SkippedFolder = {
  path: string;
  message: string;
};

export type AddLibrariesResult = {
  added: LibrarySummary[];
  skipped: SkippedFolder[];
  scan: ScanSummary | null;
};

export type RemoveLibraryResult = { ok: true } | { ok: false; message: string };
export type ExportFormat = 'csv' | 'json';
export type ExportResult =
  { status: 'cancelled' } | { status: 'exported'; path: string; videoCount: number };
export type PlaybackSource =
  | { status: 'ready'; url: string; filename: string; location: string; frameRate?: number | null }
  | { status: 'offline'; label: string; labelKind: 'drive' | 'library' }
  | { status: 'excluded' };
export type Bookmark = {
  id: string;
  videoId: string;
  timeSeconds: number;
  label: string | null;
  createdAt: string;
};
export type Playlist = { id: string; name: string; createdAt: string; updatedAt: string };
export type PlaylistEntry = {
  id: string;
  playlistId: string;
  position: number;
  videoId: string;
  loopA: number | null;
  loopB: number | null;
  speed: number | null;
  title: string;
  available: number;
};

const THUMBNAIL_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/i;

/** Renderer URL for a thumbnail stored in the app-data folder. */
export function thumbnailUrl(fileName: string | null): string | null {
  if (!fileName || !THUMBNAIL_NAME.test(fileName)) return null;
  return `dance-thumb://thumbs/${fileName}`;
}

/** The only bridge the renderer is allowed to use. */
export type DanceLibraryApi = {
  getHealth: () => Promise<AppHealth>;
  /** No-op unless the main process was started with DANCE_LIBRARY_SCREENSHOT. */
  notifyViewReady: () => Promise<void>;
  listLibraries: () => Promise<LibrarySummary[]>;
  listVideos: (options?: VideoQuery) => Promise<VideoListPage>;
  listFacets: (options?: { excluded?: boolean }) => Promise<CatalogFacets>;
  countVideos: () => Promise<VideoCounts>;
  /** Opens a folder picker, then indexes each chosen folder. */
  addLibraries: () => Promise<AddLibrariesResult>;
  removeLibrary: (libraryId: string) => Promise<RemoveLibraryResult>;
  /** Hides catalog items. Does not delete or modify video files, and rescans keep them hidden. */
  excludeVideos: (videoIds: string[]) => Promise<VideoChangeResult>;
  restoreVideos: (videoIds: string[]) => Promise<VideoChangeResult>;
  getVideoDetails: (videoId: string) => Promise<VideoDetails>;
  updateVideo: (
    videoId: string,
    patch: VideoUpdate,
  ) => Promise<VideoDetails & { undoToken?: string | null }>;
  bulkUpdateVideos: (videoIds: string[], patch: BulkVideoUpdate) => Promise<VideoChangeResult>;
  /** Undoes the most recent metadata save in this app session. */
  undoLastEdit: (token?: string) => Promise<EditUndoResult | StaleUndoResult | null>;
  searchCatalogValues: (kind: CatalogValueKind, query: string) => Promise<CatalogValue[]>;
  createCatalogValue: (kind: CatalogValueKind, name: string) => Promise<CatalogValue>;
  linkLessonDemo: (lessonId: string, demoId: string) => Promise<void>;
  unlinkLessonDemo: (lessonId: string, demoId: string) => Promise<void>;
  scanLibrary: (libraryId: string) => Promise<ScanSummary>;
  scanAll: () => Promise<ScanSummary>;
  /** Picks one already-extracted Google Takeout folder and indexes it in place. */
  importTakeout: () => Promise<TakeoutImportResult | null>;
  getConsolidationReport: () => Promise<ConsolidationReport>;
  getManagedLibraryPath: () => Promise<string>;
  setManagedLibraryPath: (folder: string) => Promise<string>;
  /** Read-only: computes destinations and space requirements; never copies media. */
  buildCopyDryRunPlan: () => Promise<CopyDryRunPlan>;
  /** Opens a native save dialog and exports every video, including excluded videos. */
  exportCatalog: (format: ExportFormat) => Promise<ExportResult>;
  listSuggestions: (videoId: string) => Promise<CatalogSuggestion[]>;
  dismissSuggestion: (videoId: string, field: SuggestionField, value: string) => Promise<void>;
  onScanProgress: (listener: (progress: ScanProgress) => void) => () => void;
  getPlaybackSource: (videoId: string) => Promise<PlaybackSource>;
  listBookmarks: (videoId: string) => Promise<Bookmark[]>;
  addBookmark: (videoId: string, timeSeconds: number, label: string | null) => Promise<Bookmark>;
  updateBookmark: (id: string, timeSeconds: number, label: string | null) => Promise<Bookmark>;
  deleteBookmark: (id: string) => Promise<void>;
  listPlaylists: () => Promise<Playlist[]>;
  createPlaylist: (name: string) => Promise<Playlist>;
  renamePlaylist: (id: string, name: string) => Promise<void>;
  deletePlaylist: (id: string) => Promise<void>;
  listPlaylistEntries: (id: string) => Promise<PlaylistEntry[]>;
  addPlaylistEntries: (id: string, videoIds: string[]) => Promise<void>;
  removePlaylistEntry: (id: string) => Promise<void>;
  movePlaylistEntry: (id: string, delta: number) => Promise<void>;
  setPlaylistEntryLoop: (
    id: string,
    a: number | null,
    b: number | null,
    speed: number | null,
  ) => Promise<void>;
};
