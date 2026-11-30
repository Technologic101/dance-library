// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DanceLibraryApi, PlaylistEntry } from '../shared/api';
import { Playlists } from './Playlists';

afterEach(cleanup);

describe('practice playlists', () => {
  it('does not restore stale entries after Choose is selected', async () => {
    let resolveEntries!: (entries: PlaylistEntry[]) => void;
    const pending = new Promise<PlaylistEntry[]>((resolve) => (resolveEntries = resolve));
    const api = {
      listPlaylists: vi.fn(async () => [
        { id: 'playlist-1', name: 'Practice', createdAt: 'x', updatedAt: 'x' },
      ]),
      listPlaylistEntries: vi.fn(() => pending),
    } as unknown as DanceLibraryApi;
    render(<Playlists api={api} selectedIds={[]} onPlay={vi.fn()} />);
    const select = await screen.findByRole('combobox', { name: /Playlist/ });
    fireEvent.change(select, { target: { value: 'playlist-1' } });
    await waitFor(() => expect(api.listPlaylistEntries).toHaveBeenCalledWith('playlist-1'));
    fireEvent.change(select, { target: { value: '' } });
    await act(async () => {
      resolveEntries([
        {
          id: 'entry-1',
          playlistId: 'playlist-1',
          position: 0,
          videoId: 'video-1',
          loopA: null,
          loopB: null,
          speed: null,
          title: 'Stale lesson',
          available: 1,
        },
      ]);
      await pending;
    });
    expect(screen.queryByRole('button', { name: 'Stale lesson' })).not.toBeInTheDocument();
  });
});
