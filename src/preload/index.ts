import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IpcChannels, type DanceLibraryApi, type ScanProgress } from '../shared/api';

const api: DanceLibraryApi = {
  getHealth: () => ipcRenderer.invoke(IpcChannels.getHealth),
  notifyViewReady: () => ipcRenderer.invoke(IpcChannels.viewReady),
  listLibraries: () => ipcRenderer.invoke(IpcChannels.listLibraries),
  listVideos: (options) =>
    ipcRenderer.invoke(IpcChannels.listVideos, options ?? { excluded: false }),
  listFacets: (options) =>
    ipcRenderer.invoke(IpcChannels.listFacets, options ?? { excluded: false }),
  countVideos: () => ipcRenderer.invoke(IpcChannels.countVideos),
  addLibraries: () => ipcRenderer.invoke(IpcChannels.addLibraries),
  removeLibrary: (libraryId) => ipcRenderer.invoke(IpcChannels.removeLibrary, libraryId),
  excludeVideos: (videoIds) => ipcRenderer.invoke(IpcChannels.excludeVideos, videoIds),
  restoreVideos: (videoIds) => ipcRenderer.invoke(IpcChannels.restoreVideos, videoIds),
  getVideoDetails: (videoId) => ipcRenderer.invoke(IpcChannels.getVideoDetails, videoId),
  updateVideo: (videoId, patch) => ipcRenderer.invoke(IpcChannels.updateVideo, videoId, patch),
  bulkUpdateVideos: (videoIds, patch) =>
    ipcRenderer.invoke(IpcChannels.bulkUpdateVideos, videoIds, patch),
  undoLastEdit: (token) => ipcRenderer.invoke(IpcChannels.undoLastEdit, ...(token ? [token] : [])),
  searchCatalogValues: (kind, query) =>
    ipcRenderer.invoke(IpcChannels.searchCatalogValues, kind, query),
  createCatalogValue: (kind, name) =>
    ipcRenderer.invoke(IpcChannels.createCatalogValue, kind, name),
  linkLessonDemo: (lessonId, demoId) =>
    ipcRenderer.invoke(IpcChannels.linkLessonDemo, lessonId, demoId),
  unlinkLessonDemo: (lessonId, demoId) =>
    ipcRenderer.invoke(IpcChannels.unlinkLessonDemo, lessonId, demoId),
  scanLibrary: (libraryId) => ipcRenderer.invoke(IpcChannels.scanLibrary, libraryId),
  scanAll: () => ipcRenderer.invoke(IpcChannels.scanAll),
  importTakeout: () => ipcRenderer.invoke(IpcChannels.importTakeout),
  getConsolidationReport: () => ipcRenderer.invoke(IpcChannels.consolidationReport),
  getManagedLibraryPath: () => ipcRenderer.invoke(IpcChannels.getManagedLibraryPath),
  setManagedLibraryPath: (folder) => ipcRenderer.invoke(IpcChannels.setManagedLibraryPath, folder),
  buildCopyDryRunPlan: () => ipcRenderer.invoke(IpcChannels.buildCopyDryRunPlan),
  exportCatalog: (format) => ipcRenderer.invoke(IpcChannels.exportCatalog, format),
  listSuggestions: (id) => ipcRenderer.invoke(IpcChannels.listSuggestions, id),
  dismissSuggestion: (id, field, value) =>
    ipcRenderer.invoke(IpcChannels.dismissSuggestion, id, field, value),
  getPlaybackSource: (id) => ipcRenderer.invoke(IpcChannels.getPlaybackSource, id),
  listBookmarks: (id) => ipcRenderer.invoke(IpcChannels.listBookmarks, id),
  addBookmark: (id, time, label) => ipcRenderer.invoke(IpcChannels.addBookmark, id, time, label),
  updateBookmark: (id, time, label) =>
    ipcRenderer.invoke(IpcChannels.updateBookmark, id, time, label),
  deleteBookmark: (id) => ipcRenderer.invoke(IpcChannels.deleteBookmark, id),
  listPlaylists: () => ipcRenderer.invoke(IpcChannels.listPlaylists),
  createPlaylist: (name) => ipcRenderer.invoke(IpcChannels.createPlaylist, name),
  renamePlaylist: (id, name) => ipcRenderer.invoke(IpcChannels.renamePlaylist, id, name),
  deletePlaylist: (id) => ipcRenderer.invoke(IpcChannels.deletePlaylist, id),
  listPlaylistEntries: (id) => ipcRenderer.invoke(IpcChannels.listPlaylistEntries, id),
  addPlaylistEntries: (id, videoIds) =>
    ipcRenderer.invoke(IpcChannels.addPlaylistEntries, id, videoIds),
  removePlaylistEntry: (id) => ipcRenderer.invoke(IpcChannels.removePlaylistEntry, id),
  movePlaylistEntry: (id, delta) => ipcRenderer.invoke(IpcChannels.movePlaylistEntry, id, delta),
  setPlaylistEntryLoop: (id, a, b, speed) =>
    ipcRenderer.invoke(IpcChannels.setPlaylistEntryLoop, id, a, b, speed),
  onScanProgress(listener) {
    const wrapped = (_event: IpcRendererEvent, progress: ScanProgress) => listener(progress);
    ipcRenderer.on(IpcChannels.scanProgress, wrapped);
    return () => {
      ipcRenderer.removeListener(IpcChannels.scanProgress, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('danceLibrary', api);
