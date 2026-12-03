import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  AUTO_UPDATE_ENABLED,
  autoUpdateStatus,
  initAutoUpdate,
  UPDATE_REPOSITORY,
} from './autoUpdate';

const electronMock = vi.hoisted(() => ({
  imported: false,
  setFeedURL: vi.fn(),
  checkForUpdates: vi.fn(),
}));

vi.mock('electron', () => {
  electronMock.imported = true;
  return {
    app: { getVersion: vi.fn(() => '0.0.1') },
    autoUpdater: electronMock,
  };
});

describe('autoUpdate', () => {
  it('stays disabled until release publishing exists', () => {
    expect(AUTO_UPDATE_ENABLED).toBe(false);
    expect(autoUpdateStatus).toBe('disabled');
    expect(UPDATE_REPOSITORY).toEqual({ owner: 'Technologic101', repo: 'dance-library' });
  });

  it('returns without loading or contacting the updater while disabled', async () => {
    await expect(initAutoUpdate()).resolves.toBeUndefined();
    expect(electronMock.imported).toBe(false);
    expect(electronMock.setFeedURL).not.toHaveBeenCalled();
    expect(electronMock.checkForUpdates).not.toHaveBeenCalled();
  });

  it('keeps updater calls behind the disabled switch and out of startup', () => {
    const source = readFileSync(new URL('./autoUpdate.ts', import.meta.url), 'utf8');
    const startup = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/if \(!AUTO_UPDATE_ENABLED\) return/);
    expect(source).toContain('setFeedURL');
    expect(source).toContain('checkForUpdates');
    expect(startup).not.toContain('setFeedURL');
    expect(startup).not.toContain('checkForUpdates');
  });
});
