import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AUTO_UPDATE_ENABLED,
  autoUpdateStatus,
  initAutoUpdate,
  UPDATE_REPOSITORY,
} from './autoUpdate';

describe('autoUpdate', () => {
  it('stays disabled until release publishing exists', () => {
    expect(AUTO_UPDATE_ENABLED).toBe(false);
    expect(autoUpdateStatus).toBe('disabled');
    expect(UPDATE_REPOSITORY).toEqual({ owner: 'Technologic101', repo: 'dance-library' });
  });

  it('returns without loading or contacting the updater while disabled', async () => {
    await expect(initAutoUpdate()).resolves.toBeUndefined();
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
