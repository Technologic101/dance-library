// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DanceLibraryApi, PlaybackSource, PlaylistEntry } from '../shared/api';
import { Player } from './Player';

const video = { id: 'video-1', displayTitle: 'Basic lesson' };

function api(
  source: PlaybackSource = {
    status: 'ready',
    url: 'dl-media://location/location-1',
    filename: 'basic.mp4',
    location: '/Dance/basic.mp4',
    frameRate: 25,
  },
): DanceLibraryApi {
  return {
    getPlaybackSource: vi.fn(async () => source),
    listBookmarks: vi.fn(async () => []),
    addBookmark: vi.fn(async (videoId, timeSeconds, label) => ({
      id: 'bookmark-1',
      videoId,
      timeSeconds,
      label,
      createdAt: '2025-01-01T00:00:00.000Z',
    })),
    deleteBookmark: vi.fn(async () => undefined),
    setPlaylistEntryLoop: vi.fn(async () => undefined),
  } as unknown as DanceLibraryApi;
}

async function renderPlayer(mockApi = api(), extra: Partial<ComponentProps<typeof Player>> = {}) {
  render(<Player api={mockApi} video={video} onClose={vi.fn()} {...extra} />);
  return await waitFor(() => {
    const element = screen
      .getByRole('dialog', { name: 'Practice Basic lesson' })
      .querySelector('video');
    if (!element) throw new Error('video not loaded');
    return element;
  });
}

afterEach(cleanup);

beforeEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: vi.fn(async () => undefined),
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'preservesPitch', {
    configurable: true,
    writable: true,
    value: true,
  });
});

describe('practice player interactions', () => {
  it('clamps speed keys, toggles pitch, and mirrors only the video', async () => {
    const media = await renderPlayer();
    for (let i = 0; i < 10; i++) fireEvent.keyDown(window, { key: '[' });
    expect(media.playbackRate).toBe(0.25);
    for (let i = 0; i < 20; i++) fireEvent.keyDown(window, { key: ']' });
    expect(media.playbackRate).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: 'Keep pitch' }));
    expect(media.preservesPitch).toBe(false);
    const mirror = screen.getByRole('button', { name: 'Mirror' });
    fireEvent.click(mirror);
    expect(mirror).toHaveAttribute('aria-pressed', 'true');
    expect(media).toHaveStyle({ transform: 'scaleX(-1)' });
  });

  it('sets, rejects, clears, and enforces an A-B loop', async () => {
    const media = await renderPlayer();
    media.currentTime = 5;
    fireEvent.click(screen.getByRole('button', { name: 'Set A' }));
    media.currentTime = 4;
    fireEvent.click(screen.getByRole('button', { name: 'Set B' }));
    expect(screen.getByText(/Loop end must be after/)).toBeInTheDocument();
    media.currentTime = 8;
    fireEvent.click(screen.getByRole('button', { name: 'Set B' }));
    media.currentTime = 8;
    fireEvent.timeUpdate(media);
    expect(media.currentTime).toBe(5);
    fireEvent.click(screen.getByRole('button', { name: 'Clear loop' }));
    expect(screen.getByText(/Loop cleared/)).toBeInTheDocument();
  });

  it('pauses then steps by indexed fps and by the 1/30 fallback', async () => {
    let media = await renderPlayer();
    media.currentTime = 1;
    fireEvent.click(screen.getByRole('button', { name: 'Next frame' }));
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect(media.currentTime).toBeCloseTo(1.04);
    cleanup();
    media = await renderPlayer(
      api({
        status: 'ready',
        url: 'dl-media://location/x',
        filename: 'x.mp4',
        location: '/x.mp4',
        frameRate: null,
      }),
    );
    media.currentTime = 1;
    fireEvent.click(screen.getByRole('button', { name: 'Next frame' }));
    expect(media.currentTime).toBeCloseTo(1 + 1 / 30);
  });

  it('ignores shortcuts while typing and Ctrl/Cmd+B adds a bookmark', async () => {
    const mockApi = api();
    const media = await renderPlayer(mockApi);
    media.currentTime = 12;
    const input = screen.getByLabelText('Label');
    fireEvent.change(input, { target: { value: 'basic step' } });
    fireEvent.keyDown(input, { key: 'm' });
    expect(screen.getByRole('button', { name: 'Mirror' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    await waitFor(() =>
      expect(mockApi.addBookmark).toHaveBeenCalledWith('video-1', 12, 'basic step'),
    );
  });

  it('seeks when a bookmark is clicked or activated with Enter', async () => {
    const mockApi = api();
    vi.mocked(mockApi.listBookmarks).mockResolvedValue([
      { id: 'b', videoId: 'video-1', timeSeconds: 9, label: 'Turn', createdAt: 'x' },
    ]);
    const media = await renderPlayer(mockApi);
    const mark = await screen.findByRole('button', { name: /0:09 Turn/ });
    fireEvent.keyDown(mark, { key: 'Enter' });
    expect(media.currentTime).toBe(9);
    media.currentTime = 0;
    fireEvent.click(mark);
    expect(media.currentTime).toBe(9);
  });

  it('applies playlist segments and navigates with ended, N, and P', async () => {
    const entries: PlaylistEntry[] = [
      {
        id: 'e1',
        playlistId: 'p',
        position: 0,
        videoId: 'video-1',
        loopA: null,
        loopB: null,
        speed: null,
        title: 'One',
        available: 1,
      },
      {
        id: 'e2',
        playlistId: 'p',
        position: 1,
        videoId: 'video-2',
        loopA: 2,
        loopB: 4,
        speed: 1.5,
        title: 'Two',
        available: 1,
      },
    ];
    const changed = vi.fn();
    const media = await renderPlayer(api(), { playlist: { entries, index: 0, onChange: changed } });
    fireEvent.ended(media);
    expect(changed).toHaveBeenCalledWith(1);
    fireEvent.keyDown(window, { key: 'N', shiftKey: true });
    expect(changed).toHaveBeenCalledWith(1);
    cleanup();
    const segmented = await renderPlayer(api(), {
      playlist: { entries, index: 1, onChange: changed },
    });
    fireEvent.loadedMetadata(segmented);
    expect(segmented.currentTime).toBe(2);
    expect(segmented.playbackRate).toBe(1.5);
    expect(screen.getByText(/A 2.00s.*B 4.00s/)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'p' });
    expect(changed).toHaveBeenCalledWith(0);
  });

  it('shows offline volume and unsupported-format messages', async () => {
    render(
      <Player
        api={api({ status: 'offline', label: 'Archive SSD', labelKind: 'drive' })}
        video={video}
        onClose={vi.fn()}
      />,
    );
    expect(await screen.findByText(/Drive “Archive SSD” isn't connected/)).toBeInTheDocument();
    cleanup();
    const media = await renderPlayer();
    Object.defineProperty(media, 'error', { configurable: true, value: { code: 4 } });
    fireEvent.error(media);
    expect(
      await screen.findByText(/Can't play this format.*basic\.mp4.*\/Dance\/basic\.mp4/),
    ).toBeInTheDocument();
  });
});
