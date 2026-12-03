// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppHealth,
  BulkVideoUpdate,
  CatalogFacets,
  ConsolidationReport,
  CopyDryRunPlan,
  DanceLibraryApi,
  LibrarySummary,
  PlaylistEntry,
  TakeoutImportResult,
  VideoDetails,
  VideoListItem,
  VideoUpdate,
} from '../shared/api';
import { formatVideoMeta } from '../shared/format';
import { App } from './App';

const health: AppHealth = {
  appVersion: '0.0.1',
  database: { ok: true, schemaVersion: 2, path: '/tmp/catalog.sqlite' },
  ffprobe: { ok: true, version: 'n7.1' },
  autoUpdate: 'disabled',
};

const library: LibrarySummary = {
  id: 'lib',
  path: '/dance',
  label: 'dance',
  availability: 'online',
  videoCount: 1,
  missingCount: 1,
  lastScannedAt: '2024-06-02T00:00:00.000Z',
  lastError: null,
};

const present: VideoListItem = {
  id: 'vid-1',
  title: null,
  displayTitle: 'lesson-basic.mp4',
  videoType: null,
  styleName: null,
  level: null,
  favorite: false,
  instructors: [],
  tags: [],
  sizeBytes: 120 * 1024,
  durationMs: 2000,
  width: 640,
  height: 360,
  videoCodec: 'h264',
  capturedAt: '2024-06-01T15:04:05.000Z',
  capturedAtSource: 'metadata',
  presence: 'present',
  metadataError: null,
  thumbnailUrl: 'dance-thumb://thumbs/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg',
  excluded: false,
  locations: [
    {
      id: 'loc-1',
      libraryId: 'lib',
      libraryLabel: 'dance',
      path: '/dance/lesson-basic.mp4',
      filename: 'lesson-basic.mp4',
      presence: 'present',
    },
    {
      id: 'loc-2',
      libraryId: 'lib',
      libraryLabel: 'dance',
      path: '/dance/lesson-basic-copy.mp4',
      filename: 'lesson-basic-copy.mp4',
      presence: 'present',
    },
  ],
};

const missing: VideoListItem = {
  ...present,
  id: 'vid-2',
  displayTitle: 'gone.mp4',
  durationMs: 5000,
  videoCodec: 'hevc',
  presence: 'missing',
  thumbnailUrl: null,
  locations: [
    {
      id: 'loc-3',
      libraryId: 'lib',
      libraryLabel: 'dance',
      path: '/dance/gone.mp4',
      filename: 'gone.mp4',
      presence: 'missing',
    },
  ],
};

const emptyFacets: CatalogFacets = {
  styles: [],
  instructors: [],
  tags: [],
  libraries: [{ id: 'lib', label: 'dance' }],
};

const consolidationReport: ConsolidationReport = {
  counts: { both: 1, driveOnly: 2, googleOnly: 3, unverified: 1 },
  both: [
    {
      videoId: 'both',
      title: 'Shared lesson.mp4',
      albumNames: ['Weekend workshops'],
      wouldNeedCopying: false,
      hasUnverifiedCopies: true,
      unverifiedSources: ['takeout'],
    },
  ],
  driveOnly: [
    {
      videoId: 'drive',
      title: 'Drive dance.mp4',
      albumNames: [],
      wouldNeedCopying: false,
      hasUnverifiedCopies: false,
      unverifiedSources: [],
    },
    {
      videoId: 'drive-2',
      title: 'Second drive dance.mp4',
      albumNames: [],
      wouldNeedCopying: false,
      hasUnverifiedCopies: false,
      unverifiedSources: [],
    },
  ],
  googleOnly: [
    {
      videoId: 'google',
      title: 'Google dance.mp4',
      albumNames: ['Lisbon Socials', 'Favorites'],
      wouldNeedCopying: true,
      hasUnverifiedCopies: false,
      unverifiedSources: [],
    },
    {
      videoId: 'google-2',
      title: 'Second Google dance.mp4',
      albumNames: [],
      wouldNeedCopying: true,
      hasUnverifiedCopies: false,
      unverifiedSources: [],
    },
    {
      videoId: 'google-3',
      title: 'Uncertain Google dance.mp4',
      albumNames: [],
      wouldNeedCopying: null,
      hasUnverifiedCopies: true,
      unverifiedSources: ['drive'],
    },
  ],
  unverified: [
    {
      videoId: 'unknown',
      title: 'Unverified dance.mp4',
      albumNames: [],
      wouldNeedCopying: null,
      hasUnverifiedCopies: true,
      unverifiedSources: ['takeout'],
    },
  ],
};

const copyPlan: CopyDryRunPlan = {
  libraryPath: '/archive/Dance Library',
  candidates: [
    {
      videoId: 'google',
      sourcePath: '/takeout/Google lesson.mp4',
      plannedDestination: '/archive/Dance Library/Takeout imports/2024/Google lesson.mp4',
      sizeBytes: 5 * 1024 * 1024,
      reason: 'google-only',
    },
  ],
  skips: [
    {
      videoId: 'both',
      sourcePath: '/downloads/Shared lesson.mp4',
      plannedDestination: '/archive/Dance Library/Takeout imports/2024/Shared lesson.mp4',
      sizeBytes: 1024,
      reason: 'verified-durable-copy',
    },
    {
      videoId: 'unknown',
      sourcePath: '/takeout/Unknown.mp4',
      plannedDestination: '/archive/Dance Library/Takeout imports/2024/Unknown.mp4',
      sizeBytes: 2048,
      reason: 'verification-unknown',
    },
  ],
  totalBytes: 5 * 1024 * 1024,
  freeBytes: 512 * 1024 * 1024,
  hasEnoughSpace: true,
};

