import { useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, SetStateAction } from 'react';
import type {
  AddLibrariesResult,
  AppHealth,
  CatalogFacets,
  ConsolidationItem,
  ConsolidationReport,
  CopyDryRunPlan,
  CopyPlanItem,
  CopyPlanReason,
  DanceLibraryApi,
  LibrarySummary,
  PlaylistEntry,
  ScanProgress,
  TakeoutImportResult,
  VideoCounts,
  VideoListItem,
} from '../shared/api';
import { formatVideoMeta } from '../shared/format';
import type { BrowseFilters } from '../shared/search';
import {
  dropMissingFacets,
  emptyBrowseFilters,
  filtersAreActive,
  pageAfterShrink,
  toVideoQuery,
  videoPageSize,
  videoTypeLabels,
} from '../shared/search';
import { FilterBar } from './FilterBar';
import { DetailPanel } from './DetailPanel';
import { Player } from './Player';
import { Playlists } from './Playlists';

type ViewMode = 'grid' | 'list';
type CatalogView = 'library' | 'excluded';
type MainView = 'catalog' | 'report' | 'copy-plan';

export function App() {
  const api = window.danceLibrary;
  if (!api) {
    return (
      <main className="fallback">
        <h1>Dance Library</h1>
        <p role="alert">Preload API is unavailable</p>
      </main>
    );
  }
  return <LibraryScreen api={api} />;
}

