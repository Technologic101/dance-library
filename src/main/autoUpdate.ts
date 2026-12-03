/** The one switch between the wired GitHub Releases path and the safe default. */
export const AUTO_UPDATE_ENABLED = false as const;

export const UPDATE_REPOSITORY = {
  owner: 'Technologic101',
  repo: 'dance-library',
} as const;

export const autoUpdateStatus = 'disabled' as const;

export type AutoUpdateStatus = typeof autoUpdateStatus;

/**
 * Configure Electron's free update service when releases are ready. The
 * disabled path returns before even loading Electron's updater module.
 */
export async function initAutoUpdate(): Promise<void> {
  if (!AUTO_UPDATE_ENABLED) return;

  const { app, autoUpdater } = await import('electron');
  const version = app.getVersion();
  autoUpdater.setFeedURL({
    url: `https://update.electronjs.org/${UPDATE_REPOSITORY.owner}/${UPDATE_REPOSITORY.repo}/${process.platform}-${process.arch}/${version}`,
  });
  await autoUpdater.checkForUpdates();
}