const takeoutResult: TakeoutImportResult = {
  libraryId: 'takeout',
  scan: {
    libraries: 1,
    discovered: 1,
    added: 1,
    updated: 0,
    unchanged: 0,
    linked: 0,
    missing: 0,
    offline: 0,
    errors: 0,
  },
  sidecarsRead: 0,
  albumReferences: 0,
  report: consolidationReport,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function apiDetails(id: string): VideoDetails {
  return {
    id,
    displayTitle: present.displayTitle,
    title: null,
    videoType: null,
    style: null,
    instructors: [],
    level: null,
    eventName: null,
    eventDate: null,
    tags: [],
    rating: null,
    favorite: false,
    notes: null,
    lessonDemos: [],
  };
}

function api(overrides: Partial<NonNullable<typeof window.danceLibrary>> = {}) {
  const notify = vi.fn(async () => {});
  window.danceLibrary = {
    getHealth: async () => health,
    notifyViewReady: notify,
    listLibraries: async () => [library],
    listVideos: async () => ({ items: [present, missing], total: 2 }),
    listFacets: async () => emptyFacets,
    countVideos: async () => ({ visible: 2, excluded: 0 }),
    excludeVideos: async () => ({ changed: 1, requested: 1 }),
    restoreVideos: async () => ({ changed: 1, requested: 1 }),
    getVideoDetails: async (id) => ({
      id,
      displayTitle: present.displayTitle,
      title: null,
      videoType: null,
      style: null,
      instructors: [],
      level: null,
      eventName: null,
      eventDate: null,
      tags: [],
      rating: null,
      favorite: false,
      notes: null,
      lessonDemos: [],
    }),
    updateVideo: async (id) => ({
      id,
      displayTitle: present.displayTitle,
      title: null,
      videoType: null,
      style: null,
      instructors: [],
      level: null,
      eventName: null,
      eventDate: null,
      tags: [],
      rating: null,
      favorite: false,
      notes: null,
      lessonDemos: [],
      undoToken: 'undo-token',
    }),
    listSuggestions: async () => [],
    dismissSuggestion: async () => {},
    bulkUpdateVideos: async (ids) => ({
      changed: ids.length,
      requested: ids.length,
      undoToken: 'undo-token',
    }),
    undoLastEdit: async () => null,
    searchCatalogValues: async () => [],
    createCatalogValue: async (_kind, name) => ({ id: name.toLowerCase(), name }),
    linkLessonDemo: async () => {},
    unlinkLessonDemo: async () => {},
    addLibraries: async () => ({ added: [library], skipped: [], scan: null }),
    removeLibrary: async () => ({ ok: true }),
    scanLibrary: async () => ({
      libraries: 1,
      discovered: 1,
      added: 0,
      updated: 0,
      unchanged: 1,
      linked: 0,
      missing: 0,
      offline: 0,
      errors: 0,
    }),
    scanAll: async () => ({
      libraries: 1,
      discovered: 1,
      added: 0,
      updated: 0,
      unchanged: 1,
      linked: 0,
      missing: 0,
      offline: 0,
      errors: 0,
    }),
    importTakeout: async () => null,
    getConsolidationReport: async () => ({
      counts: { both: 0, driveOnly: 0, googleOnly: 0, unverified: 0 },
      both: [],
      driveOnly: [],
      googleOnly: [],
      unverified: [],
    }),
    getManagedLibraryPath: async () => '/app-data/Managed Library',
    setManagedLibraryPath: async (folder) => folder,
    buildCopyDryRunPlan: async () => ({
      libraryPath: '/app-data/Managed Library',
      candidates: [],
      skips: [],
      totalBytes: 0,
      freeBytes: 1_000_000,
      hasEnoughSpace: true,
    }),
    exportCatalog: async (format) => ({
      status: 'exported',
      path: `/tmp/catalog.${format}`,
      videoCount: 2,
    }),
    onScanProgress: () => () => {},
    getPlaybackSource: async () => ({
      status: 'ready' as const,
      url: 'dl-media://location/loc-1',
      filename: 'lesson-basic.mp4',
      location: '/dance/lesson-basic.mp4',
    }),
    listBookmarks: async () => [],
    addBookmark: async (videoId, timeSeconds, label) => ({
      id: 'bookmark-1',
      videoId,
      timeSeconds,
      label,
      createdAt: '2024-01-01T00:00:00.000Z',
    }),
    updateBookmark: async (id, timeSeconds, label) => ({
      id,
      videoId: 'vid-1',
      timeSeconds,
      label,
      createdAt: '2024-01-01T00:00:00.000Z',
    }),
    deleteBookmark: async () => {},
    listPlaylists: async () => [],
    createPlaylist: async (name) => ({
      id: 'playlist-1',
      name,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    }),
    renamePlaylist: async () => {},
    deletePlaylist: async () => {},
    listPlaylistEntries: async () => [],
    addPlaylistEntries: async () => {},
    removePlaylistEntry: async () => {},
    movePlaylistEntry: async () => {},
    setPlaylistEntryLoop: async () => {},
    ...overrides,
  };
  return notify;
}

async function openEditorAfterSelection(): Promise<void> {
  await waitFor(() =>
    expect(
      screen.getAllByRole('option').some((item) => item.getAttribute('aria-selected') === 'true'),
    ).toBe(true),
  );
  fireEvent.keyDown(window, { key: 'e' });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

beforeEach(() => {
  api();
});

describe('App', () => {
  it('offers CSV and JSON export and reports a completed export', async () => {
    const exportCatalog = vi.fn(async () => ({
      status: 'exported' as const,
      path: '/tmp/dance-library.json',
      videoCount: 2,
    }));
    api({ exportCatalog });
    render(<App />);

    const csvButton = (await screen.findByRole('button', {
      name: 'Export CSV…',
    })) as HTMLButtonElement;
    expect(csvButton.disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Export JSON…' }));
    expect(exportCatalog).toHaveBeenCalledWith('json');
    expect(await screen.findByText(/Exported 2 videos to \/tmp\/dance-library.json/)).toBeTruthy();
  });

  it('clears the export notice on cancel and reports export errors', async () => {
    const exportCatalog = vi
      .fn()
      .mockResolvedValueOnce({ status: 'cancelled' as const })
      .mockRejectedValueOnce(new Error('destination is unsafe'));
    api({ exportCatalog });
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV…' }));
    await waitFor(() => expect(screen.queryByText(/Preparing CSV/)).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Export JSON…' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Export failed: destination is unsafe',
    );
  });

  it('disables export buttons while an export is busy', async () => {
    const pending =
      deferred<Awaited<ReturnType<NonNullable<typeof window.danceLibrary>['exportCatalog']>>>();
    api({ exportCatalog: () => pending.promise });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV…' }));
    expect(
      (screen.getByRole('button', { name: 'Exporting CSV…' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Export JSON…' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await act(async () => pending.resolve({ status: 'cancelled' }));
  });

  it('imports a Takeout folder, shows scan progress, and opens all report buckets', async () => {
    let progressListener:
      | ((
          progress: Parameters<
            NonNullable<typeof window.danceLibrary>['onScanProgress']
          >[0] extends (value: infer P) => void
            ? P
            : never,
        ) => void)
      | null = null;
    let finishImport:
      | ((
          value: Awaited<ReturnType<NonNullable<typeof window.danceLibrary>['importTakeout']>>,
        ) => void)
      | null = null;
    const importTakeout = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<NonNullable<typeof window.danceLibrary>['importTakeout']>>>(
          (resolve) => {
            finishImport = resolve;
          },
        ),
    );
    api({
      importTakeout,
      onScanProgress: (listener) => {
        progressListener = listener;
        return () => {};
      },
    });
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Import Takeout folder' }));
    expect(importTakeout).toHaveBeenCalledOnce();
    act(() =>
      progressListener?.({
        state: 'running',
        libraryId: 'takeout',
        libraryLabel: 'Google Takeout',
        discovered: 4,
        completed: 2,
        currentFile: 'Google dance.mp4',
        message: 'Scanning Google dance.mp4',
      }),
    );
    expect(screen.getByRole('progressbar', { name: 'Scan progress' })).toHaveProperty('value', 2);
    expect(screen.getByRole('status').textContent).toContain('Scanning Google dance.mp4');

    await act(async () => {
      finishImport?.({
        libraryId: 'takeout',
        scan: {
          libraries: 1,
          discovered: 4,
          added: 4,
          updated: 0,
          unchanged: 0,
          linked: 0,
          missing: 0,
          offline: 0,
          errors: 0,
        },
        sidecarsRead: 2,
        albumReferences: 3,
        report: consolidationReport,
      });
    });

    expect(await screen.findByRole('heading', { name: 'Consolidation report' })).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { name: 'Consolidation report' }),
      ),
    );
    for (const [name, count, titles] of [
      ['Both', '1', ['Shared lesson.mp4']],
      ['Drive only', '2', ['Drive dance.mp4', 'Second drive dance.mp4']],
      [
        'Google only',
        '3',
        ['Google dance.mp4', 'Second Google dance.mp4', 'Uncertain Google dance.mp4'],
      ],
      ['Unverified', '1', ['Unverified dance.mp4']],
    ] as const) {
      const bucket = screen.getByRole('heading', { name: `${name} ${count}` }).closest('section');
      expect(bucket).toBeTruthy();
      expect(within(bucket!).getByText(count)).toBeTruthy();
      for (const title of titles) expect(within(bucket!).getByText(title)).toBeTruthy();
    }
    expect(screen.getByText(/Albums: Lisbon Socials · Favorites/)).toBeTruthy();
    expect(screen.getByText('Copy need unknown — a drive copy is unverified.')).toBeTruthy();
    expect(screen.getByText('Copy need unknown — identity is unverified.')).toBeTruthy();
    expect(screen.queryByText('Also has an unverified drive copy.')).toBeNull();
    expect(screen.getByText(/Also has an unverified Takeout copy\./)).toBeTruthy();
    expect(screen.getByText(/Import summary: 4 files found/).textContent).toContain(
      'Import summary: 4 files found · 2 sidecars read · 3 album references · 0 errors · 0 offline',
    );
  });

  it('opens a saved consolidation report without importing', async () => {
    const importTakeout = vi.fn(async () => null);
    const getConsolidationReport = vi.fn(async () => consolidationReport);
    api({ importTakeout, getConsolidationReport });
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));

    expect(await screen.findByRole('heading', { name: 'Consolidation report' })).toBeTruthy();
    expect(getConsolidationReport).toHaveBeenCalledOnce();
    expect(importTakeout).not.toHaveBeenCalled();
    expect(screen.getByText('Google dance.mp4')).toBeTruthy();
  });

  it('describes mixed unverified sources when copy need is unknown', async () => {
    const mixedReport: ConsolidationReport = {
      ...consolidationReport,
      googleOnly: [
        {
          ...consolidationReport.googleOnly[2]!,
          unverifiedSources: ['drive', 'takeout'],
        },
      ],
      counts: { ...consolidationReport.counts, googleOnly: 1 },
    };
    api({ getConsolidationReport: async () => mixedReport });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));

    const item = (await screen.findByText('Uncertain Google dance.mp4')).closest('li');
    expect(item).toBeTruthy();
    expect(within(item!).getByText('Copy need unknown — a drive copy is unverified.')).toBeTruthy();
    expect(within(item!).getByText('Also has an unverified Takeout copy.')).toBeTruthy();
    expect(within(item!).queryByText(/drive and Takeout/)).toBeNull();
  });

  it('opens and clearly presents the read-only copy plan', async () => {
    const buildCopyDryRunPlan = vi.fn(async () => copyPlan);
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan,
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    const opener = await screen.findByRole('button', { name: 'Review copy plan' });
    fireEvent.click(opener);

    const heading = await screen.findByRole('heading', { name: 'Copy plan review' });
    expect(buildCopyDryRunPlan).toHaveBeenCalledOnce();
    expect(screen.getByText(`Plan built for: ${copyPlan.libraryPath}`)).toBeTruthy();
    expect(screen.getByLabelText('Folder path')).toHaveProperty('value', copyPlan.libraryPath);
    expect(screen.getByText('1 clip')).toBeTruthy();
    const totals = screen.getByRole('status', { name: 'Plan totals' });
    expect(totals.textContent).toContain('5.00 MiB total');
    expect(totals.closest('section')?.textContent).toContain('Free space: 512.0 MiB');
    expect(screen.getByText('Google dance.mp4')).toBeTruthy();
    expect(screen.getByText(copyPlan.candidates[0]!.sourcePath)).toBeTruthy();
    expect(screen.getByText(copyPlan.candidates[0]!.plannedDestination)).toBeTruthy();
    expect(screen.getByText('A verified durable copy already exists.')).toBeTruthy();
    expect(screen.getByText(/not ready to copy/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /copy|approve/i })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(heading));

    fireEvent.click(screen.getByRole('button', { name: 'Back to report' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Review copy plan' })),
    );
  });

  it('keeps copy-plan opening disabled throughout a pending scan', async () => {
    const scan = deferred<Awaited<ReturnType<DanceLibraryApi['scanLibrary']>>>();
    const buildCopyDryRunPlan = vi.fn(async () => copyPlan);
    api({
      scanLibrary: vi.fn(() => scan.promise),
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan,
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    const rescan = await screen.findByRole('button', { name: 'Rescan dance' });
    const rescanAll = screen.getByRole('button', { name: 'Rescan all' });
    const opener = screen.getByRole('button', { name: 'Review copy plan' });
    fireEvent.click(rescan);

    await waitFor(() => expect(opener).toHaveProperty('disabled', true));
    fireEvent.click(opener);
    expect(rescanAll).toHaveProperty('disabled', true);
    expect(buildCopyDryRunPlan).not.toHaveBeenCalled();
    scan.resolve({
      libraries: 1,
      discovered: 1,
      added: 0,
      updated: 0,
      unchanged: 1,
      linked: 0,
      missing: 0,
      offline: 0,
      errors: 0,
    });
    await waitFor(() => expect(rescan).toHaveProperty('disabled', false));
  });

  it('shows a plan-build failure on the report and stays there', async () => {
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan: async () => {
        throw new Error('Could not inspect free space');
      },
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Could not inspect free space',
    );
    expect(screen.getByRole('heading', { name: 'Consolidation report' })).toBeTruthy();
  });

  it('shows an empty copy plan as a success state', async () => {
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan: async () => ({
        ...copyPlan,
        candidates: [],
        skips: [],
        totalBytes: 0,
        freeBytes: null,
        hasEnoughSpace: false,
      }),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));

    const nothingToCopy = await screen.findByText('Nothing needs copying.');
    expect(nothingToCopy).toBeTruthy();
    expect(nothingToCopy.closest('section')?.classList.contains('report-stale')).toBe(false);
    expect(screen.getByText('No clips need copying. The plan is complete.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('promotes byte values that round up into the next unit', async () => {
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan: async () => ({
        ...copyPlan,
        totalBytes: 1_048_575,
      }),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));

    expect((await screen.findByRole('status', { name: 'Plan totals' })).textContent).toContain(
      '1.00 MiB total',
    );
  });

  it('suppresses catalog selection and edit shortcuts in the copy-plan view', async () => {
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan: async () => copyPlan,
    });
    render(<App />);
    await screen.findByRole('heading', { name: /2 videos/ });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await waitFor(() =>
      expect(
        screen
          .getAllByRole('option')
          .filter((item) => item.getAttribute('aria-selected') === 'true'),
      ).toHaveLength(1),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    await screen.findByRole('heading', { name: 'Copy plan review' });

    fireEvent.keyDown(window, { key: 'a', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'e' });
    expect(screen.queryByRole('heading', { name: /Edit selected videos/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to videos' }));
    await screen.findByRole('heading', { name: /2 videos/ });
    expect(
      screen.getAllByRole('option').filter((item) => item.getAttribute('aria-selected') === 'true'),
    ).toHaveLength(0);
  });

  it('explains unknown and insufficient free space', async () => {
    const buildCopyDryRunPlan = vi
      .fn<NonNullable<typeof window.danceLibrary>['buildCopyDryRunPlan']>()
      .mockResolvedValueOnce({ ...copyPlan, freeBytes: null, hasEnoughSpace: false })
      .mockResolvedValueOnce({ ...copyPlan, freeBytes: 1024, hasEnoughSpace: false });
    api({ getConsolidationReport: async () => consolidationReport, buildCopyDryRunPlan });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    expect(await screen.findByText('Free space: Unknown')).toBeTruthy();
    expect(screen.getByText(/Space must be checked/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Back to report' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review copy plan' }));
    expect(await screen.findByText(/requires its copy total plus 100 MiB/)).toBeTruthy();
  });

  it('keeps the current plan visible when a library path change fails', async () => {
    const setManagedLibraryPath = vi.fn(async () => {
      throw new Error('The managed library cannot overlap a Google Takeout folder.');
    });
    const buildCopyDryRunPlan = vi.fn(async () => copyPlan);
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan,
      setManagedLibraryPath,
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    const input = await screen.findByLabelText('Folder path');
    fireEvent.change(input, { target: { value: '/takeout/managed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change folder' }));

    expect((await screen.findByRole('alert')).textContent).toContain('cannot overlap');
    expect(screen.getByRole('heading', { name: 'Copy plan review' })).toBeTruthy();
    expect(screen.getByText('Google dance.mp4')).toBeTruthy();
    expect(screen.getByText(`Plan built for: ${copyPlan.libraryPath}`)).toBeTruthy();
    expect(setManagedLibraryPath).toHaveBeenCalledWith('/takeout/managed');
    expect(buildCopyDryRunPlan).toHaveBeenCalledOnce();
  });

  it('uses the resolved folder and replaces the plan after a successful path change', async () => {
    const rebuilt = { ...copyPlan, libraryPath: '/resolved/library', candidates: [] };
    const buildCopyDryRunPlan = vi
      .fn<NonNullable<typeof window.danceLibrary>['buildCopyDryRunPlan']>()
      .mockResolvedValueOnce(copyPlan)
      .mockResolvedValueOnce(rebuilt);
    const setManagedLibraryPath = vi.fn(async () => rebuilt.libraryPath);
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan,
      setManagedLibraryPath,
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    const input = await screen.findByLabelText('Folder path');
    fireEvent.change(input, { target: { value: '/requested/library' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => expect(input).toHaveProperty('value', rebuilt.libraryPath));
    expect(screen.getByText(`Plan built for: ${rebuilt.libraryPath}`)).toBeTruthy();
    expect(screen.getByText('No clips need copying. The plan is complete.')).toBeTruthy();
    expect(setManagedLibraryPath).toHaveBeenCalledWith('/requested/library');
    expect(buildCopyDryRunPlan).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Change folder' })),
    );
  });

  it('keeps the old plan but marks it outdated when rebuilding after a saved path fails', async () => {
    const buildCopyDryRunPlan = vi
      .fn<NonNullable<typeof window.danceLibrary>['buildCopyDryRunPlan']>()
      .mockResolvedValueOnce(copyPlan)
      .mockRejectedValueOnce(new Error('Free-space lookup failed'));
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan,
      setManagedLibraryPath: async () => '/resolved/new-library',
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    const input = await screen.findByLabelText('Folder path');
    fireEvent.change(input, { target: { value: '/requested/new-library' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change folder' }));

    expect((await screen.findByRole('alert')).textContent).toContain('Free-space lookup failed');
    expect(input).toHaveProperty('value', '/resolved/new-library');
    expect(screen.getByText(`Plan built for: ${copyPlan.libraryPath}`)).toBeTruthy();
    expect(screen.getByText(/This plan may be out of date/)).toBeTruthy();
    expect(screen.getByText('Google dance.mp4')).toBeTruthy();
  });

  it('ignores an older plan response that arrives after a newer rebuild', async () => {
    const older = deferred<CopyDryRunPlan>();
    const newer = { ...copyPlan, libraryPath: '/newest', candidates: [] };
    const buildCopyDryRunPlan = vi
      .fn<NonNullable<typeof window.danceLibrary>['buildCopyDryRunPlan']>()
      .mockResolvedValueOnce(copyPlan)
      .mockImplementationOnce(() => older.promise)
      .mockResolvedValueOnce(newer);
    api({ getConsolidationReport: async () => consolidationReport, buildCopyDryRunPlan });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    await screen.findByRole('heading', { name: 'Copy plan review' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove dance' }));
    const rebuild = await screen.findByRole('button', { name: 'Rebuild plan' });
    fireEvent.click(rebuild);
    fireEvent.click(rebuild);
    await screen.findByText(`Plan built for: ${newer.libraryPath}`);
    older.resolve({ ...copyPlan, libraryPath: '/older' });

    await act(async () => older.promise);
    expect(screen.queryByText('Plan built for: /older')).toBeNull();
    expect(screen.getByText(`Plan built for: ${newer.libraryPath}`)).toBeTruthy();
  });

  it('ignores an in-flight rebuild when a scan starts and finishes first', async () => {
    const build = deferred<CopyDryRunPlan>();
    const scan = deferred<Awaited<ReturnType<DanceLibraryApi['scanLibrary']>>>();
    const buildCopyDryRunPlan = vi
      .fn<NonNullable<typeof window.danceLibrary>['buildCopyDryRunPlan']>()
      .mockResolvedValueOnce(copyPlan)
      .mockImplementationOnce(() => build.promise);
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan,
      scanLibrary: () => scan.promise,
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    await screen.findByRole('heading', { name: 'Copy plan review' });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove dance' }));
    const rebuild = await screen.findByRole('button', { name: 'Rebuild plan' });
    fireEvent.click(rebuild);
    fireEvent.click(screen.getByRole('button', { name: 'Rescan dance' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Change folder' })).toHaveProperty(
        'disabled',
        true,
      );
      expect(rebuild).toHaveProperty('disabled', true);
    });
    scan.resolve({
      libraries: 1,
      discovered: 1,
      added: 0,
      updated: 0,
      unchanged: 1,
      linked: 0,
      missing: 0,
      offline: 0,
      errors: 0,
    });
    await waitFor(() => expect(rebuild).toHaveProperty('disabled', false));
    build.resolve({ ...copyPlan, libraryPath: '/mid-scan-plan' });
    await act(async () => build.promise);

    expect(screen.queryByText('Plan built for: /mid-scan-plan')).toBeNull();
    expect(screen.getByText(/This plan may be out of date/)).toBeTruthy();
  });

  it('keeps a plan stale when a scan starts during a pending folder change', async () => {
    const pathChange = deferred<string>();
    const scan = deferred<Awaited<ReturnType<DanceLibraryApi['scanLibrary']>>>();
    const build = deferred<CopyDryRunPlan>();
    const buildCopyDryRunPlan = vi
      .fn<NonNullable<typeof window.danceLibrary>['buildCopyDryRunPlan']>()
      .mockResolvedValueOnce(copyPlan)
      .mockImplementationOnce(() => build.promise);
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan,
      setManagedLibraryPath: () => pathChange.promise,
      scanLibrary: () => scan.promise,
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    const input = await screen.findByLabelText('Folder path');
    fireEvent.change(input, { target: { value: '/new/library' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change folder' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rescan dance' }));
    pathChange.resolve('/new/library');
    await act(async () => pathChange.promise);
    scan.resolve({
      libraries: 1,
      discovered: 1,
      added: 0,
      updated: 0,
      unchanged: 1,
      linked: 0,
      missing: 0,
      offline: 0,
      errors: 0,
    });
    await act(async () => scan.promise);

    expect(buildCopyDryRunPlan).toHaveBeenCalledOnce();
    build.resolve({ ...copyPlan, libraryPath: '/stale-folder-change' });
    await act(async () => build.promise);
    expect(screen.getByText(/This plan may be out of date/)).toBeTruthy();
    expect(screen.getByText(`Plan built for: ${copyPlan.libraryPath}`)).toBeTruthy();
    expect(screen.queryByText('Plan built for: /stale-folder-change')).toBeNull();
  });

  it('marks the copy plan stale when an import finishes there', async () => {
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan: async () => copyPlan,
      importTakeout: async () => takeoutResult,
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    await screen.findByRole('heading', { name: 'Copy plan review' });
    fireEvent.click(screen.getByRole('button', { name: 'Import Takeout folder' }));

    expect(await screen.findByText(/This plan may be out of date/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to report' }));
    expect(screen.queryByText('Report data may be out of date.')).toBeNull();
  });

  it('clears a rebuild error when another library task starts', async () => {
    const scan = deferred<Awaited<ReturnType<DanceLibraryApi['scanLibrary']>>>();
    const buildCopyDryRunPlan = vi
      .fn<NonNullable<typeof window.danceLibrary>['buildCopyDryRunPlan']>()
      .mockResolvedValueOnce(copyPlan)
      .mockRejectedValueOnce(new Error('Plan rebuild failed'));
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan,
      scanLibrary: () => scan.promise,
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove dance' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rebuild plan' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Plan rebuild failed');

    fireEvent.click(screen.getByRole('button', { name: 'Rescan dance' }));
    await waitFor(() => expect(screen.queryByText('Plan rebuild failed')).toBeNull());
    scan.resolve({} as Awaited<ReturnType<DanceLibraryApi['scanLibrary']>>);
    await act(async () => scan.promise);
  });

  it('ignores an older rebuild failure after a newer rebuild succeeds', async () => {
    const older = deferred<CopyDryRunPlan>();
    const newer = { ...copyPlan, libraryPath: '/newest', candidates: [] };
    const buildCopyDryRunPlan = vi
      .fn<NonNullable<typeof window.danceLibrary>['buildCopyDryRunPlan']>()
      .mockResolvedValueOnce(copyPlan)
      .mockImplementationOnce(() => older.promise)
      .mockResolvedValueOnce(newer);
    api({ getConsolidationReport: async () => consolidationReport, buildCopyDryRunPlan });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    await screen.findByRole('heading', { name: 'Copy plan review' });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove dance' }));
    const rebuild = await screen.findByRole('button', { name: 'Rebuild plan' });
    fireEvent.click(rebuild);
    fireEvent.click(rebuild);
    await screen.findByText(`Plan built for: ${newer.libraryPath}`);
    older.reject(new Error('Superseded free-space failure'));
    await act(async () => {
      try {
        await older.promise;
      } catch {
        // The rejected API call is intentionally superseded by the newer plan.
      }
    });

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Superseded free-space failure')).toBeNull();
    expect(screen.getByText(`Plan built for: ${newer.libraryPath}`)).toBeTruthy();
  });

  it('marks the plan and report stale after removing a folder from the plan view', async () => {
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan: async () => copyPlan,
      removeLibrary: async () => ({ ok: true }),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove dance' }));

    expect(await screen.findByText(/This plan may be out of date/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to report' }));
    expect(await screen.findByText('Report data may be out of date.')).toBeTruthy();
  });

  it('marks the plan and report stale after adding a folder from the plan view', async () => {
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan: async () => copyPlan,
      addLibraries: async () => ({ added: [library], skipped: [], scan: null }),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    await screen.findByRole('heading', { name: 'Copy plan review' });
    fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));

    expect(await screen.findByText(/This plan may be out of date/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to report' }));
    expect(await screen.findByText('Report data may be out of date.')).toBeTruthy();
  });

  it('shows report import failures and progress, then allows a second import', async () => {
    let progressListener:
      | ((
          progress: Parameters<
            NonNullable<typeof window.danceLibrary>['onScanProgress']
          >[0] extends (value: infer P) => void
            ? P
            : never,
        ) => void)
      | null = null;
    const importTakeout = vi
      .fn<NonNullable<typeof window.danceLibrary>['importTakeout']>()
      .mockRejectedValueOnce(new Error('Takeout is already a drive library'))
      .mockResolvedValueOnce({
        libraryId: 'takeout',
        scan: {
          libraries: 1,
          discovered: 7,
          added: 0,
          updated: 0,
          unchanged: 7,
          linked: 0,
          missing: 0,
          offline: 1,
          errors: 2,
        },
        sidecarsRead: 5,
        albumReferences: 4,
        report: consolidationReport,
      });
    api({
      importTakeout,
      getConsolidationReport: async () => consolidationReport,
      onScanProgress: (listener) => {
        progressListener = listener;
        return () => {};
      },
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    await screen.findByRole('heading', { name: 'Consolidation report' });

    fireEvent.click(screen.getByRole('button', { name: 'Import Takeout folder' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Takeout is already a drive library',
    );
    act(() =>
      progressListener?.({
        state: 'running',
        libraryId: 'takeout',
        libraryLabel: 'Takeout',
        discovered: 8,
        completed: 3,
        currentFile: 'clip.mp4',
        message: 'Scanning clip.mp4',
      }),
    );
    expect(screen.getByRole('progressbar', { name: 'Scan progress' })).toHaveProperty('value', 3);

    fireEvent.click(screen.getByRole('button', { name: 'Import Takeout folder' }));
    expect((await screen.findByText(/Import summary: 7 files found/)).getAttribute('role')).toBe(
      'alert',
    );
    expect(screen.getByText(/2 errors · 1 offline/)).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { name: 'Consolidation report' }),
      ),
    );
    expect(importTakeout).toHaveBeenCalledTimes(2);
  });

  it('keeps catalog shortcuts inactive while the report is open', async () => {
    const getVideoDetails = vi.fn(async (id: string) => apiDetails(id));
    const updateVideo = vi.fn(async (id: string) => ({
      ...(await apiDetails(id)),
      undoToken: 'x',
    }));
    api({ getVideoDetails, updateVideo, getConsolidationReport: async () => consolidationReport });
    render(<App />);
    const option = (await screen.findAllByRole('option'))[0]!;
    fireEvent.click(option);
    fireEvent.click(screen.getByRole('button', { name: 'Open consolidation report' }));
    await screen.findByRole('heading', { name: 'Consolidation report' });

    for (const key of ['ArrowDown', 'f', 'e', 'p']) fireEvent.keyDown(window, { key });
    expect(getVideoDetails).not.toHaveBeenCalled();
    expect(updateVideo).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('refreshes an open report after a task', async () => {
    const refreshed = {
      ...consolidationReport,
      counts: { ...consolidationReport.counts, both: 0 },
      both: [],
    };
    const getConsolidationReport = vi
      .fn()
      .mockResolvedValueOnce(consolidationReport)
      .mockResolvedValueOnce(refreshed);
    api({ getConsolidationReport });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    await screen.findByRole('heading', { name: 'Both 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Rescan all' }));
    expect(await screen.findByRole('heading', { name: 'Both 0' })).toBeTruthy();
    expect(getConsolidationReport).toHaveBeenCalledTimes(2);
  });

  it('clears an old import summary after a failed import and after another successful task', async () => {
    const result = {
      libraryId: 'takeout',
      scan: {
        libraries: 1,
        discovered: 2,
        added: 2,
        updated: 0,
        unchanged: 0,
        linked: 0,
        missing: 0,
        offline: 1,
        errors: 0,
      },
      sidecarsRead: 1,
      albumReferences: 1,
      report: consolidationReport,
    };
    const importTakeout = vi
      .fn<NonNullable<typeof window.danceLibrary>['importTakeout']>()
      .mockResolvedValueOnce(result)
      .mockRejectedValueOnce(new Error('Not a Takeout folder'))
      .mockResolvedValueOnce(result)
      .mockResolvedValueOnce(null);
    api({ importTakeout, getConsolidationReport: async () => consolidationReport });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Import Takeout folder' }));
    await screen.findByText(/Import summary: 2 files found/);
    fireEvent.click(screen.getByRole('button', { name: 'Import Takeout folder' }));
    await screen.findByText(/Not a Takeout folder/);
    expect(screen.queryByText(/Import summary:/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Import Takeout folder' }));
    await screen.findByText(/Import summary: 2 files found/);
    fireEvent.click(screen.getByRole('button', { name: 'Import Takeout folder' }));
    await waitFor(() => expect(importTakeout).toHaveBeenCalledTimes(4));
    expect(screen.getByText(/Import summary: 2 files found/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Rescan all' }));
    await waitFor(() => expect(screen.queryByText(/Import summary:/)).toBeNull());
  });

  it('keeps the editor focused when an import finishes and offers the report afterward', async () => {
    let finishImport!: (value: Awaited<ReturnType<DanceLibraryApi['importTakeout']>>) => void;
    const importTakeout = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<DanceLibraryApi['importTakeout']>>>((resolve) => {
          finishImport = resolve;
        }),
    );
    const getConsolidationReport = vi.fn(async () => consolidationReport);
    api({ importTakeout, getConsolidationReport });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Import Takeout folder' }));
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    const title = await screen.findByRole('textbox', { name: 'Title' });
    title.focus();
    fireEvent.change(title, { target: { value: 'Unsaved title' } });
    await act(async () =>
      finishImport({
        libraryId: 'takeout',
        scan: {
          libraries: 1,
          discovered: 1,
          added: 1,
          updated: 0,
          unchanged: 0,
          linked: 0,
          missing: 0,
          offline: 0,
          errors: 0,
        },
        sidecarsRead: 0,
        albumReferences: 0,
        report: consolidationReport,
      }),
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Consolidation report' })).toBeNull();
    expect(document.activeElement).toBe(title);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Open report' }).disabled).toBe(
      true,
    );
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Open consolidation report' }).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const openReport = screen.getByRole('button', { name: 'Open report' });
    await waitFor(() => expect(document.activeElement).toBe(openReport));
    fireEvent.click(openReport);
    expect(await screen.findByText('Google dance.mp4')).toBeTruthy();
    expect(getConsolidationReport).toHaveBeenCalledOnce();
  });

  it('keeps an incomplete deferred import visible after a cancelled add', async () => {
    let finishImport!: (value: TakeoutImportResult) => void;
    api({
      importTakeout: () => new Promise((resolve) => (finishImport = resolve)),
      addLibraries: async () => ({ added: [], skipped: [], scan: null }),
      getConsolidationReport: async () => consolidationReport,
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Import Takeout folder' }));
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    await act(async () =>
      finishImport({
        ...takeoutResult,
        scan: { ...takeoutResult.scan, errors: 2, offline: 1 },
      }),
    );
    expect(screen.getByText(/2 errors and 1 offline folders/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
    const open = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Open consolidation report',
    });
    await waitFor(() => expect(open.disabled).toBe(false));
    expect(screen.getByText(/2 errors and 1 offline folders/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open report' })).toBeTruthy();
    fireEvent.click(open);
    expect(await screen.findByText(/Import summary:/)).toBeTruthy();
    expect(screen.getByText(/2 errors · 1 offline/)).toBeTruthy();
  });

  it('keeps an incomplete deferred import visible when add skips a folder', async () => {
    let finishImport!: (value: TakeoutImportResult) => void;
    api({
      importTakeout: () => new Promise((resolve) => (finishImport = resolve)),
      addLibraries: async () => ({
        added: [],
        skipped: [{ path: '/dance', message: 'That folder is already in the library.' }],
        scan: null,
      }),
      getConsolidationReport: async () => consolidationReport,
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Import Takeout folder' }));
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    await act(async () =>
      finishImport({
        ...takeoutResult,
        scan: { ...takeoutResult.scan, errors: 2, offline: 1 },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));

    expect(await screen.findByText(/2 errors and 1 offline folders/)).toBeTruthy();
    expect(await screen.findByText(/That folder is already in the library/)).toBeTruthy();
    const openReport = screen.getByRole('button', { name: 'Open report' });
    fireEvent.click(openReport);
    expect(await screen.findByText(/Import summary:/)).toBeTruthy();
    expect(screen.getByText(/2 errors · 1 offline/)).toBeTruthy();
  });

  it('disables the deferred Open report action while another task is busy', async () => {
    let finishImport!: (value: TakeoutImportResult) => void;
    const add = deferred<Awaited<ReturnType<DanceLibraryApi['addLibraries']>>>();
    api({
      importTakeout: () => new Promise((resolve) => (finishImport = resolve)),
      addLibraries: () => add.promise,
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Import Takeout folder' }));
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    await act(async () => finishImport(takeoutResult));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const openReport = screen.getByRole<HTMLButtonElement>('button', { name: 'Open report' });
    await waitFor(() => expect(openReport.disabled).toBe(false));

    fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
    await waitFor(() => expect(openReport.disabled).toBe(true));
    add.resolve({ added: [], skipped: [], scan: null });
    await act(async () => add.promise);
  });

  it('keeps a successful import report fresh when the catalog reload fails', async () => {
    const listVideos = vi
      .fn<NonNullable<typeof window.danceLibrary>['listVideos']>()
      .mockResolvedValueOnce({ items: [present, missing], total: 2 })
      .mockRejectedValueOnce(new Error('Catalog reload failed'));
    api({ listVideos, importTakeout: async () => takeoutResult });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Import Takeout folder' }));

    expect(await screen.findByText(/Import summary: 1 files found/)).toBeTruthy();
    expect((await screen.findByRole('alert')).textContent).toContain('Catalog reload failed');
    expect(screen.queryByText('Report data may be out of date.')).toBeNull();
  });

  it('refetches a deferred import report after saving an edit', async () => {
    let finishImport!: (value: TakeoutImportResult) => void;
    const refreshed = {
      ...consolidationReport,
      googleOnly: [{ ...consolidationReport.googleOnly[0]!, title: 'Edited report title' }],
      counts: { ...consolidationReport.counts, googleOnly: 1 },
    };
    const getConsolidationReport = vi.fn(async () => refreshed);
    api({
      importTakeout: () => new Promise((resolve) => (finishImport = resolve)),
      getConsolidationReport,
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Import Takeout folder' }));
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    const title = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Edited' } });
    await act(async () => finishImport(takeoutResult));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const openReport = await screen.findByRole('button', { name: 'Open report' });
    await waitFor(() => expect(openReport.hasAttribute('disabled')).toBe(false));
    fireEvent.click(openReport);
    expect(await screen.findByText('Edited report title')).toBeTruthy();
    expect(getConsolidationReport).toHaveBeenCalledOnce();
  });

  it('clears a deferred report action after exclusion and from a later unrelated notice', async () => {
    let finishImport!: (value: TakeoutImportResult) => void;
    api({
      importTakeout: () => new Promise((resolve) => (finishImport = resolve)),
      addLibraries: async () => ({
        added: [],
        skipped: [{ path: '/dance', message: 'Already added.' }],
        scan: null,
      }),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Import Takeout folder' }));
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    await act(async () => finishImport(takeoutResult));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove from library (1)' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open report' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
    await screen.findByText(/Already added/);
    expect(screen.queryByRole('button', { name: 'Open report' })).toBeNull();
  });

  it('restores shortcuts after returning to the catalog and hides report selection from playlists', async () => {
    api({
      getConsolidationReport: async () => consolidationReport,
      listPlaylists: async () => [
        { id: 'playlist-1', name: 'Practice', createdAt: 'x', updatedAt: 'x' },
      ],
    });
    render(<App />);
    const playlistPicker = await screen.findByRole('combobox', { name: /Playlist/ });
    await waitFor(() =>
      expect(within(playlistPicker).getByRole('option', { name: 'Practice' })).toBeTruthy(),
    );
    fireEvent.change(playlistPicker, {
      target: { value: 'playlist-1' },
    });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select lesson-basic.mp4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open consolidation report' }));
    await screen.findByRole('heading', { name: 'Consolidation report' });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add selection' }).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Back to videos' }));
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await waitFor(() =>
      expect(
        screen.getAllByRole('option').some((item) => item.getAttribute('aria-selected') === 'true'),
      ).toBe(true),
    );
  });

  it('marks a report stale after a failed refresh', async () => {
    const getConsolidationReport = vi
      .fn()
      .mockResolvedValueOnce(consolidationReport)
      .mockRejectedValueOnce(new Error('Report refresh stopped'))
      .mockResolvedValueOnce(consolidationReport);
    api({
      getConsolidationReport,
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    await screen.findByRole('heading', { name: 'Consolidation report' });
    fireEvent.click(screen.getByRole('button', { name: 'Rescan all' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Report refresh stopped');
    expect(screen.getByRole('status').textContent).toContain('Report data may be out of date');
    fireEvent.click(screen.getByRole('button', { name: 'Open consolidation report' }));
    await waitFor(() => expect(screen.queryByText('Report data may be out of date.')).toBeNull());
    expect(getConsolidationReport).toHaveBeenCalledTimes(3);
  });

  it('shows the existing report as stale while re-opening it', async () => {
    const refresh = deferred<ConsolidationReport>();
    const getConsolidationReport = vi
      .fn<NonNullable<typeof window.danceLibrary>['getConsolidationReport']>()
      .mockResolvedValueOnce(consolidationReport)
      .mockImplementationOnce(() => refresh.promise);
    api({ getConsolidationReport });
    render(<App />);
    const open = await screen.findByRole('button', { name: 'Open consolidation report' });
    fireEvent.click(open);
    await screen.findByRole('heading', { name: 'Consolidation report' });

    fireEvent.click(open);
    expect(screen.getByText('Report data may be out of date.')).toBeTruthy();
    expect(open).toHaveProperty('disabled', true);
    refresh.resolve(consolidationReport);
    await act(async () => refresh.promise);
    await waitFor(() => expect(screen.queryByText('Report data may be out of date.')).toBeNull());
  });

  it('moves focus into the report and returns it to the opening button', async () => {
    api({ getConsolidationReport: async () => consolidationReport });
    render(<App />);
    const open = await screen.findByRole('button', { name: 'Open consolidation report' });
    open.focus();
    fireEvent.click(open);
    const heading = await screen.findByRole('heading', { name: 'Consolidation report' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    const reopen = screen.getByRole('button', { name: 'Open consolidation report' });
    reopen.focus();
    fireEvent.click(reopen);
    await waitFor(() => expect(document.activeElement).toBe(heading));
    fireEvent.click(screen.getByRole('button', { name: 'Back to videos' }));
    await waitFor(() => expect(document.activeElement).toBe(open));
  });

  it('keeps focus on a playlist entry when its player closes over an open report', async () => {
    const entry = {
      id: 'entry-1',
      playlistId: 'playlist-1',
      position: 0,
      videoId: 'vid-1',
      loopA: null,
      loopB: null,
      speed: null,
      title: 'Playlist lesson',
      available: 1,
    };
    api({
      getConsolidationReport: async () => consolidationReport,
      listPlaylists: async () => [
        { id: 'playlist-1', name: 'Practice', createdAt: 'x', updatedAt: 'x' },
      ],
      listPlaylistEntries: async () => [entry],
    });
    render(<App />);
    fireEvent.change(await screen.findByRole('combobox', { name: /Playlist/ }), {
      target: { value: 'playlist-1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open consolidation report' }));
    const heading = await screen.findByRole('heading', { name: 'Consolidation report' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    const opener = await screen.findByRole('button', { name: 'Playlist lesson' });
    opener.focus();
    fireEvent.click(opener);
    await screen.findByRole('dialog', { name: 'Practice Playlist lesson' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('keeps focus on a playlist entry when its player closes over the copy plan', async () => {
    const entry = {
      id: 'entry-1',
      playlistId: 'playlist-1',
      position: 0,
      videoId: 'vid-1',
      loopA: null,
      loopB: null,
      speed: null,
      title: 'Playlist lesson',
      available: 1,
    };
    api({
      getConsolidationReport: async () => consolidationReport,
      buildCopyDryRunPlan: async () => copyPlan,
      listPlaylists: async () => [
        { id: 'playlist-1', name: 'Practice', createdAt: 'x', updatedAt: 'x' },
      ],
      listPlaylistEntries: async () => [entry],
    });
    render(<App />);
    fireEvent.change(await screen.findByRole('combobox', { name: /Playlist/ }), {
      target: { value: 'playlist-1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open consolidation report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review copy plan' }));
    const heading = await screen.findByRole('heading', { name: 'Copy plan review' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    const opener = await screen.findByRole('button', { name: 'Playlist lesson' });
    opener.focus();
    fireEvent.click(opener);
    await screen.findByRole('dialog', { name: 'Practice Playlist lesson' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('focuses a newly opened import report after playback finishes', async () => {
    let finishImport!: (value: TakeoutImportResult) => void;
    api({ importTakeout: () => new Promise((resolve) => (finishImport = resolve)) });
    render(<App />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select lesson-basic.mp4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    await screen.findByRole('dialog', { name: 'Practice lesson-basic.mp4' });
    fireEvent.click(screen.getByRole('button', { name: 'Import Takeout folder' }));
    await act(async () => finishImport(takeoutResult));
    const heading = await screen.findByRole('heading', { name: 'Consolidation report' });
    expect(document.activeElement).not.toBe(heading);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('returns focus to the catalog heading when the report opener is disabled', async () => {
    let finishScan!: () => void;
    api({
      getConsolidationReport: async () => consolidationReport,
      scanAll: () => new Promise((resolve) => (finishScan = () => resolve({} as never))),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    await screen.findByRole('heading', { name: 'Consolidation report' });
    fireEvent.click(screen.getByRole('button', { name: 'Rescan all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to videos' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: /videos$/i })),
    );
    await act(async () => finishScan());
  });

  it('refreshes the report after undo and after library removal', async () => {
    const refreshed = {
      ...consolidationReport,
      counts: { ...consolidationReport.counts, both: 0 },
      both: [],
    };
    const getConsolidationReport = vi
      .fn()
      .mockResolvedValueOnce(consolidationReport)
      .mockResolvedValueOnce(refreshed)
      .mockResolvedValueOnce(consolidationReport);
    api({
      getConsolidationReport,
      undoLastEdit: async () => ({
        status: 'undone',
        restored: 1,
        skipped: 0,
        conflicts: 0,
        canUndo: false,
      }),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    await screen.findByRole('heading', { name: 'Both 1' });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(await screen.findByRole('heading', { name: 'Both 0' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove dance' }));
    expect(await screen.findByRole('heading', { name: 'Both 1' })).toBeTruthy();
    expect(getConsolidationReport).toHaveBeenCalledTimes(3);
  });

  it('keeps a completed undo result when its report refresh fails', async () => {
    const getConsolidationReport = vi
      .fn()
      .mockResolvedValueOnce(consolidationReport)
      .mockRejectedValueOnce(new Error('Undo report refresh failed'));
    const undoLastEdit = vi.fn(async () => ({
      status: 'undone' as const,
      restored: 1,
      skipped: 0,
      conflicts: 0,
      canUndo: false,
    }));
    api({ getConsolidationReport, undoLastEdit });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    await screen.findByRole('heading', { name: 'Consolidation report' });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    await waitFor(() => expect(screen.getByText(/Undid edit to 1 video/)).toBeTruthy());
    expect(screen.getByText('Report data may be out of date.')).toBeTruthy();
    expect((await screen.findByRole('alert')).textContent).toContain('Undo report refresh failed');
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(undoLastEdit).toHaveBeenCalledTimes(2);
  });

  it('handles report load failure, import cancel, busy buttons, and empty buckets', async () => {
    let finishImport!: (value: null) => void;
    const importTakeout = vi.fn(() => new Promise<null>((resolve) => (finishImport = resolve)));
    const emptyReport = {
      counts: { both: 0, driveOnly: 0, googleOnly: 0, unverified: 0 },
      both: [],
      driveOnly: [],
      googleOnly: [],
      unverified: [],
    };
    const getConsolidationReport = vi
      .fn()
      .mockRejectedValueOnce(new Error('Report unavailable'))
      .mockResolvedValue(emptyReport);
    api({ importTakeout, getConsolidationReport });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open consolidation report' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Report unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Open consolidation report' }));
    await screen.findByRole('heading', { name: 'Consolidation report' });
    expect(screen.getAllByText('No items.')).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'Import Takeout folder' }));
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Import Takeout folder' }).disabled,
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Open consolidation report' }).disabled,
    ).toBe(true);
    await act(async () => finishImport(null));
    expect(screen.getByRole('heading', { name: 'Consolidation report' })).toBeTruthy();
  });

  it('reloads a saved playlist loop after close and preserves navigation during the save', async () => {
    let entries: PlaylistEntry[] = [
      {
        id: 'entry-1',
        playlistId: 'playlist-1',
        position: 0,
        videoId: 'vid-1',
        loopA: null,
        loopB: null,
        speed: null,
        title: 'lesson-basic.mp4',
        available: 1,
      },
      {
        id: 'entry-2',
        playlistId: 'playlist-1',
        position: 1,
        videoId: 'vid-2',
        loopA: null,
        loopB: null,
        speed: null,
        title: 'social.mov',
        available: 1,
      },
    ];
    const pendingSave = deferred<void>();
    const setPlaylistEntryLoop = vi.fn(async (id, loopA, loopB, speed) => {
      await pendingSave.promise;
      entries = entries.map((entry) =>
        entry.id === id ? { ...entry, loopA, loopB, speed } : entry,
      );
    });
    api({
      listPlaylists: async () => [
        {
          id: 'playlist-1',
          name: 'Practice',
          createdAt: 'x',
          updatedAt: 'x',
        },
      ],
      listPlaylistEntries: async () => entries,
      setPlaylistEntryLoop,
    });
    render(<App />);
    await screen.findByRole('option', { name: 'Practice' });
    fireEvent.change(await screen.findByRole('combobox', { name: /Playlist/ }), {
      target: { value: 'playlist-1' },
    });
    const playlists = screen.getByRole('region', { name: 'Practice playlists' });
    fireEvent.click(
      await within(playlists).findByRole(
        'button',
        { name: 'lesson-basic.mp4' },
        { timeout: 5_000 },
      ),
    );
    const media = await waitFor(() => {
      const element = screen.getByRole('dialog').querySelector<HTMLVideoElement>('video');
      if (!element) throw new Error('video not ready');
      return element;
    });
    media.currentTime = 2;
    fireEvent.click(screen.getByRole('button', { name: 'Set A' }));
    media.currentTime = 4;
    fireEvent.click(screen.getByRole('button', { name: 'Set B' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save loop to this entry' }));
    await waitFor(() => expect(setPlaylistEntryLoop).toHaveBeenCalledWith('entry-1', 2, 4, 1));
    fireEvent.keyDown(window, { key: 'n' });
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Practice social.mov');
    await act(async () => {
      pendingSave.resolve();
      await pendingSave.promise;
    });
    expect(entries[0]).toMatchObject({ loopA: 2, loopB: 4 });
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Practice social.mov');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(within(playlists).getByRole('button', { name: 'lesson-basic.mp4' }));
    expect(
      (await screen.findByRole('button', { name: 'Clear entry loop' })).hasAttribute('disabled'),
    ).toBe(false);
    expect(screen.getByText(/A 2.00s.*B 4.00s/)).toBeTruthy();
  });

  it('keeps repeated ArrowDown navigation and does not hijack Enter on a button', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', repeat: true });
    const selected = screen
      .getAllByRole('option')
      .filter((option) => option.getAttribute('aria-selected') === 'true');
    expect(selected).toHaveLength(1);
    expect(selected[0]?.textContent).toContain('gone.mp4');
    const grid = screen.getByRole('button', { name: 'Grid' });
    grid.focus();
    fireEvent.keyDown(grid, { key: 'Enter' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the player from the focused list with Enter and restores focus on Escape', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    const options = screen.getAllByRole('option');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select lesson-basic.mp4' }));
    let first = options[0]!;
    await waitFor(() => {
      first = screen.getAllByRole('option').find((option) => option.hasAttribute('aria-selected'))!;
      expect(first.getAttribute('aria-selected')).toBe('true');
    });
    first.focus();
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByRole('dialog', { name: 'Practice lesson-basic.mp4' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(first));
  });

  it('restores focus to a playlist opener even when another library video is selected', async () => {
    const entry: PlaylistEntry = {
      id: 'entry-1',
      playlistId: 'playlist-1',
      position: 0,
      videoId: 'vid-1',
      loopA: null,
      loopB: null,
      speed: null,
      title: 'Playlist lesson',
      available: 1,
    };
    api({
      listPlaylists: async () => [
        { id: 'playlist-1', name: 'Practice', createdAt: 'x', updatedAt: 'x' },
      ],
      listPlaylistEntries: async () => [entry],
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select gone.mp4' }));
    fireEvent.change(await screen.findByRole('combobox', { name: /Playlist/ }), {
      target: { value: 'playlist-1' },
    });
    const opener = await screen.findByRole('button', { name: 'Playlist lesson' });
    opener.focus();
    fireEvent.click(opener);
    expect(await screen.findByRole('dialog', { name: 'Practice Playlist lesson' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('shows the catalog and technical metadata', async () => {
    const notify = api();
    render(<App />);
    expect(screen.getAllByText(/checking the runtime/i).length).toBeGreaterThan(0);
    expect(await screen.findByRole('heading', { name: 'lesson-basic.mp4' })).toBeTruthy();
    expect(screen.getByText(formatVideoMeta(present))).toBeTruthy();
    expect(screen.getByText('2 copies')).toBeTruthy();
    expect(screen.getByText('Online · /dance/lesson-basic-copy.mp4')).toBeTruthy();
    expect(screen.getByText(/Missing/)).toBeTruthy();
    expect(
      screen.getByRole('img', { name: /lesson-basic\.mp4 thumbnail/ }).getAttribute('src'),
    ).toMatch(/^dance-thumb:/);
    expect(screen.getByText(/never moves, modifies, or deletes/i)).toBeTruthy();
    expect(screen.getByText('Database schema 2 · ffprobe n7.1')).toBeTruthy();
    await waitFor(() => expect(notify).toHaveBeenCalled());
  });

  it('switches between grid and list', async () => {
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'lesson-basic.mp4' })).toBeTruthy();
    const list = screen.getByRole('button', { name: 'List' });
    fireEvent.click(list);
    expect(list.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Grid' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('adds a folder and shows a skip message', async () => {
    const addLibraries = vi.fn(async () => ({
      added: [],
      skipped: [{ path: '/dance', message: 'That folder is already in the library.' }],
      scan: null,
    }));
    api({ addLibraries });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
    expect(await screen.findByText(/already in the library/)).toBeTruthy();
    expect(addLibraries).toHaveBeenCalledOnce();
  });

  it('removes the selected videos from the catalog', async () => {
    const excludeVideos = vi.fn(async () => ({ changed: 2, requested: 2 }));
    api({ excludeVideos });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select lesson-basic.mp4' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select gone.mp4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove from library (2)' }));
    await waitFor(() => expect(excludeVideos).toHaveBeenCalledWith(['vid-1', 'vid-2']));
  });

  it('opens the editor in StrictMode and completes a keyboard save', async () => {
    const updateVideo = vi.fn(async (id) => ({
      id,
      displayTitle: 'My lesson',
      title: 'My lesson',
      videoType: 'lesson' as const,
      style: null,
      instructors: [],
      level: null,
      eventName: null,
      eventDate: '2024-03-10',
      tags: [],
      rating: 4,
      favorite: false,
      notes: null,
      lessonDemos: [],
      undoToken: 'strict-save',
    }));
    api({ updateVideo });
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    const title = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'My lesson' } });
    fireEvent.keyDown(title.closest('aside')!, { key: 's', ctrlKey: true });
    await waitFor(() => expect(updateVideo).toHaveBeenCalledWith('vid-1', { title: 'My lesson' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('status').textContent).toContain('Saved 1 video');
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it('undoes from the save status, refreshes, and announces the result', async () => {
    const undoLastEdit = vi.fn(async () => ({
      status: 'undone' as const,
      restored: 1,
      skipped: 0,
      conflicts: 0,
      canUndo: true,
      undoToken: 'older-save',
      undoDescription: 'edit to B',
    }));
    const listVideos = vi.fn(async () => ({ items: [present, missing], total: 2 }));
    api({ undoLastEdit, listVideos });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    const title = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Edited' } });
    fireEvent.keyDown(title.closest('aside')!, { key: 's', ctrlKey: true });
    const undo = await screen.findByRole('button', { name: 'Undo' });
    const callsBeforeUndo = listVideos.mock.calls.length;
    fireEvent.click(undo);
    await waitFor(() => expect(undoLastEdit).toHaveBeenCalledOnce());
    expect((await screen.findByRole('status')).textContent).toContain('Undid edit to 1 video');
    expect(listVideos.mock.calls.length).toBeGreaterThan(callsBeforeUndo);
    expect(screen.getByRole('button', { name: 'Undo edit to B' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('status')));
  });

  it('uses singular conflict wording', async () => {
    api({
      undoLastEdit: async () => ({
        status: 'undone',
        restored: 1,
        skipped: 0,
        conflicts: 1,
        canUndo: false,
      }),
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('1 conflict'));
    expect(screen.getByRole('status').textContent).not.toContain('1 conflicts');
  });

  it('coalesces rapid keyboard undo requests while one is pending', async () => {
    let finish: (() => void) | undefined;
    const undoLastEdit = vi.fn(
      () =>
        new Promise<null>((resolve) => {
          finish = () => resolve(null);
        }),
    );
    api({ undoLastEdit });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(undoLastEdit).toHaveBeenCalledOnce();
    finish?.();
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Nothing to undo'),
    );
  });

  it('offers Undo when a partial bulk save reports an error', async () => {
    api({
      bulkUpdateVideos: async () => ({
        changed: 1,
        requested: 2,
        undoToken: 'partial-save',
      }),
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Edit (2)' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit (2)' }));
    const editor = await screen.findByRole('dialog', { name: 'Bulk edit 2 videos' });
    const title = within(editor).getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, {
      target: { value: 'Partial' },
    });
    title.focus();
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    expect((await within(editor).findByRole('alert')).textContent).toContain(
      'Close the editor to undo the saved changes',
    );
    const undo = screen.getByRole('button', { name: 'Undo' });
    expect(undo.hasAttribute('disabled')).toBe(true);
    expect(editor.contains(document.activeElement)).toBe(true);
    fireEvent.click(within(editor).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(undo.hasAttribute('disabled')).toBe(false));
  });

  it('does not move focus to a notice after toggling favorite', async () => {
    api();
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await waitFor(() =>
      expect(
        screen.getByRole('option', { name: /lesson-basic\.mp4/ }).getAttribute('aria-selected'),
      ).toBe('true'),
    );
    const selected = screen.getByRole('option', { name: /lesson-basic\.mp4/ });
    await waitFor(() => expect(document.activeElement).toBe(selected));

    fireEvent.keyDown(window, { key: 'f' });

    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Saved favorite'));
    expect(document.activeElement).toBe(selected);
  });

  it.each([
    ['Control', { ctrlKey: true }],
    ['Command', { metaKey: true }],
  ])('keeps native %s+Z while typing in an input', async (_name, modifier) => {
    const undoLastEdit = vi.fn(async () => ({
      status: 'undone' as const,
      restored: 1,
      skipped: 0,
      conflicts: 0,
      canUndo: false,
    }));
    api({ undoLastEdit });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    const search = screen.getByRole('searchbox', { name: 'Search' });
    search.focus();
    fireEvent.keyDown(search, { key: 'z', ...modifier });
    expect(undoLastEdit).not.toHaveBeenCalled();
  });

  it('uses Ctrl+Z outside fields but not in a textarea or catalog combobox', async () => {
    const undoLastEdit = vi.fn(async () => ({
      status: 'undone' as const,
      restored: 1,
      skipped: 0,
      conflicts: 0,
      canUndo: false,
      title: 'lesson-basic.mp4',
    }));
    api({ undoLastEdit });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    await waitFor(() => expect(undoLastEdit).toHaveBeenCalledOnce());
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    const editor = await screen.findByRole('dialog');
    fireEvent.keyDown(within(editor).getByRole('textbox', { name: 'Notes' }), {
      key: 'z',
      ctrlKey: true,
    });
    fireEvent.keyDown(within(editor).getByRole('combobox', { name: 'Style' }), {
      key: 'z',
      ctrlKey: true,
    });
    expect(undoLastEdit).toHaveBeenCalledOnce();
    fireEvent.keyDown(window, { key: 'Z', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, altKey: true });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, repeat: true });
    expect(undoLastEdit).toHaveBeenCalledOnce();
  });

  it('remounts an open clean editor with values restored by undo', async () => {
    let title: string | null = null;
    const getVideoDetails = vi.fn(async (id: string) => ({ ...apiDetails(id), title }));
    const updateVideo = vi.fn(async (id: string, patch: VideoUpdate) => {
      title = patch.title ?? null;
      return {
        ...apiDetails(id),
        title,
        displayTitle: title ?? 'lesson-basic.mp4',
        undoToken: 'edit-1',
      };
    });
    const undoLastEdit = vi.fn(async () => {
      title = null;
      return {
        status: 'undone' as const,
        restored: 1,
        skipped: 0,
        conflicts: 0,
        canUndo: false,
        title: 'lesson-basic.mp4',
      };
    });
    api({ getVideoDetails, updateVideo, undoLastEdit });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    let input = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(input, { target: { value: 'Edited title' } });
    fireEvent.keyDown(input.closest('aside')!, { key: 's', ctrlKey: true });
    await screen.findByRole('button', { name: 'Undo' });
    await openEditorAfterSelection();
    input = await screen.findByRole('textbox', { name: 'Title' });
    expect((input as HTMLInputElement).value).toBe('Edited title');
    fireEvent.keyDown(input.closest('aside')!, { key: 'z', ctrlKey: true });
    await waitFor(() => expect(undoLastEdit).toHaveBeenCalledOnce());
    input = await screen.findByRole('textbox', { name: 'Title' });
    expect((input as HTMLInputElement).value).toBe('');
  });

  it('remounts an open editor after undo even when the catalog reload fails', async () => {
    let title: string | null = null;
    const getVideoDetails = vi.fn(async (id: string) => ({ ...apiDetails(id), title }));
    const updateVideo = vi.fn(async (id: string, patch: VideoUpdate) => {
      title = patch.title ?? null;
      return {
        ...apiDetails(id),
        title,
        displayTitle: title ?? 'lesson-basic.mp4',
        undoToken: 'edit-1',
      };
    });
    const undoLastEdit = vi.fn(async () => {
      title = null;
      return {
        status: 'undone' as const,
        restored: 1,
        skipped: 0,
        conflicts: 0,
        canUndo: false,
        title: 'lesson-basic.mp4',
      };
    });
    const listVideos = vi
      .fn<NonNullable<typeof window.danceLibrary>['listVideos']>()
      .mockResolvedValueOnce({ items: [present, missing], total: 2 })
      .mockResolvedValueOnce({ items: [present, missing], total: 2 })
      .mockRejectedValueOnce(new Error('Undo catalog reload failed'));
    api({ getVideoDetails, updateVideo, undoLastEdit, listVideos });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    let input = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(input, { target: { value: 'Edited title' } });
    fireEvent.keyDown(input.closest('aside')!, { key: 's', ctrlKey: true });
    await screen.findByRole('button', { name: 'Undo' });
    await openEditorAfterSelection();
    input = await screen.findByRole('textbox', { name: 'Title' });

    fireEvent.keyDown(input.closest('aside')!, { key: 'z', ctrlKey: true });
    await waitFor(() => expect(undoLastEdit).toHaveBeenCalledOnce());
    expect((await screen.findByRole('alert')).textContent).toContain('Undo catalog reload failed');
    input = await screen.findByRole('textbox', { name: 'Title' });
    expect((input as HTMLInputElement).value).toBe('');
  });

  it('disables and ignores global undo while the editor has unsaved changes', async () => {
    const undoLastEdit = vi.fn(async () => ({
      status: 'undone' as const,
      restored: 1,
      skipped: 0,
      conflicts: 0,
      canUndo: false,
    }));
    api({ undoLastEdit });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    let title = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'First edit' } });
    fireEvent.keyDown(title.closest('aside')!, { key: 's', ctrlKey: true });
    await screen.findByRole('button', { name: 'Undo' });
    await openEditorAfterSelection();
    title = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Unsaved second edit' } });
    expect(screen.getByRole('button', { name: 'Undo' }).hasAttribute('disabled')).toBe(true);
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(undoLastEdit).not.toHaveBeenCalled();
    expect((title as HTMLInputElement).value).toBe('Unsaved second edit');
  });

  it('clears a single video date as null', async () => {
    const updateVideo = vi.fn(async (id: string) => ({
      ...apiDetails(id),
      eventDate: null,
    }));
    api({
      updateVideo,
      getVideoDetails: async (id) => ({
        ...(await apiDetails(id)),
        eventDate: '2024-03-10',
      }),
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    const date = await screen.findByLabelText('Date');
    fireEvent.change(date, { target: { value: '' } });
    fireEvent.keyDown(date.closest('aside')!, { key: 's', ctrlKey: true });
    await waitFor(() => expect(updateVideo).toHaveBeenCalledWith('vid-1', { eventDate: null }));
  });

  it('clears a single video style as null', async () => {
    const updateVideo = vi.fn(async (id: string) => apiDetails(id));
    api({
      updateVideo,
      getVideoDetails: async (id) => ({
        ...(await apiDetails(id)),
        style: { id: 'zouk', name: 'Zouk' },
      }),
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    const editor = await screen.findByRole('dialog');
    const style = within(editor).getByRole('combobox', { name: 'Style' });
    fireEvent.change(style, { target: { value: '' } });
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() => expect(updateVideo).toHaveBeenCalledWith('vid-1', { styleId: null }));
  });

  it('shows save errors in StrictMode and restores the save button', async () => {
    api({ updateVideo: vi.fn(async () => Promise.reject(new Error('Catalog is locked'))) });
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    const title = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Unsaved' } });
    fireEvent.keyDown(title.closest('aside')!, { key: 's', ctrlKey: true });
    expect((await screen.findByRole('alert')).textContent).toContain('Catalog is locked');
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false);
  });

  it('bulk editing starts mixed and sends only explicit add operations', async () => {
    const bulkUpdateVideos = vi.fn(async (ids: string[]) => ({
      changed: ids.length,
      requested: ids.length,
    }));
    api({
      bulkUpdateVideos,
      getVideoDetails: async (id) => ({
        id,
        displayTitle: id,
        title: null,
        videoType: null,
        style: null,
        instructors: id === 'vid-1' ? [{ id: 'alice', name: 'Alice' }] : [],
        level: null,
        eventName: null,
        eventDate: null,
        tags:
          id === 'vid-1'
            ? [{ id: 'musicality', name: 'Musicality' }]
            : [{ id: 'body', name: 'Body wave' }],
        rating: null,
        favorite: false,
        notes: null,
        lessonDemos: [],
      }),
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await openEditorAfterSelection();
    const addTags = await screen.findByRole('combobox', { name: 'Add tags' });
    fireEvent.change(addTags, { target: { value: 'Viradinha' } });
    fireEvent.keyDown(addTags.closest('aside')!, { key: 's', ctrlKey: true });
    await waitFor(() =>
      expect(bulkUpdateVideos).toHaveBeenCalledWith(['vid-1', 'vid-2'], {
        addTagIds: ['viradinha'],
      }),
    );
  });

  it('shows the mixed cue for an untouched bulk date', async () => {
    api({
      getVideoDetails: async (id) => ({
        ...apiDetails(id),
        eventDate: id === 'vid-1' ? '2024-05-01' : '2024-06-10',
      }),
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Edit (2)' }).hasAttribute('disabled')).toBe(false),
    );
    await openEditorAfterSelection();

    const editor = await screen.findByRole('dialog', { name: 'Bulk edit 2 videos' });
    const date = within(editor).getByLabelText('Date (mixed or unchanged)');
    expect(date.parentElement?.querySelector('small')?.textContent).toBe('— Mixed / unchanged —');
  });

  it('tabs through the whole bulk form without accepting autocomplete suggestions', async () => {
    const bulkUpdateVideos = vi.fn(async (ids: string[]) => ({
      changed: ids.length,
      requested: ids.length,
    }));
    api({
      bulkUpdateVideos,
      searchCatalogValues: async () => [{ id: 'afro', name: 'Afro' }],
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await openEditorAfterSelection();
    const addTags = await screen.findByRole('combobox', { name: 'Add tags' });
    fireEvent.change(addTags, { target: { value: 'Viradinha' } });
    const suggestion = await screen.findByRole('option', { name: 'Afro' });
    expect(suggestion).toBeTruthy();
    expect(addTags.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(addTags, { key: 'ArrowDown' });
    fireEvent.keyDown(addTags, { key: 'Tab' });
    expect((addTags as HTMLInputElement).value).toBe('Viradinha');

    const panel = addTags.closest('aside')!;
    for (const field of panel.querySelectorAll<HTMLElement>('input, select, textarea')) {
      field.focus();
      fireEvent.keyDown(field, { key: 'Tab' });
    }
    expect((addTags as HTMLInputElement).value).toBe('Viradinha');
    fireEvent.keyDown(panel, { key: 's', ctrlKey: true });
    await waitFor(() =>
      expect(bulkUpdateVideos).toHaveBeenCalledWith(['vid-1', 'vid-2'], {
        addTagIds: ['viradinha'],
      }),
    );
  });

  it('searches and applies tag autocomplete with the keyboard', async () => {
    const searchCatalogValues = vi.fn(async (_kind, query) =>
      query === 'mus' ? [{ id: 'music', name: 'Musicality' }] : [],
    );
    api({ searchCatalogValues });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    const tags = await screen.findByRole('combobox', { name: 'Tags (comma separated)' });
    fireEvent.change(tags, { target: { value: 'mus' } });
    expect(await screen.findByRole('option', { name: 'Musicality' })).toBeTruthy();
    fireEvent.keyDown(tags, { key: 'ArrowDown' });
    fireEvent.keyDown(tags, { key: 'Enter' });
    expect((tags as HTMLInputElement).value).toBe('Musicality');
  });

  it('does not accept autocomplete results from the previous token', async () => {
    let resolveSearch: ((values: { id: string; name: string }[]) => void) | undefined;
    const searchCatalogValues = vi.fn(
      () =>
        new Promise<{ id: string; name: string }[]>((resolve) => {
          resolveSearch = resolve;
        }),
    );
    api({
      searchCatalogValues,
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    const tags = await screen.findByRole('combobox', { name: 'Tags (comma separated)' });
    fireEvent.change(tags, { target: { value: 'Sal' } });
    await waitFor(() => expect(searchCatalogValues).toHaveBeenCalledWith('tag', 'Sal'));
    await act(async () => resolveSearch?.([{ id: 'salsa', name: 'Salsa On1' }]));
    expect(await screen.findByRole('option', { name: 'Salsa On1' })).toBeTruthy();
    fireEvent.change(tags, { target: { value: 'Zouk' } });
    fireEvent.keyDown(tags, { key: 'Enter' });
    expect((tags as HTMLInputElement).value).toBe('Zouk');
  });

  it('lets Escape close the editor when a prop change leaves only stale suggestions', async () => {
    api({
      searchCatalogValues: async (_kind, query) =>
        query === 'Zo' ? [{ id: 'zouk', name: 'Zouk' }] : [],
      getVideoDetails: async (id) => ({
        ...apiDetails(id),
        style: { id: 'zouk', name: 'Zouk' },
      }),
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await openEditorAfterSelection();
    const editor = await screen.findByRole('dialog');
    const style = within(editor).getByRole('combobox', { name: 'Style' });
    fireEvent.change(style, { target: { value: 'Zo' } });
    expect(await screen.findByRole('option', { name: 'Zouk' })).toBeTruthy();
    fireEvent.click(within(editor).getByRole('button', { name: 'Leave style unchanged' }));
    expect(screen.queryByRole('option', { name: 'Zouk' })).toBeNull();
    fireEvent.keyDown(style, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('lets Escape close the editor from an empty link picker', async () => {
    api({
      getVideoDetails: async (id) => ({
        id,
        displayTitle: present.displayTitle,
        title: null,
        videoType: 'lesson',
        style: null,
        instructors: [],
        level: null,
        eventName: null,
        eventDate: null,
        tags: [],
        rating: null,
        favorite: false,
        notes: null,
        lessonDemos: [],
      }),
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    const picker = await screen.findByRole('combobox', { name: 'Find lesson or demo' });
    fireEvent.keyDown(picker, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('restores a bulk field and focus when leaving it unchanged', async () => {
    const bulkUpdateVideos = vi.fn(async (ids: string[]) => ({
      changed: ids.length,
      requested: ids.length,
    }));
    api({
      bulkUpdateVideos,
      getVideoDetails: async (id) => ({
        id,
        displayTitle: id,
        title: null,
        videoType: null,
        style: null,
        instructors: [],
        level: null,
        eventName: id === 'vid-1' ? 'First event' : 'Second event',
        eventDate: '2024-05-01',
        tags: [],
        rating: null,
        favorite: false,
        notes: null,
        lessonDemos: [],
      }),
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await openEditorAfterSelection();
    const event = await screen.findByRole('textbox', { name: 'Event' });
    fireEvent.change(event, { target: { value: 'Changed event' } });
    fireEvent.click(screen.getByRole('button', { name: 'Leave event unchanged' }));
    expect((event as HTMLInputElement).value).toBe('');
    expect(event.getAttribute('placeholder')).toBe('— Mixed / unchanged —');
    await waitFor(() => expect(document.activeElement).toBe(event));
    const addTags = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(addTags, { target: { value: 'Practice' } });
    fireEvent.keyDown(addTags.closest('aside')!, { key: 's', ctrlKey: true });
    await waitFor(() =>
      expect(bulkUpdateVideos).toHaveBeenCalledWith(['vid-1', 'vid-2'], {
        addTagIds: ['practice'],
      }),
    );
  });

  it('shows an error and does not create an unknown removal tag', async () => {
    const bulkUpdateVideos = vi.fn(async (ids: string[]) => ({
      changed: ids.length,
      requested: ids.length,
    }));
    const createCatalogValue = vi.fn(async (_kind, name: string) => ({
      id: name.toLowerCase(),
      name,
    }));
    api({ bulkUpdateVideos, createCatalogValue, searchCatalogValues: async () => [] });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await waitFor(() =>
      expect(
        within(screen.getByRole('listbox'))
          .getAllByRole('option')
          .every((item) => item.getAttribute('aria-selected') === 'true'),
      ).toBe(true),
    );
    await openEditorAfterSelection();
    const removeTags = await screen.findByRole('combobox', { name: 'Remove tags' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Add tags' }), {
      target: { value: 'Practice' },
    });
    fireEvent.change(removeTags, { target: { value: 'Misspelled' } });
    fireEvent.keyDown(removeTags.closest('aside')!, { key: 's', ctrlKey: true });
    expect((await screen.findByRole('alert')).textContent).toContain('Unknown tag: Misspelled');
    expect(createCatalogValue).not.toHaveBeenCalled();
    expect(bulkUpdateVideos).not.toHaveBeenCalled();
  });

  it('does not clear bulk style or date after typing and deleting', async () => {
    const bulkUpdateVideos = vi.fn(async (ids: string[], patch: BulkVideoUpdate) => {
      void patch;
      return { changed: ids.length, requested: ids.length };
    });
    api({ bulkUpdateVideos });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await openEditorAfterSelection();

    const editor = await screen.findByRole('dialog', { name: 'Bulk edit 2 videos' });
    const style = within(editor).getByRole('combobox', { name: 'Style' });
    fireEvent.change(style, { target: { value: 'z' } });
    fireEvent.click(screen.getByRole('button', { name: 'Leave style unchanged' }));
    await waitFor(() => expect(document.activeElement).toBe(style));
    fireEvent.change(style, { target: { value: 'z' } });
    fireEvent.change(style, { target: { value: '' } });

    const date = screen.getByLabelText('Date');
    fireEvent.change(date, { target: { value: '2024-05-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Leave date unchanged' }));
    await waitFor(() => expect(document.activeElement).toBe(date));
    fireEvent.change(date, { target: { value: '2024-05-01' } });
    fireEvent.change(date, { target: { value: '' } });

    const addTags = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(addTags, { target: { value: 'Practice' } });
    fireEvent.keyDown(addTags.closest('aside')!, { key: 's', ctrlKey: true });
    await waitFor(() =>
      expect(bulkUpdateVideos).toHaveBeenCalledWith(['vid-1', 'vid-2'], {
        addTagIds: ['practice'],
      }),
    );
    const patch = bulkUpdateVideos.mock.calls[0]?.[1];
    expect(patch).not.toHaveProperty('styleId');
    expect(patch).not.toHaveProperty('eventDate');
  });

  it('keeps typed-empty shared bulk values unchanged without joining a replacement style', async () => {
    const bulkUpdateVideos = vi.fn(async (ids: string[]) => ({
      changed: ids.length,
      requested: ids.length,
    }));
    api({
      bulkUpdateVideos,
      getVideoDetails: async (id) => ({
        ...(await apiDetails(id)),
        style: { id: 'zouk', name: 'Zouk' },
        eventDate: '2024-05-01',
      }),
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await openEditorAfterSelection();

    const editor = await screen.findByRole('dialog', { name: 'Bulk edit 2 videos' });
    const style = within(editor).getByRole('combobox', { name: 'Style' });
    fireEvent.change(style, { target: { value: '' } });
    expect((style as HTMLInputElement).value).toBe('');
    const leaveStyle = within(editor).getByRole('button', { name: 'Leave style unchanged' });
    expect(leaveStyle.hasAttribute('disabled')).toBe(false);
    fireEvent.click(leaveStyle);
    expect((style as HTMLInputElement).value).toBe('Zouk');

    const date = within(editor).getByLabelText('Date');
    fireEvent.change(date, { target: { value: '' } });
    expect((date as HTMLInputElement).value).toBe('');
    expect(date.parentElement?.querySelector('small')?.textContent).toBe('— Mixed / unchanged —');
    expect(date.getAttribute('aria-label')).toContain('mixed or unchanged');
    const leaveDate = within(editor).getByRole('button', { name: 'Leave date unchanged' });
    expect(leaveDate.hasAttribute('disabled')).toBe(false);
    fireEvent.click(leaveDate);
    expect((date as HTMLInputElement).value).toBe('2024-05-01');
    const addTags = within(editor).getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(addTags, { target: { value: 'Practice' } });
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() =>
      expect(bulkUpdateVideos).toHaveBeenCalledWith(['vid-1', 'vid-2'], {
        addTagIds: ['practice'],
      }),
    );
  });

  it('shows armed bulk-clear hints and saves null style and date values', async () => {
    const bulkUpdateVideos = vi.fn(async (ids: string[]) => ({
      changed: ids.length,
      requested: ids.length,
    }));
    api({ bulkUpdateVideos });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await openEditorAfterSelection();
    const editor = await screen.findByRole('dialog', { name: 'Bulk edit 2 videos' });
    fireEvent.click(within(editor).getByRole('button', { name: 'Clear style on all' }));
    fireEvent.click(within(editor).getByRole('button', { name: 'Clear date on all' }));
    expect(within(editor).getAllByText('Will be cleared on 2 videos')).toHaveLength(2);
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() =>
      expect(bulkUpdateVideos).toHaveBeenCalledWith(['vid-1', 'vid-2'], {
        styleId: null,
        eventDate: null,
      }),
    );
  });

  it('does not save Title, Event, or Notes when bulk typing empties them', async () => {
    const bulkUpdateVideos = vi.fn(async (ids: string[]) => ({
      changed: ids.length,
      requested: ids.length,
    }));
    api({
      bulkUpdateVideos,
      getVideoDetails: async (id) => ({
        ...apiDetails(id),
        title: 'Shared title',
        eventName: 'Shared event',
        notes: 'Shared notes',
      }),
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await openEditorAfterSelection();
    const editor = await screen.findByRole('dialog', { name: 'Bulk edit 2 videos' });
    for (const name of ['Title', 'Event', 'Notes']) {
      const field = within(editor).getByRole('textbox', { name });
      fireEvent.change(field, { target: { value: '' } });
      expect(field.getAttribute('placeholder')).toBe('— Mixed / unchanged —');
      const label = name.toLowerCase();
      const leave = within(editor).getByRole('button', { name: `Leave ${label} unchanged` });
      expect(leave.hasAttribute('disabled')).toBe(false);
      fireEvent.click(leave);
      expect((field as HTMLInputElement).value).toBe(`Shared ${label}`);
    }
    const addTags = within(editor).getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(addTags, { target: { value: 'Practice' } });
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() =>
      expect(bulkUpdateVideos).toHaveBeenCalledWith(['vid-1', 'vid-2'], {
        addTagIds: ['practice'],
      }),
    );
  });

  it('explicitly clears bulk Title, Event, and Notes with accessible hints', async () => {
    const bulkUpdateVideos = vi.fn(async (ids: string[]) => ({
      changed: ids.length,
      requested: ids.length,
    }));
    api({ bulkUpdateVideos });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await openEditorAfterSelection();
    const editor = await screen.findByRole('dialog', { name: 'Bulk edit 2 videos' });
    for (const field of ['title', 'event', 'notes']) {
      fireEvent.click(within(editor).getByRole('button', { name: `Clear ${field} on all` }));
      const input = within(editor).getByRole('textbox', {
        name: field === 'event' ? 'Event' : field[0]!.toUpperCase() + field.slice(1),
      });
      const describedBy = input.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy!)?.textContent).toBe(
        'Will be cleared on 2 videos',
      );
    }
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() =>
      expect(bulkUpdateVideos).toHaveBeenCalledWith(['vid-1', 'vid-2'], {
        title: null,
        eventName: null,
        notes: null,
      }),
    );
  });

  it('leaves mixed bulk Title, Event, and Notes unchanged and restores the mixed cue', async () => {
    api({
      getVideoDetails: async (id) => ({
        ...apiDetails(id),
        title: id === 'vid-1' ? 'First title' : 'Second title',
        eventName: id === 'vid-1' ? 'First event' : 'Second event',
        notes: id === 'vid-1' ? 'First notes' : 'Second notes',
      }),
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await openEditorAfterSelection();
    const editor = await screen.findByRole('dialog', { name: 'Bulk edit 2 videos' });
    for (const field of ['title', 'event', 'notes']) {
      const label = field === 'event' ? 'Event' : field[0]!.toUpperCase() + field.slice(1);
      const input = within(editor).getByRole('textbox', { name: label });
      const leave = within(editor).getByRole('button', { name: `Leave ${field} unchanged` });
      expect(leave.hasAttribute('disabled')).toBe(true);
      fireEvent.change(input, { target: { value: 'Temporary' } });
      expect(leave.hasAttribute('disabled')).toBe(false);
      fireEvent.click(leave);
      expect((input as HTMLInputElement).value).toBe('');
      expect(input.getAttribute('placeholder')).toBe('— Mixed / unchanged —');
      expect(leave.hasAttribute('disabled')).toBe(true);
    }
  });

  it('keeps the edited video selected after save so ArrowDown selects the next video', async () => {
    api();
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await openEditorAfterSelection();
    const title = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Edited' } });
    fireEvent.keyDown(title.closest('aside')!, { key: 's', ctrlKey: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(
        screen.getByRole('option', { name: /lesson-basic\.mp4/ }).getAttribute('aria-selected'),
      ).toBe('true'),
    );
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: /gone\.mp4/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
  });

  it('applies a library refresh even when a newer search replaces the page', async () => {
    let resolveLibraries: (libraries: LibrarySummary[]) => void = () => {};
    let libraryCalls = 0;
    const listVideos = vi.fn(async (query) => {
      if (query?.text === 'bolero') return { items: [present], total: 1 };
      return { items: [present, missing], total: 2 };
    });
    api({
      listLibraries: () => {
        libraryCalls += 1;
        if (libraryCalls === 1) return Promise.resolve([library]);
        return new Promise((resolve) => {
          resolveLibraries = resolve;
        });
      },
      listVideos,
      scanLibrary: async () => ({
        libraries: 1,
        discovered: 2,
        added: 0,
        updated: 0,
        unchanged: 2,
        linked: 0,
        missing: 0,
        offline: 0,
        errors: 0,
      }),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Rescan dance' }));
    await waitFor(() => expect(libraryCalls).toBe(2));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'bolero' },
    });
    await waitFor(() =>
      expect(listVideos).toHaveBeenCalledWith(expect.objectContaining({ text: 'bolero' })),
    );
    resolveLibraries([{ ...library, label: 'renamed', videoCount: 9 }]);
    expect(await screen.findByRole('button', { name: 'Rescan renamed' })).toBeTruthy();
  });

  it('rescans a folder', async () => {
    const scanLibrary = vi.fn(async () => ({
      libraries: 1,
      discovered: 2,
      added: 0,
      updated: 0,
      unchanged: 2,
      linked: 0,
      missing: 0,
      offline: 0,
      errors: 0,
    }));
    api({ scanLibrary });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.click(screen.getByRole('button', { name: 'Rescan dance' }));
    await waitFor(() => expect(scanLibrary).toHaveBeenCalledWith('lib'));
  });

  it('waits to search until typing pauses', async () => {
    vi.useFakeTimers();
    const listVideos = vi.fn(async () => ({ items: [present], total: 1 }));
    api({ listVideos });
    render(<App />);
    await act(async () => {
      await Promise.resolve();
    });
    const before = listVideos.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    const box = screen.getByRole('searchbox', { name: 'Search' });
    for (const value of ['b', 'bo', 'bol', 'bole', 'bolero']) {
      fireEvent.change(box, { target: { value } });
    }
    expect(listVideos.mock.calls.length).toBe(before);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(listVideos.mock.calls.length).toBe(before + 1);
    expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'bolero' }));
  });

  it('filters the catalog from the search box', async () => {
    const listVideos = vi.fn(async (query) => {
      const items = query?.text === 'zouk' ? [present] : [present, missing];
      return { items, total: items.length };
    });
    api({
      listVideos,
      listFacets: async () => ({
        ...emptyFacets,
        styles: [{ id: 'builtin:zouk', name: 'Zouk' }],
        instructors: [{ id: 'aline', name: 'Aline' }],
        tags: [{ id: 'wave', name: 'body wave' }],
      }),
    });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'lesson-basic.mp4' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'gone.mp4' })).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'zouk' },
    });
    await waitFor(() =>
      expect(listVideos).toHaveBeenCalledWith(expect.objectContaining({ text: 'zouk' })),
    );
    expect(screen.queryByRole('heading', { name: 'gone.mp4' })).toBeNull();

    fireEvent.change(screen.getByRole('combobox', { name: 'Style' }), {
      target: { value: 'builtin:zouk' },
    });
    await waitFor(() =>
      expect(listVideos).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'zouk', styleIds: ['builtin:zouk'] }),
      ),
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'Instructor' }), {
      target: { value: 'aline' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Level' }), {
      target: { value: 'Intermediate' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Type' }), {
      target: { value: 'lesson' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tag' }), {
      target: { value: 'wave' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Favorites' }));
    await waitFor(() =>
      expect(listVideos).toHaveBeenCalledWith(
        expect.objectContaining({
          text: 'zouk',
          styleIds: ['builtin:zouk'],
          instructorIds: ['aline'],
          levels: ['Intermediate'],
          videoTypes: ['lesson'],
          tagIds: ['wave'],
          favorite: true,
        }),
      ),
    );
  });

  it('returns to the first page when a filter changes', async () => {
    const listVideos = vi.fn(async (query: unknown) => {
      void query;
      return { items: [present, missing], total: 96 };
    });
    api({ listVideos });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(listVideos).toHaveBeenCalledWith(expect.objectContaining({ offset: 48 })),
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Favorites' }));
    await waitFor(() =>
      expect(listVideos).toHaveBeenLastCalledWith(
        expect.objectContaining({ favorite: true, offset: 0 }),
      ),
    );
  });

  it('returns to the first page when refresh drops a missing facet', async () => {
    let facetCalls = 0;
    const listVideos = vi.fn(async (query: unknown) => {
      void query;
      return { items: [present, missing], total: 96 };
    });
    api({
      listVideos,
      listFacets: async () => {
        facetCalls += 1;
        return facetCalls === 1 ? emptyFacets : { ...emptyFacets, libraries: [] };
      },
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'lesson-basic.mp4' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Source' }), {
      target: { value: 'lib' },
    });
    await waitFor(() =>
      expect(listVideos).toHaveBeenLastCalledWith(
        expect.objectContaining({ libraryIds: ['lib'], offset: 0 }),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(listVideos).toHaveBeenLastCalledWith(
        expect.objectContaining({ libraryIds: ['lib'], offset: 48 }),
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Rescan dance' }));
    await waitFor(() => {
      const lastQuery = listVideos.mock.calls.at(-1)?.[0];
      expect(lastQuery).toEqual(expect.objectContaining({ offset: 0 }));
      expect(lastQuery).not.toHaveProperty('libraryIds');
    });
  });

  it('clears a failed load after a later search succeeds', async () => {
    let fail = true;
    api({
      listVideos: async (query) => {
        if (fail) throw new Error('SQLITE_BUSY');
        const items = query?.text ? [present] : [present, missing];
        return { items, total: items.length };
      },
    });
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'SQLITE_BUSY');
    fail = false;
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'zouk' },
    });
    expect(await screen.findByRole('heading', { name: 'lesson-basic.mp4' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not let an older page replace a newer search', async () => {
    let resolveFirst: (page: { items: VideoListItem[]; total: number }) => void = () => {};
    api({
      listVideos: (query) => {
        if (query?.text === 'bolero') return Promise.resolve({ items: [present], total: 1 });
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      },
    });
    render(<App />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'bolero' },
    });
    expect(await screen.findByRole('heading', { name: 'lesson-basic.mp4' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'gone.mp4' })).toBeNull();
    resolveFirst({ items: [present, missing], total: 2 });
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'gone.mp4' })).toBeNull();
    });
  });

  it('shows an empty catalog', async () => {
    api({
      listLibraries: async () => [],
      listVideos: async () => ({ items: [], total: 0 }),
    });
    render(<App />);
    expect(await screen.findByText(/No videos yet/)).toBeTruthy();
  });

  it('shows database and ffprobe failures', async () => {
    api({
      getHealth: async () => ({
        ...health,
        database: { ok: false, schemaVersion: 0, path: '/tmp/catalog.sqlite', error: 'disk full' },
        ffprobe: { ok: false, version: null, error: 'not found' },
      }),
    });
    render(<App />);
    expect(
      await screen.findByText('Database failed: disk full · ffprobe failed: not found'),
    ).toBeTruthy();
  });

  it('shows an alert when the preload API is missing', async () => {
    window.danceLibrary = undefined;
    render(<App />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/preload/i);
  });

  it('shows an alert when the health check rejects', async () => {
    const notify = api({
      getHealth: async () => {
        throw new Error('IPC down');
      },
    });
    render(<App />);
    expect((await screen.findByRole('alert')).textContent).toBe('IPC down');
    await waitFor(() => expect(notify).toHaveBeenCalled());
  });
});