function LibraryScreen({ api }: { api: DanceLibraryApi }) {
  const [health, setHealth] = useState<AppHealth | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [libraries, setLibraries] = useState<LibrarySummary[] | null>(null);
  const [videos, setVideos] = useState<VideoListItem[] | null>(null);
  const [counts, setCounts] = useState<VideoCounts>({ visible: 0, excluded: 0 });
  const [facets, setFacets] = useState<CatalogFacets>({
    styles: [],
    instructors: [],
    tags: [],
    libraries: [],
  });
  const [{ filters, page }, setBrowse] = useState(() => ({
    filters: emptyBrowseFilters(),
    page: 0,
  }));
  const [matchTotal, setMatchTotal] = useState<number | null>(null);
  const [catalogView, setCatalogView] = useState<CatalogView>('library');
  const [mainView, setMainView] = useState<MainView>('catalog');
  const [report, setReport] = useState<ConsolidationReport | null>(null);
  const [copyPlan, setCopyPlan] = useState<CopyDryRunPlan | null>(null);
  const [copyPlanPossiblyOutdated, setCopyPlanPossiblyOutdated] = useState(false);
  const [importSummary, setImportSummary] = useState<Pick<
    TakeoutImportResult,
    'scan' | 'sidecarsRead' | 'albumReferences'
  > | null>(null);
  const [reportPossiblyOutdated, setReportPossiblyOutdated] = useState(false);
  const [importedReportReady, setImportedReportReady] = useState(false);
  const [reportFocusVersion, setReportFocusVersion] = useState(0);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState<'csv' | 'json' | null>(null);
  const [view, setView] = useState<ViewMode>('grid');
  const [editingIds, setEditingIds] = useState<string[] | null>(null);
  const [playing, setPlaying] = useState<Pick<VideoListItem, 'id' | 'displayTitle'> | null>(null);
  const [playingPlaylist, setPlayingPlaylist] = useState<{
    entries: PlaylistEntry[];
    index: number;
  } | null>(null);
  const [playlistRefresh, setPlaylistRefresh] = useState(0);
  const [editorDirty, setEditorDirty] = useState(false);
  const [editNotice, setEditNotice] = useState<{
    message: string;
    canUndo: boolean;
    token?: string;
    undoDescription?: string;
  } | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const [editorVersion, setEditorVersion] = useState(0);
  const selectionAnchor = useRef<number>(-1);
  const selectionExtent = useRef<number>(-1);
  const listRef = useRef<HTMLUListElement>(null);
  const editNoticeRef = useRef<HTMLDivElement>(null);
  const importTakeoutButtonRef = useRef<HTMLButtonElement>(null);
  const openReportButtonRef = useRef<HTMLButtonElement>(null);
  const importedReportButtonRef = useRef<HTMLButtonElement>(null);
  const reportOpenerRef = useRef<HTMLButtonElement | null>(null);
  const copyPlanOpenerRef = useRef<HTMLButtonElement | null>(null);
  const catalogHeadingRef = useRef<HTMLHeadingElement>(null);
  const focusEditNoticeRef = useRef(false);
  const scanBusyRef = useRef(false);
  const undoBusyRef = useRef(false);
  const videosRef = useRef(videos);
  const selectedRef = useRef(selected);
  const editingIdsRef = useRef(editingIds);
  const editorDirtyRef = useRef(editorDirty);
  const undoNoticeRef = useRef(editNotice);
  const mainViewRef = useRef(mainView);
  const reportRef = useRef(report);
  const importedReportReadyRef = useRef(importedReportReady);
  const planRequestRef = useRef(0);
  scanBusyRef.current = busy;
  undoBusyRef.current = undoBusy;
  videosRef.current = videos;
  selectedRef.current = selected;
  editingIdsRef.current = editingIds;
  editorDirtyRef.current = editorDirty;
  undoNoticeRef.current = editNotice;
  mainViewRef.current = mainView;
  reportRef.current = report;
  importedReportReadyRef.current = importedReportReady;
  const notified = useRef(false);
  const listSeq = useRef(0);
  const metaSeq = useRef(0);
  const debouncedText = useDebounced(filters.text, 150);
  const filterKey = JSON.stringify({
    catalogView,
    filters: { ...filters, text: debouncedText },
  });
  const query = useMemo(() => {
    const next = toVideoQuery({ ...filters, text: debouncedText }, catalogView === 'excluded');
    next.offset = page * videoPageSize;
    return next;
    // filterKey replaces the live search text with its debounced value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, page]);

  function setPage(next: SetStateAction<number>): void {
    setBrowse((current) => ({
      ...current,
      page: typeof next === 'function' ? next(current.page) : next,
    }));
  }

  function setFiltersAndResetPage(next: SetStateAction<BrowseFilters>): void {
    setBrowse((current) => {
      const filtersNow = typeof next === 'function' ? next(current.filters) : next;
      if (filtersNow === current.filters) return current;
      return { filters: filtersNow, page: 0 };
    });
  }

  useEffect(() => {
    const shouldFocus = focusEditNoticeRef.current;
    focusEditNoticeRef.current = false;
    if (shouldFocus && editNotice && !editingIds) editNoticeRef.current?.focus();
  }, [editNotice, editingIds]);

  useEffect(() => {
    let active = true;
    api
      .getHealth()
      .then((result) => {
        if (active) setHealth(result);
      })
      .catch((caught: unknown) => {
        if (active) setHealthError(messageOf(caught));
      });
    return () => {
      active = false;
    };
  }, [api]);

  useEffect(() => {
    function key(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (playing) return;
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'z' &&
        !event.shiftKey &&
        !event.altKey &&
        !event.repeat
      ) {
        if (
          editorDirtyRef.current ||
          (target instanceof Element &&
            (target.matches('input, textarea, select, [contenteditable=true]') ||
              target.closest('[role="combobox"][aria-expanded="true"]')))
        )
          return;
        event.preventDefault();
        void undoEdit();
        return;
      }
      if (mainView !== 'catalog') return;
      if (editingIdsRef.current || (target instanceof Element && target.closest('.detail-panel')))
        return;
      if (
        target instanceof Element &&
        target.matches('input, textarea, select, [contenteditable=true]')
      )
        return;
      if (event.repeat && ['e', 'f', 'p', 'enter'].includes(event.key.toLowerCase())) return;
      const currentVideos = videosRef.current;
      const currentSelected = selectedRef.current;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && currentVideos) {
        event.preventDefault();
        setSelected(new Set(currentVideos.map((v) => v.id)));
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key.toLowerCase() === 'e' && currentSelected.size) {
        event.preventDefault();
        setEditingIds([...currentSelected]);
      }
      if (
        catalogView === 'library' &&
        (event.key.toLowerCase() === 'p' ||
          (event.key === 'Enter' &&
            (target === document.body ||
              (target instanceof Element && Boolean(target.closest('[role="option"]'))) ||
              (document.activeElement instanceof Element &&
                Boolean(document.activeElement.closest('[role="option"]')))))) &&
        currentSelected.size === 1 &&
        currentVideos
      ) {
        event.preventDefault();
        const item = currentVideos.find((v) => currentSelected.has(v.id));
        if (item) setPlaying(item);
      }
      if (event.key.toLowerCase() === 'f' && currentSelected.size === 1) {
        event.preventDefault();
        const id = [...currentSelected][0]!;
        void api
          .getVideoDetails(id)
          .then((d) => api.updateVideo(id, { favorite: !d.favorite }))
          .then(async (result) => {
            await reload([id]);
            if (result.undoToken)
              setEditNotice({
                message: `Saved favorite for ${result.displayTitle}`,
                canUndo: true,
                token: result.undoToken,
              });
            else setEditNotice(null);
          })
          .catch((caught: unknown) => setLoadError(messageOf(caught)));
      }
      if (
        ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(event.key) &&
        currentVideos?.length
      ) {
        event.preventDefault();
        const delta = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1;
        const current =
          selectionExtent.current < 0
            ? delta > 0
              ? -1
              : currentVideos.length
            : selectionExtent.current;
        const next = Math.max(0, Math.min(currentVideos.length - 1, current + delta));
        selectionExtent.current = next;
        if (event.shiftKey) {
          if (selectionAnchor.current < 0)
            selectionAnchor.current =
              current < 0 || current >= currentVideos.length ? next : current;
          const low = Math.min(selectionAnchor.current, next),
            high = Math.max(selectionAnchor.current, next);
          setSelected(new Set(currentVideos.slice(low, high + 1).map((v) => v.id)));
        } else {
          selectionAnchor.current = next;
          setSelected(new Set([currentVideos[next]!.id]));
        }
        queueMicrotask(() =>
          listRef.current?.querySelector<HTMLElement>(`[data-video-index="${next}"]`)?.focus(),
        );
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
    // reload intentionally reads the latest query and is recreated during render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, editingIds, editorDirty, selected, videos, playing, mainView]);

  const queryRef = useRef(query);
  queryRef.current = query;

  useEffect(() => {
    let active = true;
    const metadataSeq = ++metaSeq.current;
    Promise.all([
      api.listLibraries(),
      api.countVideos(),
      api.listFacets({ excluded: catalogView === 'excluded' }),
    ])
      .then(([nextLibraries, nextCounts, nextFacets]) => {
        if (!active || metadataSeq !== metaSeq.current) return;
        setLibraries(nextLibraries);
        setCounts(nextCounts);
        setFacets(nextFacets);
        setFiltersAndResetPage((current) => dropMissingFacets(current, nextFacets));
      })
      .catch((caught: unknown) => {
        if (active && metadataSeq === metaSeq.current) setLoadError(messageOf(caught));
      });
    return () => {
      active = false;
    };
  }, [api, catalogView]);

  useEffect(() => {
    const seq = ++listSeq.current;
    api
      .listVideos(query)
      .then((result) => {
        if (seq !== listSeq.current) return;
        setVideos(result.items);
        setMatchTotal(result.total);
        setLoadError(null);
        setSelected(new Set());
        selectionAnchor.current = -1;
        selectionExtent.current = -1;
        const nextPage = pageAfterShrink(page, result.total, videoPageSize);
        if (result.items.length === 0 && nextPage != null) setPage(nextPage);
      })
      .catch((caught: unknown) => {
        if (seq !== listSeq.current) return;
        setLoadError(messageOf(caught));
      });
  }, [api, query, page]);

  useEffect(() => {
    return api.onScanProgress((next) => setProgress(next));
  }, [api]);

  useEffect(() => {
    if (notified.current || busy) return;
    if (!libraries || !videos) return;
    if (!health && !healthError) return;
    notified.current = true;
    void api.notifyViewReady();
  }, [api, busy, libraries, videos, health, healthError]);

  async function reload(preserveIds: readonly string[] = []): Promise<void> {
    const seq = ++listSeq.current;
    const metadataSeq = ++metaSeq.current;
    const current = queryRef.current;
    const [nextLibraries, nextCounts, nextFacets, pageResult] = await Promise.all([
      api.listLibraries(),
      api.countVideos(),
      api.listFacets({ excluded: current.excluded === true }),
      api.listVideos(current),
    ]);
    if (metadataSeq === metaSeq.current) {
      setLibraries(nextLibraries);
      setCounts(nextCounts);
      setFacets(nextFacets);
      setFiltersAndResetPage((filtersNow) => dropMissingFacets(filtersNow, nextFacets));
    }
    if (seq !== listSeq.current) return;
    setVideos(pageResult.items);
    setMatchTotal(pageResult.total);
    setLoadError(null);
    const kept = preserveIds.filter((id) => pageResult.items.some((item) => item.id === id));
    setSelected(new Set(kept));
    const keptIndex = kept.length
      ? pageResult.items.findIndex((item) => item.id === kept.at(-1))
      : -1;
    selectionAnchor.current = keptIndex;
    selectionExtent.current = keptIndex;
    const sentPage = Math.floor((current.offset ?? 0) / videoPageSize);
    const nextPage = pageAfterShrink(sentPage, pageResult.total, videoPageSize);
    if (pageResult.items.length === 0 && nextPage != null) setPage(nextPage);
  }

  async function refreshReport(): Promise<void> {
    setReport(await api.getConsolidationReport());
    setReportPossiblyOutdated(false);
  }

  function clearNotice(): void {
    setNotice(null);
    setImportedReportReady(false);
  }

  function markVisibleReportOutdated(): void {
    if (mainViewRef.current === 'report' && reportRef.current) setReportPossiblyOutdated(true);
  }

  function markPlanningViewsOutdated(): void {
    if (reportRef.current) setReportPossiblyOutdated(true);
    if (mainViewRef.current === 'copy-plan') setCopyPlanPossiblyOutdated(true);
  }

  async function rebuildPlan(): Promise<CopyDryRunPlan | null> {
    if (scanBusyRef.current) {
      if (mainViewRef.current === 'copy-plan') setCopyPlanPossiblyOutdated(true);
      return null;
    }
    const request = ++planRequestRef.current;
    try {
      const next = await api.buildCopyDryRunPlan();
      if (request !== planRequestRef.current) return null;
      setCopyPlan(next);
      setCopyPlanPossiblyOutdated(false);
      return next;
    } catch (caught) {
      if (request !== planRequestRef.current) return null;
      if (mainViewRef.current === 'copy-plan') setCopyPlanPossiblyOutdated(true);
      throw caught;
    }
  }

  async function runTask(
    task: () => Promise<void>,
    options: { importTask?: boolean; preserveImportSummary?: boolean } = {},
  ): Promise<void> {
    ++planRequestRef.current;
    setBusy(true);
    setLoadError(null);
    let taskCompleted = false;
    try {
      await task();
      taskCompleted = true;
      if (!options.importTask && !options.preserveImportSummary) setImportSummary(null);
      await reload();
      if (!options.importTask && mainViewRef.current === 'report') await refreshReport();
      else if (!options.importTask) markPlanningViewsOutdated();
      else if (mainViewRef.current === 'copy-plan') setCopyPlanPossiblyOutdated(true);
    } catch (caught) {
      if (!options.importTask || !taskCompleted) {
        markVisibleReportOutdated();
        markPlanningViewsOutdated();
      } else if (mainViewRef.current === 'copy-plan') {
        setCopyPlanPossiblyOutdated(true);
      }
      setLoadError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onAdd(): Promise<void> {
    await runTask(
      async () => {
        const result = await api.addLibraries();
        const skipped = skippedMessage(result);
        if ((result.added.length || result.scan) && !skipped) {
          clearNotice();
          setImportSummary(null);
        }
        if (skipped) {
          setNotice((current) =>
            importedReportReadyRef.current && current ? `${current} ${skipped}` : skipped,
          );
          if (!importedReportReadyRef.current) setImportedReportReady(false);
        } else if (result.added.length || result.scan) {
          setNotice(null);
        }
      },
      { preserveImportSummary: true },
    );
  }

  async function onScan(libraryId: string): Promise<void> {
    clearNotice();
    await runTask(async () => {
      await api.scanLibrary(libraryId);
    });
  }

  async function onScanAll(): Promise<void> {
    clearNotice();
    await runTask(async () => {
      await api.scanAll();
    });
  }

  async function onImportTakeout(): Promise<void> {
    clearNotice();
    await runTask(
      async () => {
        let result: TakeoutImportResult | null;
        try {
          result = await api.importTakeout();
        } catch (caught) {
          setImportSummary(null);
          throw caught;
        }
        if (!result) return;
        setReport(result.report);
        setImportSummary({
          scan: result.scan,
          sidecarsRead: result.sidecarsRead,
          albumReferences: result.albumReferences,
        });
        setSelected(new Set());
        selectionAnchor.current = -1;
        selectionExtent.current = -1;
        setReportPossiblyOutdated(false);
        if (editingIdsRef.current || mainViewRef.current === 'copy-plan') {
          setImportedReportReady(true);
          const incomplete = result.scan.errors || result.scan.offline;
          setNotice(
            incomplete
              ? `Takeout import complete with ${result.scan.errors} errors and ${result.scan.offline} offline folders. Open the report for details.`
              : 'Takeout import complete.',
          );
        } else {
          setImportedReportReady(false);
          setMainView('report');
          setReportFocusVersion((value) => value + 1);
        }
      },
      { importTask: true },
    );
  }

  async function showImportedReport(): Promise<void> {
    if (editingIdsRef.current) return;
    setImportedReportReady(false);
    setNotice(null);
    setBusy(true);
    setLoadError(null);
    setSelected(new Set());
    selectionAnchor.current = -1;
    selectionExtent.current = -1;
    setMainView('report');
    setReportFocusVersion((value) => value + 1);
    try {
      await refreshReport();
    } catch (caught) {
      setReportPossiblyOutdated(true);
      setLoadError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onOpenReport(): Promise<void> {
    const preserveImportSummary = importedReportReady;
    setBusy(true);
    setLoadError(null);
    setNotice(null);
    setImportedReportReady(false);
    if (mainViewRef.current === 'report' && reportRef.current) setReportPossiblyOutdated(true);
    try {
      setReport(await api.getConsolidationReport());
      if (!preserveImportSummary) setImportSummary(null);
      setSelected(new Set());
      selectionAnchor.current = -1;
      selectionExtent.current = -1;
      setReportPossiblyOutdated(false);
      setMainView('report');
      setReportFocusVersion((value) => value + 1);
    } catch (caught) {
      markVisibleReportOutdated();
      setLoadError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onOpenCopyPlan(): Promise<void> {
    setBusy(true);
    setLoadError(null);
    try {
      const plan = await rebuildPlan();
      if (!plan) return;
      setSelected(new Set());
      selectionAnchor.current = -1;
      selectionExtent.current = -1;
      setMainView('copy-plan');
    } catch (caught) {
      setLoadError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onExport(format: 'csv' | 'json'): Promise<void> {
    setExporting(format);
    setLoadError(null);
    setNotice(`Preparing ${format.toUpperCase()} export…`);
    try {
      const result = await api.exportCatalog(format);
      if (result.status === 'cancelled') setNotice(null);
      else
        setNotice(
          `Exported ${result.videoCount} ${result.videoCount === 1 ? 'video' : 'videos'} to ${result.path}`,
        );
    } catch (caught) {
      setNotice(null);
      setLoadError(`Export failed: ${messageOf(caught)}`);
    } finally {
      setExporting(null);
    }
  }

  async function onRemove(libraryId: string): Promise<void> {
    await runTask(
      async () => {
        const result = await api.removeLibrary(libraryId);
        if (result.ok) {
          clearNotice();
          setImportSummary(null);
        }
        if (!result.ok && result.message !== 'Cancelled.') setNotice(result.message);
      },
      { preserveImportSummary: true },
    );
  }

  function showCatalog(view: CatalogView): void {
    setCatalogView(view);
    setPage(0);
    setLoadError(null);
  }

  function toggleOne(id: string): void {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectVideo(id: string, index: number, event: MouseEvent): void {
    if (event.shiftKey && videos) {
      const from = Math.min(selectionAnchor.current, index),
        to = Math.max(selectionAnchor.current, index);
      setSelected(new Set(videos.slice(from, to + 1).map((v) => v.id)));
    } else if (event.ctrlKey || event.metaKey) toggleOne(id);
    else setSelected(new Set([id]));
    selectionAnchor.current = index;
  }

  function toggleAll(ids: readonly string[]): void {
    setSelected((current) => (current.size === ids.length ? new Set() : new Set(ids)));
  }

  async function onExclude(): Promise<void> {
    const ids = [...selected];
    if (ids.length === 0) return;
    clearNotice();
    await runTask(async () => {
      const result = await api.excludeVideos(ids);
      if (result.changed < result.requested) {
        setNotice(
          `${result.requested - result.changed} selected videos were already merged or removed.`,
        );
      }
    });
  }

  async function onRestore(): Promise<void> {
    const ids = [...selected];
    if (ids.length === 0) return;
    clearNotice();
    await runTask(async () => {
      await api.restoreVideos(ids);
    });
  }

  async function undoEdit(token?: string): Promise<void> {
    if (editorDirtyRef.current || scanBusyRef.current || undoBusyRef.current) return;
    const currentEditingIds = editingIdsRef.current;
    const currentSelected = selectedRef.current;
    undoBusyRef.current = true;
    setUndoBusy(true);
    setLoadError(null);
    try {
      const result = await api.undoLastEdit(token);
      if (!result) {
        focusEditNoticeRef.current = true;
        setEditNotice({ message: 'Nothing to undo', canUndo: false });
        return;
      }
      if (result.status === 'stale') {
        focusEditNoticeRef.current = true;
        setEditNotice({
          message: 'That save is no longer the latest edit and cannot be undone here.',
          canUndo: false,
        });
        return;
      }
      const suffix = `${result.skipped ? ` · ${result.skipped} unavailable` : ''}${result.conflicts ? ` · ${result.conflicts} ${result.conflicts === 1 ? 'conflict' : 'conflicts'}` : ''}`;
      focusEditNoticeRef.current = true;
      setEditNotice({
        message:
          result.restored === 1 && result.title
            ? `Undid edit to ${result.title}${suffix}`
            : `Undid edit to ${result.restored} ${result.restored === 1 ? 'video' : 'videos'}${suffix}`,
        canUndo: result.canUndo,
        token: result.undoToken,
        undoDescription: result.undoDescription,
      });
      if (currentEditingIds) setEditorVersion((value) => value + 1);
      try {
        await reload(currentEditingIds ?? [...currentSelected]);
        if (mainViewRef.current === 'report') {
          await refreshReport();
        }
      } catch (caught) {
        markVisibleReportOutdated();
        setLoadError(messageOf(caught));
      }
    } catch (caught) {
      markVisibleReportOutdated();
      setLoadError(messageOf(caught));
    } finally {
      undoBusyRef.current = false;
      setUndoBusy(false);
    }
  }

  return (
    <div className="shell">
      <header className="topbar">
        <div>
          <h1>Dance Library</h1>
          <p className="lede">Videos stay where they are. This catalog stores references only.</p>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            onClick={() => void onExport('csv')}
            disabled={busy || Boolean(exporting)}
          >
            {exporting === 'csv' ? 'Exporting CSV…' : 'Export CSV…'}
          </button>
          <button
            type="button"
            onClick={() => void onExport('json')}
            disabled={busy || Boolean(exporting)}
          >
            {exporting === 'json' ? 'Exporting JSON…' : 'Export JSON…'}
          </button>
          <button type="button" onClick={() => void onAdd()} disabled={busy || Boolean(exporting)}>
            Add folder
          </button>
        </div>
      </header>
      <div className="body">
        <aside className="sidebar">
          <div className="sidebar-head">
            <h2>Folders</h2>
            <button
              type="button"
              onClick={() => void onScanAll()}
              disabled={busy || !libraries?.length}
            >
              Rescan all
            </button>
          </div>
          {libraries === null ? <p role="status">Loading the catalog…</p> : null}
          {libraries && libraries.length === 0 ? (
            <p>Add a folder on this computer or on a drive you plug in.</p>
          ) : null}
          <ul className="folder-list">
            {libraries?.map((library) => (
              <li key={library.id}>
                <p className="folder-name">{library.label}</p>
                <p className="folder-path">{library.path}</p>
                <p className="folder-meta">
                  {library.availability === 'offline' ? 'Offline' : 'Online'}
                  {' · '}
                  {library.videoCount} {library.videoCount === 1 ? 'video' : 'videos'}
                  {library.missingCount > 0 ? ` · ${library.missingCount} missing` : ''}
                </p>
                {library.lastError ? <p className="folder-error">{library.lastError}</p> : null}
                <div className="folder-actions">
                  <button
                    type="button"
                    onClick={() => void onScan(library.id)}
                    disabled={busy}
                    aria-label={`Rescan ${library.label}`}
                  >
                    Rescan
                  </button>
                  <button
                    type="button"
                    onClick={() => void onRemove(library.id)}
                    disabled={busy}
                    aria-label={`Remove ${library.label}`}
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <section className="takeout-actions" aria-labelledby="takeout-heading">
            <h2 id="takeout-heading">Google Takeout</h2>
            <p>Compare an extracted Google Photos Takeout with the folders in this catalog.</p>
            <button
              ref={importTakeoutButtonRef}
              type="button"
              onClick={() => {
                reportOpenerRef.current = importTakeoutButtonRef.current;
                void onImportTakeout();
              }}
              disabled={busy}
            >
              Import Takeout folder
            </button>
            <button
              ref={openReportButtonRef}
              type="button"
              onClick={() => {
                reportOpenerRef.current = openReportButtonRef.current;
                void onOpenReport();
              }}
              disabled={busy || Boolean(editingIds)}
            >
              Open consolidation report
            </button>
          </section>
          <Playlists
            api={api}
            selectedIds={mainView !== 'catalog' ? [] : [...selected]}
            refreshToken={playlistRefresh}
            onPlay={(entry, entries) => {
              setPlayingPlaylist({ entries, index: entries.indexOf(entry) });
              setPlaying({ id: entry.videoId, displayTitle: entry.title });
            }}
          />
        </aside>
        <main
          className="catalog"
          aria-label={mainView === 'catalog' ? 'Videos' : undefined}
          aria-labelledby={
            mainView === 'report'
              ? 'report-heading'
              : mainView === 'copy-plan'
                ? 'copy-plan-heading'
                : undefined
          }
        >
          {progress ? (
            <div className="scan">
              {progress.state === 'running' ? (
                <progress
                  value={progress.completed}
                  max={Math.max(progress.discovered, 1)}
                  aria-label="Scan progress"
                />
              ) : null}
              <p role="status">{progress.message}</p>
            </div>
          ) : null}
          {notice ? (
            <p role="status">
              {notice}
              {importedReportReady ? (
                <>
                  {' '}
                  <button
                    ref={importedReportButtonRef}
                    type="button"
                    onClick={() => void showImportedReport()}
                    disabled={busy || Boolean(editingIds)}
                  >
                    Open report
                  </button>
                </>
              ) : null}
            </p>
          ) : null}
          {editNotice ? (
            <div
              ref={editNoticeRef}
              tabIndex={-1}
              role="status"
              aria-live="polite"
              className="edit-notice"
            >
              <span>{editNotice.message}</span>
              {editNotice.canUndo ? (
                <>
                  <span aria-hidden="true"> · </span>
                  <button
                    type="button"
                    disabled={busy || undoBusy || editorDirty}
                    onClick={() => void undoEdit(editNotice.token)}
                  >
                    {editNotice.undoDescription ? `Undo ${editNotice.undoDescription}` : 'Undo'}
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
          {loadError ? <p role="alert">{loadError}</p> : null}
          {mainView === 'report' && report ? (
            <ConsolidationReportView
              report={report}
              importSummary={importSummary}
              possiblyOutdated={reportPossiblyOutdated}
              focusVersion={reportFocusVersion}
              dialogOpen={Boolean(editingIds || playing)}
              busy={busy}
              onOpenCopyPlan={onOpenCopyPlan}
              onCopyPlanOpener={(button) => {
                if (button) copyPlanOpenerRef.current = button;
              }}
              onClose={() => {
                setMainView('catalog');
                queueMicrotask(() => {
                  const opener = reportOpenerRef.current;
                  if (opener && !opener.disabled) opener.focus();
                  else catalogHeadingRef.current?.focus();
                });
              }}
            />
          ) : mainView === 'copy-plan' && copyPlan ? (
            <CopyPlanView
              api={api}
              plan={copyPlan}
              busy={busy}
              titles={
                new Map(
                  report
                    ? [
                        ...report.both,
                        ...report.driveOnly,
                        ...report.googleOnly,
                        ...report.unverified,
                      ].map((item) => [item.videoId, item.title])
                    : [],
                )
              }
              dialogOpen={Boolean(editingIds || playing)}
              possiblyOutdated={copyPlanPossiblyOutdated}
              onRebuild={rebuildPlan}
              onClose={() => {
                setMainView(report ? 'report' : 'catalog');
                setTimeout(() => {
                  if (report) copyPlanOpenerRef.current?.focus();
                  else catalogHeadingRef.current?.focus();
                }, 0);
              }}
            />
          ) : (
            <div>
              <div className="catalog-head">
                <h2 ref={catalogHeadingRef} tabIndex={-1}>
                  {heading(matchTotal, counts, catalogView, filtersAreActive(filters))}
                </h2>
                <div className="view-toggle" role="group" aria-label="Catalog">
                  <button
                    type="button"
                    aria-pressed={catalogView === 'library'}
                    onClick={() => showCatalog('library')}
                  >
                    Library
                  </button>
                  <button
                    type="button"
                    aria-pressed={catalogView === 'excluded'}
                    onClick={() => showCatalog('excluded')}
                  >
                    Excluded{counts.excluded > 0 ? ` (${counts.excluded})` : ''}
                  </button>
                </div>
                <div className="view-toggle" role="group" aria-label="Layout">
                  <button
                    type="button"
                    aria-pressed={view === 'grid'}
                    onClick={() => setView('grid')}
                  >
                    Grid
                  </button>
                  <button
                    type="button"
                    aria-pressed={view === 'list'}
                    onClick={() => setView('list')}
                  >
                    List
                  </button>
                </div>
              </div>
              <FilterBar
                facets={facets}
                value={filters}
                onChange={(next) => {
                  setFiltersAndResetPage(next);
                }}
              />
              {videos === null && !loadError ? <p role="status">Checking the runtime…</p> : null}
              {videos && videos.length > 0 ? (
                <div className="selection-bar">
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.size === videos.length}
                      onChange={() => toggleAll(videos.map((video) => video.id))}
                    />
                    Select all
                  </label>
                  {catalogView === 'library' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setEditingIds([...selected])}
                        disabled={selected.size === 0}
                      >
                        Edit{selected.size > 1 ? ` (${selected.size})` : ''}
                      </button>
                      <button
                        type="button"
                        disabled={selected.size !== 1}
                        onClick={() => {
                          const item = videos.find((v) => selected.has(v.id));
                          if (item) setPlaying(item);
                        }}
                      >
                        Play
                      </button>
                      <button
                        type="button"
                        onClick={() => void onExclude()}
                        disabled={busy || selected.size === 0}
                      >
                        Remove from library{selected.size > 0 ? ` (${selected.size})` : ''}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void onRestore()}
                      disabled={busy || selected.size === 0}
                    >
                      Restore{selected.size > 0 ? ` (${selected.size})` : ''}
                    </button>
                  )}
                </div>
              ) : null}
              {matchTotal != null && matchTotal > videoPageSize ? (
                <div className="pager">
                  <button
                    type="button"
                    onClick={() => setPage((current) => current - 1)}
                    disabled={page === 0}
                  >
                    Previous
                  </button>
                  <span>
                    Showing {page * videoPageSize + 1}–
                    {Math.min(matchTotal, (page + 1) * videoPageSize)} of {matchTotal}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPage((current) => current + 1)}
                    disabled={(page + 1) * videoPageSize >= matchTotal}
                  >
                    Next
                  </button>
                </div>
              ) : null}
              {videos && videos.length === 0 ? (
                <p className="empty">
                  {filtersAreActive(filters)
                    ? 'No videos match this search.'
                    : catalogView === 'excluded'
                      ? 'Nothing is excluded. Removed videos show up here and can be restored.'
                      : 'No videos yet. Add a folder and the scan will fill this list.'}
                </p>
              ) : null}
              {videos && videos.length > 0 ? (
                <ul
                  ref={listRef}
                  role="listbox"
                  aria-multiselectable="true"
                  className={view === 'grid' ? 'video-grid' : 'video-list'}
                >
                  {videos.map((video, index) => (
                    <VideoCard
                      key={video.id}
                      video={video}
                      selected={selected.has(video.id)}
                      index={index}
                      onToggle={() => toggleOne(video.id)}
                      onSelect={(event) => selectVideo(video.id, index, event)}
                    />
                  ))}
                </ul>
              ) : null}
            </div>
          )}
        </main>
      </div>
      {editingIds ? (
        <DetailPanel
          key={`${editingIds.join(',')}:${editorVersion}`}
          api={api}
          ids={editingIds}
          onClose={() => {
            setEditorDirty(false);
            setEditingIds(null);
            setTimeout(() => {
              const selectedItem =
                listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
              if (selectedItem) selectedItem.focus();
              else if (importedReportReadyRef.current) importedReportButtonRef.current?.focus();
              else catalogHeadingRef.current?.focus();
            });
          }}
          onDirtyChange={setEditorDirty}
          onSaved={async (count, token) => {
            await reload(editingIds);
            setEditNotice({
              message: `Saved ${count} ${count === 1 ? 'video' : 'videos'}`,
              canUndo: true,
              token,
            });
          }}
        />
      ) : null}
      {playing ? (
        <Player
          api={api}
          video={playing}
          playlist={
            playingPlaylist
              ? {
                  ...playingPlaylist,
                  onChange: (index) => {
                    setPlayingPlaylist((current) => {
                      const next = current?.entries[index];
                      if (!current || !next?.available) return current;
                      setPlaying({ id: next.videoId, displayTitle: next.title });
                      return { ...current, index };
                    });
                  },
                  onEntryUpdate: (updated) => {
                    setPlayingPlaylist((current) =>
                      current
                        ? {
                            ...current,
                            entries: current.entries.map((entry) =>
                              entry.id === updated.id ? updated : entry,
                            ),
                          }
                        : current,
                    );
                    setPlaylistRefresh((value) => value + 1);
                  },
                }
              : undefined
          }
          onClose={() => {
            setPlaying(null);
            setPlayingPlaylist(null);
            setPlaylistRefresh((value) => value + 1);
          }}
        />
      ) : null}
      <footer>
        <p className="policy">
          References only. This app never moves, modifies, or deletes video files.
        </p>
        <p className={healthError ? 'bad' : 'runtime'}>{runtimeLine(health, healthError)}</p>
        {healthError ? <p role="alert">{healthError}</p> : null}
      </footer>
    </div>
  );
}

const reportBuckets: {
  key: keyof Pick<ConsolidationReport, 'both' | 'driveOnly' | 'googleOnly' | 'unverified'>;
  title: string;
  description: string;
}[] = [
  {
    key: 'both',
    title: 'Both',
    description:
      'Verified in Google Takeout and on a drive; Downloads or Desktop copies may still need durable storage.',
  },
  {
    key: 'driveOnly',
    title: 'Drive only',
    description:
      'Verified on a drive, but with no verified Google Takeout copy; Downloads or Desktop copies may still need durable storage.',
  },
  {
    key: 'googleOnly',
    title: 'Google only',
    description:
      'Verified in Google Takeout; items without durable storage may need copying in a later approved plan.',
  },
  {
    key: 'unverified',
    title: 'Unverified',
    description: 'Copy identity and copy need are unknown. These are not ready to copy.',
  },
];

function ConsolidationReportView({
  report,
  importSummary,
  possiblyOutdated,
  focusVersion,
  dialogOpen,
  busy,
  onOpenCopyPlan,
  onCopyPlanOpener,
  onClose,
}: {
  report: ConsolidationReport;
  importSummary: Pick<TakeoutImportResult, 'scan' | 'sidecarsRead' | 'albumReferences'> | null;
  possiblyOutdated: boolean;
  focusVersion: number;
  dialogOpen: boolean;
  busy: boolean;
  onOpenCopyPlan: () => Promise<void>;
  onCopyPlanOpener: (button: HTMLButtonElement | null) => void;
  onClose: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusedVersionRef = useRef(-1);
  useEffect(() => {
    if (dialogOpen || focusedVersionRef.current === focusVersion) return;
    focusedVersionRef.current = focusVersion;
    headingRef.current?.focus();
  }, [dialogOpen, focusVersion]);
  const incomplete = Boolean(
    importSummary && (importSummary.scan.errors || importSummary.scan.offline),
  );
  return (
    <div className="consolidation-report">
      <div className="catalog-head">
        <div>
          <h2 ref={headingRef} tabIndex={-1} id="report-heading">
            Consolidation report
          </h2>
          <p className="report-intro">Report only. No files are copied or changed.</p>
        </div>
        <div className="report-actions">
          <button
            ref={onCopyPlanOpener}
            type="button"
            onClick={() => void onOpenCopyPlan()}
            disabled={busy || dialogOpen}
          >
            Review copy plan
          </button>
          <button type="button" onClick={onClose}>
            Back to videos
          </button>
        </div>
      </div>
      {possiblyOutdated ? (
        <p className="report-stale" role="status">
          Report data may be out of date.
        </p>
      ) : null}
      {importSummary ? (
        <p
          className={`import-summary${incomplete ? ' import-summary-incomplete' : ''}`}
          role={incomplete ? 'alert' : 'status'}
        >
          Import summary: {importSummary.scan.discovered} files found · {importSummary.sidecarsRead}{' '}
          sidecars read · {importSummary.albumReferences} album references ·{' '}
          {importSummary.scan.errors} errors · {importSummary.scan.offline} offline
          {importSummary.scan.offline
            ? ' · Offline Takeout folders use earlier catalog data in this report.'
            : ''}
        </p>
      ) : null}
      <div className="report-buckets">
        {reportBuckets.map((bucket) => (
          <section
            key={bucket.key}
            className={`report-bucket${bucket.key === 'unverified' ? ' report-unverified' : ''}`}
            aria-labelledby={`report-${bucket.key}`}
          >
            <h3 id={`report-${bucket.key}`}>
              {bucket.title} <span className="report-count">{report.counts[bucket.key]}</span>
            </h3>
            <p>{bucket.description}</p>
            {report[bucket.key].length ? (
              <ul>
                {report[bucket.key].map((item) => (
                  <ReportItem
                    key={item.videoId}
                    item={item}
                    unverified={bucket.key === 'unverified'}
                  />
                ))}
              </ul>
            ) : (
              <p className="empty">No items.</p>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

const copyReasonLabels: Record<CopyPlanReason, string> = {
  'google-only': 'Only a verified Google Takeout copy is available.',
  'temp-only': 'Verified copies are only in Downloads, Desktop, or temporary storage.',
  'verified-durable-copy': 'A verified durable copy already exists.',
  'identical-destination': 'Identical content is already at the planned destination.',
  'identical-verified-copy': 'An identical verified copy is already in the managed library.',
  'verification-unknown': 'Identity could not be verified; this clip is not ready to copy.',
  'source-unavailable': 'The source is offline or unreadable; this clip is not ready to copy.',
};

function CopyPlanView({
  api,
  plan,
  busy,
  titles,
  dialogOpen,
  possiblyOutdated,
  onRebuild,
  onClose,
}: {
  api: DanceLibraryApi;
  plan: CopyDryRunPlan;
  busy: boolean;
  titles: ReadonlyMap<string, string>;
  dialogOpen: boolean;
  possiblyOutdated: boolean;
  onRebuild: () => Promise<CopyDryRunPlan | null>;
  onClose: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const changeFolderButtonRef = useRef<HTMLButtonElement>(null);
  const [folder, setFolder] = useState(plan.libraryPath);
  const [changing, setChanging] = useState(false);
  const [pathError, setPathError] = useState<string | null>(null);
  const [rebuildError, setRebuildError] = useState<string | null>(null);
  const focusedHeadingRef = useRef(false);
  useEffect(() => {
    if (dialogOpen || focusedHeadingRef.current) return;
    focusedHeadingRef.current = true;
    headingRef.current?.focus();
  }, [dialogOpen]);
  useEffect(() => setFolder(plan.libraryPath), [plan.libraryPath]);
  useEffect(() => setRebuildError(null), [busy, plan]);

  async function changeFolder(): Promise<void> {
    setChanging(true);
    setPathError(null);
    setRebuildError(null);
    try {
      const resolved = await api.setManagedLibraryPath(folder);
      setFolder(resolved);
      try {
        await onRebuild();
      } catch (caught) {
        setRebuildError(messageOf(caught));
      }
    } catch (caught) {
      setPathError(messageOf(caught));
    } finally {
      setChanging(false);
      setTimeout(() => changeFolderButtonRef.current?.focus(), 0);
    }
  }

  async function rebuildDisplayedPlan(): Promise<void> {
    setRebuildError(null);
    try {
      await onRebuild();
    } catch (caught) {
      setRebuildError(messageOf(caught));
    }
  }

  const enoughSpaceMessage =
    plan.candidates.length === 0
      ? 'Nothing needs copying.'
      : plan.freeBytes == null
        ? 'Free space is unknown. Space must be checked before copying can be offered.'
        : plan.hasEnoughSpace
          ? 'Enough space is available, including 100 MiB of safety headroom.'
          : 'Not enough space. The plan requires its copy total plus 100 MiB of safety headroom.';
  return (
    <div className="consolidation-report copy-plan">
      <div className="catalog-head">
        <div>
          <h2 ref={headingRef} tabIndex={-1} id="copy-plan-heading">
            Copy plan review
          </h2>
          <p className="report-intro">Review only. Copying will be added in a later step.</p>
        </div>
        <button type="button" onClick={onClose}>
          Back to report
        </button>
      </div>
      <section className="copy-plan-library" aria-labelledby="copy-plan-library-heading">
        <h3 id="copy-plan-library-heading">Managed library folder</h3>
        <p>Future approved copies will go into this folder.</p>
        <p className="file-path">Plan built for: {plan.libraryPath}</p>
        <form
          className="copy-plan-path"
          onSubmit={(event) => {
            event.preventDefault();
            void changeFolder();
          }}
        >
          <label htmlFor="managed-library-path">Folder path</label>
          <input
            id="managed-library-path"
            value={folder}
            onChange={(event) => setFolder(event.target.value)}
            disabled={busy || changing}
          />
          <button ref={changeFolderButtonRef} type="submit" disabled={busy || changing}>
            {changing ? 'Changing folder…' : 'Change folder'}
          </button>
        </form>
        {pathError ? <p role="alert">{pathError}</p> : null}
      </section>
      {possiblyOutdated ? (
        <p className="report-stale" role="status">
          This plan may be out of date.{' '}
          <button
            type="button"
            disabled={busy || changing}
            onClick={() => void rebuildDisplayedPlan()}
          >
            Rebuild plan
          </button>
        </p>
      ) : null}
      {rebuildError ? <p role="alert">{rebuildError}</p> : null}
      <section
        className={`copy-plan-summary${plan.candidates.length > 0 && !plan.hasEnoughSpace ? ' report-stale' : ''}`}
      >
        <p role="status" aria-label="Plan totals">
          <strong>
            {plan.candidates.length} {plan.candidates.length === 1 ? 'clip' : 'clips'}
          </strong>{' '}
          would be copied · {formatBytes(plan.totalBytes)} total
        </p>
        <p>Free space: {plan.freeBytes == null ? 'Unknown' : formatBytes(plan.freeBytes)}</p>
        <p>{enoughSpaceMessage}</p>
      </section>
      <div className="report-buckets">
        <CopyPlanBucket
          title="Would be copied"
          items={plan.candidates}
          titles={titles}
          empty="No clips need copying. The plan is complete."
        />
        <CopyPlanBucket
          title="Skipped"
          items={plan.skips}
          titles={titles}
          empty="No clips were skipped."
          skipped
        />
      </div>
    </div>
  );
}

function CopyPlanBucket({
  title,
  items,
  titles,
  empty,
  skipped = false,
}: {
  title: string;
  items: CopyPlanItem[];
  titles: ReadonlyMap<string, string>;
  empty: string;
  skipped?: boolean;
}) {
  const id = `copy-plan-${skipped ? 'skips' : 'candidates'}`;
  return (
    <section className={`report-bucket${skipped ? ' report-unverified' : ''}`} aria-labelledby={id}>
      <h3 id={id}>
        {title} <span className="report-count">{items.length}</span>
      </h3>
      {items.length ? (
        <ul>
          {items.map((item) => (
            <li key={item.videoId}>
              <strong>{titles.get(item.videoId) ?? fileName(item.sourcePath)}</strong>
              <p>
                Source: <span className="file-path">{item.sourcePath}</span>
              </p>
              <p>
                Planned destination: <span className="file-path">{item.plannedDestination}</span>
              </p>
              <p>Size: {formatBytes(item.sizeBytes)}</p>
              <p>{copyReasonLabels[item.reason]}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">{empty}</p>
      )}
    </section>
  );
}

function fileName(value: string): string {
  return value.split(/[\\/]/).at(-1) || value;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes / 1024;
  let unit = units[0]!;
  for (let index = 1; value >= 1024 && index < units.length; index += 1) {
    value /= 1024;
    unit = units[index]!;
  }
  const decimals = value >= 10 ? 1 : 2;
  if (Number(value.toFixed(decimals)) >= 1024 && unit !== units.at(-1)) {
    value /= 1024;
    unit = units[units.indexOf(unit) + 1]!;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${unit}`;
}

function ReportItem({ item, unverified }: { item: ConsolidationItem; unverified: boolean }) {
  const copyNeedUnknown = item.wouldNeedCopying === null;
  const unmentionedSources = item.unverifiedSources.filter(
    (source) => !(copyNeedUnknown && source === 'drive' && !unverified),
  );
  return (
    <li>
      <strong>{item.title}</strong>
      {item.albumNames.length ? <p>Albums: {item.albumNames.join(' · ')}</p> : null}
      {copyNeedUnknown ? (
        <p className="unknown-copy">
          {item.unverifiedSources.includes('drive') && !unverified
            ? 'Copy need unknown — a drive copy is unverified.'
            : 'Copy need unknown — identity is unverified.'}
        </p>
      ) : null}
      {!unverified && item.hasUnverifiedCopies && unmentionedSources.length ? (
        <p className="unverified-hint">
          Also has an unverified {unmentionedSources.join(' and ').replace('takeout', 'Takeout')}{' '}
          copy.
        </p>
      ) : null}
    </li>
  );
}

function VideoCard({
  video,
  selected,
  index,
  onToggle,
  onSelect,
}: {
  video: VideoListItem;
  selected: boolean;
  index: number;
  onToggle: () => void;
  onSelect: (event: MouseEvent) => void;
}) {
  const copies = video.locations.length;
  const details = catalogDetails(video);
  return (
    <li
      role="option"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      data-video-index={index}
      className={`${video.presence === 'missing' ? 'video missing' : 'video'}${selected ? ' selected' : ''}`}
      onClick={onSelect}
    >
      <label className="select-video">
        <input
          type="checkbox"
          checked={selected}
          onClick={(event) => event.stopPropagation()}
          onChange={onToggle}
          aria-label={`Select ${video.displayTitle}`}
        />
      </label>
      {video.thumbnailUrl ? (
        <img src={video.thumbnailUrl} alt={`${video.displayTitle} thumbnail`} />
      ) : (
        <div className="thumb-fallback" aria-hidden="true">
          No preview
        </div>
      )}
      <div className="video-copy">
        <h3>{video.displayTitle}</h3>
        <p>{formatVideoMeta(video)}</p>
        {details ? <p>{details}</p> : null}
        {video.tags.length > 0 ? <p className="video-tags">{video.tags.join(' · ')}</p> : null}
        {video.favorite ? <p className="favorite">Favorite</p> : null}
        <p className="video-source">
          {copies > 1 ? `${copies} copies` : (video.locations[0]?.libraryLabel ?? 'No copies')}
          {video.presence === 'missing' ? ' · Missing' : ''}
        </p>
        {copies > 1 ? (
          <ul className="copy-list">
            {video.locations.map((location) => (
              <li key={location.id}>
                {location.presence === 'missing' ? 'Missing' : 'Online'} · {location.path}
              </li>
            ))}
          </ul>
        ) : null}
        {video.metadataError ? <p className="video-error">{video.metadataError}</p> : null}
      </div>
    </li>
  );
}

function heading(
  matchTotal: number | null,
  counts: VideoCounts,
  catalogView: CatalogView,
  filtered: boolean,
): string {
  if (matchTotal == null) return 'Videos';
  const noun = matchTotal === 1 ? 'video' : 'videos';
  const libraryTotal = catalogView === 'excluded' ? counts.excluded : counts.visible;
  if (!filtered || matchTotal === libraryTotal) return `${matchTotal} ${noun}`;
  const totalNoun = libraryTotal === 1 ? 'video' : 'videos';
  return `${matchTotal} of ${libraryTotal} ${totalNoun}`;
}

function useDebounced(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (value === debounced) return;
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs, debounced]);
  return debounced;
}

function catalogDetails(video: VideoListItem): string | null {
  const parts = [
    video.videoType ? videoTypeLabels[video.videoType] : null,
    video.styleName,
    video.level,
    video.instructors.length > 0 ? video.instructors.join(', ') : null,
  ].filter((part): part is string => part != null && part.length > 0);
  return parts.length > 0 ? parts.join(' · ') : null;
}

function runtimeLine(health: AppHealth | null, healthError: string | null): string {
  if (healthError) return `Runtime check failed: ${healthError}`;
  if (!health) return 'Checking the runtime…';
  const database = health.database.ok
    ? `Database schema ${health.database.schemaVersion}`
    : `Database failed: ${health.database.error ?? 'unknown error'}`;
  const ffprobe = health.ffprobe.ok
    ? `ffprobe ${health.ffprobe.version}`
    : `ffprobe failed: ${health.ffprobe.error}`;
  return `${database} · ${ffprobe}`;
}

function skippedMessage(result: AddLibrariesResult): string | null {
  if (result.skipped.length === 0) return null;
  return result.skipped.map((item) => item.message).join(' ');
}

function messageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}
