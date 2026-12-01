// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    updateBookmark: vi.fn(async (id, timeSeconds, label) => ({
      id,
      videoId: 'video-1',
      timeSeconds,
      label,
      createdAt: 'x',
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

  it('clears B when A moves to or past it and restarts an active loop on ended', async () => {
    const media = await renderPlayer();
    media.currentTime = 5;
    fireEvent.click(screen.getByRole('button', { name: 'Set A' }));
    media.currentTime = 8;
    fireEvent.click(screen.getByRole('button', { name: 'Set B' }));
    media.currentTime = 8;
    fireEvent.click(screen.getByRole('button', { name: 'Set A' }));
    expect(screen.getByText(/A 8.00s/)).toBeInTheDocument();
    expect(screen.queryByText(/B 8.00s/)).not.toBeInTheDocument();
    media.currentTime = 10;
    fireEvent.click(screen.getByRole('button', { name: 'Set B' }));
    media.currentTime = 10;
    fireEvent.ended(media);
    expect(media.currentTime).toBe(8);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
  });

  it('cancels the only frame loop when cleared or B changes', async () => {
    const callbacks = new Map<number, () => void>();
    let next = 0;
    Object.defineProperties(HTMLVideoElement.prototype, {
      requestVideoFrameCallback: {
        configurable: true,
        value: vi.fn((callback: () => void) => {
          callbacks.set(++next, callback);
          return next;
        }),
      },
      cancelVideoFrameCallback: {
        configurable: true,
        value: vi.fn((id: number) => callbacks.delete(id)),
      },
    });
    try {
      const media = await renderPlayer();
      media.currentTime = 5;
      fireEvent.click(screen.getByRole('button', { name: 'Set A' }));
      media.currentTime = 8;
      fireEvent.click(screen.getByRole('button', { name: 'Set B' }));
      for (let index = 0; index < 20; index += 1) fireEvent.timeUpdate(media);
      expect(callbacks).toHaveLength(1);
      const oldFrames = [...callbacks.values()];
      fireEvent.click(screen.getByRole('button', { name: 'Clear loop' }));
      media.currentTime = 9;
      oldFrames.forEach((callback) => callback());
      expect(media.currentTime).toBe(9);
    } finally {
      cleanup();
      delete (HTMLVideoElement.prototype as Partial<HTMLVideoElement>).requestVideoFrameCallback;
      delete (HTMLVideoElement.prototype as Partial<HTMLVideoElement>).cancelVideoFrameCallback;
    }
  });

  it('controls the full timeline and displays loop markers', async () => {
    const media = await renderPlayer();
    Object.defineProperty(media, 'duration', { configurable: true, value: 120 });
    media.currentTime = 30;
    fireEvent.loadedMetadata(media);
    const seek = screen.getByRole('slider', { name: 'Playback position' });
    expect(seek).toHaveAttribute('max', '120');
    expect(seek).toHaveValue('30');
    media.currentTime = 45;
    fireEvent.timeUpdate(media);
    expect(seek).toHaveValue('45');
    fireEvent.change(seek, { target: { value: '60' } });
    expect(media.currentTime).toBe(60);
    media.currentTime = 24;
    fireEvent.click(screen.getByRole('button', { name: 'Set A' }));
    media.currentTime = 72;
    fireEvent.click(screen.getByRole('button', { name: 'Set B' }));
    expect(document.querySelector('.marker-a')).toHaveStyle({ left: '20%' });
    expect(document.querySelector('.marker-b')).toHaveStyle({ left: '60%' });
    expect(document.querySelector('.loop-region')).toHaveStyle({ left: '20%', width: '40%' });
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

  it('keeps shortcuts active after range and speed controls, but not in label text', async () => {
    const media = await renderPlayer();
    const seek = screen.getByRole('slider', { name: 'Playback position' });
    fireEvent.keyDown(seek, { key: 'm' });
    expect(screen.getByRole('button', { name: 'Mirror' })).toHaveAttribute('aria-pressed', 'true');
    const speed = screen.getByRole('combobox', { name: /Speed/ });
    speed.focus();
    fireEvent.keyDown(speed, { key: ' ' });
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    fireEvent.change(speed, { target: { value: '0.5' } });
    expect(document.activeElement).toBe(speed);
    const labelInput = screen.getByLabelText('Label');
    fireEvent.keyDown(labelInput, { key: 'a' });
    expect(screen.queryByText(/A 0.00s/)).not.toBeInTheDocument();
    expect(media.playbackRate).toBe(0.5);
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

  it('edits a bookmark inline without prompt', async () => {
    const mockApi = api();
    vi.mocked(mockApi.listBookmarks)
      .mockResolvedValueOnce([
        { id: 'b', videoId: 'video-1', timeSeconds: 9, label: 'Turn', createdAt: 'x' },
      ])
      .mockResolvedValue([
        { id: 'b', videoId: 'video-1', timeSeconds: 9, label: 'Spin', createdAt: 'x' },
      ]);
    await renderPlayer(mockApi);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Turn' }));
    const input = screen.getByRole('textbox', { name: 'Edit bookmark label' });
    fireEvent.change(input, { target: { value: 'Spin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockApi.updateBookmark).toHaveBeenCalledWith('b', 9, 'Spin'));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Spin' })),
    );
  });

  it('cancels bookmark editing before Escape closes the player', async () => {
    const mockApi = api();
    const onClose = vi.fn();
    vi.mocked(mockApi.listBookmarks).mockResolvedValue([
      { id: 'b', videoId: 'video-1', timeSeconds: 9, label: 'Turn', createdAt: 'x' },
    ]);
    await renderPlayer(mockApi, { onClose });
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Turn' }));
    const input = screen.getByRole('textbox', { name: 'Edit bookmark label' });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: 'Edit bookmark label' })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Turn' })),
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('returns focus on Cancel and clears editing when the bookmark is filtered out', async () => {
    const mockApi = api();
    const onClose = vi.fn();
    vi.mocked(mockApi.listBookmarks).mockResolvedValue([
      { id: 'b', videoId: 'video-1', timeSeconds: 9, label: 'Turn', createdAt: 'x' },
    ]);
    await renderPlayer(mockApi, { onClose });
    const edit = await screen.findByRole('button', { name: 'Edit Turn' });
    fireEvent.click(edit);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(edit));
    fireEvent.click(edit);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter bookmarks' }), {
      target: { value: 'missing' },
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('clears editing when the edited bookmark is deleted', async () => {
    const mockApi = api();
    const onClose = vi.fn();
    vi.mocked(mockApi.listBookmarks)
      .mockResolvedValueOnce([
        { id: 'b', videoId: 'video-1', timeSeconds: 9, label: 'Turn', createdAt: 'x' },
      ])
      .mockResolvedValueOnce([]);
    await renderPlayer(mockApi, { onClose });
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Turn' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Turn' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete Turn' })).toBeNull());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('moves focus to the next bookmark after deleting the middle one', async () => {
    const mockApi = api();
    const turn = { id: 'a', videoId: 'video-1', timeSeconds: 4, label: 'Turn', createdAt: 'x' };
    const spin = { id: 'b', videoId: 'video-1', timeSeconds: 9, label: 'Spin', createdAt: 'x' };
    const dip = { id: 'c', videoId: 'video-1', timeSeconds: 12, label: 'Dip', createdAt: 'x' };
    vi.mocked(mockApi.listBookmarks)
      .mockResolvedValueOnce([turn, spin, dip])
      .mockResolvedValueOnce([turn, dip]);
    await renderPlayer(mockApi);
    const deleteSpin = await screen.findByRole('button', { name: 'Delete Spin' });
    deleteSpin.focus();
    fireEvent.click(deleteSpin);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Dip' })),
    );
  });

  it('focuses the previous bookmark after deleting the last and the filter after the only one', async () => {
    const mockApi = api();
    const turn = { id: 'a', videoId: 'video-1', timeSeconds: 4, label: 'Turn', createdAt: 'x' };
    const spin = { id: 'b', videoId: 'video-1', timeSeconds: 9, label: 'Spin', createdAt: 'x' };
    vi.mocked(mockApi.listBookmarks)
      .mockResolvedValueOnce([turn, spin])
      .mockResolvedValueOnce([turn])
      .mockResolvedValueOnce([]);
    await renderPlayer(mockApi);
    const deleteSpin = await screen.findByRole('button', { name: 'Delete Spin' });
    deleteSpin.focus();
    fireEvent.click(deleteSpin);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Turn' })),
    );
    const deleteTurn = screen.getByRole('button', { name: 'Delete Turn' });
    deleteTurn.focus();
    fireEvent.click(deleteTurn);
    const filter = screen.getByRole('searchbox', { name: 'Filter bookmarks' });
    await waitFor(() => expect(document.activeElement).toBe(filter));
  });

  it('focuses the filter after saving a bookmark hidden by the filter', async () => {
    const mockApi = api();
    const spin = { id: 'b', videoId: 'video-1', timeSeconds: 9, label: 'Spin', createdAt: 'x' };
    vi.mocked(mockApi.listBookmarks)
      .mockResolvedValueOnce([spin])
      .mockResolvedValueOnce([{ ...spin, label: 'Dip' }]);
    await renderPlayer(mockApi);
    const filter = screen.getByRole('searchbox', { name: 'Filter bookmarks' });
    fireEvent.change(filter, { target: { value: 'spin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Edit Spin' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit bookmark label' }), {
      target: { value: 'Dip' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(document.activeElement).toBe(filter));
  });

  it('does not steal focus when a delayed bookmark delete finishes', async () => {
    let finishDelete!: () => void;
    const pendingDelete = new Promise<void>((resolve) => (finishDelete = resolve));
    const mockApi = api();
    const mark = { id: 'b', videoId: 'video-1', timeSeconds: 9, label: 'Spin', createdAt: 'x' };
    vi.mocked(mockApi.listBookmarks).mockResolvedValueOnce([mark]).mockResolvedValueOnce([]);
    vi.mocked(mockApi.deleteBookmark).mockReturnValueOnce(pendingDelete);
    await renderPlayer(mockApi);
    const remove = await screen.findByRole('button', { name: 'Delete Spin' });
    remove.focus();
    fireEvent.click(remove);
    const label = screen.getByRole('textbox', { name: 'Label' });
    label.focus();
    await act(async () => finishDelete());
    await waitFor(() => expect(mockApi.listBookmarks).toHaveBeenCalledTimes(2));
    expect(document.activeElement).toBe(label);
  });

  it('keeps an initial load error after a bookmark is added successfully', async () => {
    const mockApi = api();
    vi.mocked(mockApi.getPlaybackSource).mockRejectedValue(new Error('source lookup failed'));
    render(<Player api={mockApi} video={video} onClose={vi.fn()} />);
    expect(await screen.findByText('source lookup failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add at current time' }));
    await waitFor(() => expect(mockApi.addBookmark).toHaveBeenCalledOnce());
    expect(screen.getByText('source lookup failed')).toBeInTheDocument();
  });

  it('clears a failed bookmark operation after the next bookmark operation succeeds', async () => {
    const mockApi = api();
    vi.mocked(mockApi.addBookmark)
      .mockRejectedValueOnce(new Error('bookmark save failed'))
      .mockResolvedValueOnce({
        id: 'bookmark-2',
        videoId: 'video-1',
        timeSeconds: 0,
        label: null,
        createdAt: 'x',
      });
    await renderPlayer(mockApi);
    const add = screen.getByRole('button', { name: 'Add at current time' });
    fireEvent.click(add);
    expect(await screen.findByText('bookmark save failed')).toBeInTheDocument();
    fireEvent.click(add);
    await waitFor(() => expect(mockApi.addBookmark).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('bookmark save failed')).not.toBeInTheDocument());
  });

  it('clears a failed loop save after the next loop save succeeds', async () => {
    const mockApi = api();
    vi.mocked(mockApi.setPlaylistEntryLoop)
      .mockRejectedValueOnce(new Error('loop save failed'))
      .mockResolvedValueOnce(undefined);
    const entry: PlaylistEntry = {
      id: 'e1',
      playlistId: 'p',
      position: 0,
      videoId: 'video-1',
      loopA: null,
      loopB: null,
      speed: null,
      title: 'First',
      available: 1,
    };
    const media = await renderPlayer(mockApi, {
      playlist: { entries: [entry], index: 0, onChange: vi.fn() },
    });
    media.currentTime = 2;
    fireEvent.click(screen.getByRole('button', { name: 'Set A' }));
    media.currentTime = 4;
    fireEvent.click(screen.getByRole('button', { name: 'Set B' }));
    const save = screen.getByRole('button', { name: 'Save loop to this entry' });
    fireEvent.click(save);
    expect(await screen.findByText('loop save failed')).toBeInTheDocument();
    fireEvent.click(save);
    await waitFor(() => expect(mockApi.setPlaylistEntryLoop).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('loop save failed')).not.toBeInTheDocument());
  });

  it('clears a failed loop operation when clearing the entry loop succeeds', async () => {
    const mockApi = api();
    vi.mocked(mockApi.setPlaylistEntryLoop)
      .mockRejectedValueOnce(new Error('loop operation failed'))
      .mockResolvedValueOnce(undefined);
    const entry: PlaylistEntry = {
      id: 'e1',
      playlistId: 'p',
      position: 0,
      videoId: 'video-1',
      loopA: 1,
      loopB: 2,
      speed: 1,
      title: 'First',
      available: 1,
    };
    await renderPlayer(mockApi, {
      playlist: { entries: [entry], index: 0, onChange: vi.fn() },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save loop to this entry' }));
    expect(await screen.findByText('loop operation failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear entry loop' }));
    await waitFor(() =>
      expect(screen.queryByText('loop operation failed')).not.toBeInTheDocument(),
    );
  });

  it('clears a failed bookmark operation when an edit succeeds', async () => {
    const mockApi = api();
    const mark = { id: 'b', videoId: 'video-1', timeSeconds: 9, label: 'Turn', createdAt: 'x' };
    vi.mocked(mockApi.listBookmarks).mockResolvedValue([mark]);
    vi.mocked(mockApi.addBookmark).mockRejectedValueOnce(new Error('bookmark operation failed'));
    await renderPlayer(mockApi);
    fireEvent.click(screen.getByRole('button', { name: 'Add at current time' }));
    expect(await screen.findByText('bookmark operation failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Turn' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.queryByText('bookmark operation failed')).not.toBeInTheDocument(),
    );
  });

  it('clears a failed bookmark operation when a delete succeeds', async () => {
    const mockApi = api();
    const mark = { id: 'b', videoId: 'video-1', timeSeconds: 9, label: 'Turn', createdAt: 'x' };
    vi.mocked(mockApi.listBookmarks).mockResolvedValueOnce([mark]).mockResolvedValueOnce([]);
    vi.mocked(mockApi.addBookmark).mockRejectedValueOnce(new Error('bookmark operation failed'));
    await renderPlayer(mockApi);
    fireEvent.click(screen.getByRole('button', { name: 'Add at current time' }));
    expect(await screen.findByText('bookmark operation failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Turn' }));
    await waitFor(() =>
      expect(screen.queryByText('bookmark operation failed')).not.toBeInTheDocument(),
    );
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

  it('reapplies speed and pitch for consecutive entries of the same video', async () => {
    const entries: PlaylistEntry[] = [
      {
        id: 'e1',
        playlistId: 'p',
        position: 0,
        videoId: 'video-1',
        loopA: 1,
        loopB: 2,
        speed: 0.5,
        title: 'First segment',
        available: 1,
      },
      {
        id: 'e2',
        playlistId: 'p',
        position: 1,
        videoId: 'video-1',
        loopA: 3,
        loopB: 4,
        speed: 0.5,
        title: 'Second segment',
        available: 1,
      },
    ];
    const props = { entries, onChange: vi.fn() };
    const view = render(
      <Player api={api()} video={video} onClose={vi.fn()} playlist={{ ...props, index: 0 }} />,
    );
    let media = await waitFor(() => {
      const element = view.container.querySelector('video');
      if (!element) throw new Error('video not loaded');
      return element;
    });
    fireEvent.click(screen.getByRole('button', { name: 'Keep pitch' }));
    fireEvent.loadedMetadata(media);
    expect(media.playbackRate).toBe(0.5);
    expect(media.preservesPitch).toBe(false);
    view.rerender(
      <Player api={api()} video={video} onClose={vi.fn()} playlist={{ ...props, index: 1 }} />,
    );
    media = await waitFor(() => {
      const element = view.container.querySelector('video');
      if (!element) throw new Error('video not loaded');
      return element;
    });
    fireEvent.loadedMetadata(media);
    expect(media.currentTime).toBe(3);
    expect(media.playbackRate).toBe(0.5);
    expect(media.preservesPitch).toBe(false);
  });

  it('preserves volume and mute across entries and Retry remounts', async () => {
    const mockApi = api();
    vi.mocked(mockApi.getPlaybackSource)
      .mockResolvedValueOnce({
        status: 'ready',
        url: 'dl-media://location/location-1',
        filename: 'basic.mp4',
        location: '/Dance/basic.mp4',
        frameRate: 25,
      })
      .mockResolvedValueOnce({ status: 'offline', label: 'USB', labelKind: 'drive' })
      .mockResolvedValueOnce({
        status: 'ready',
        url: 'dl-media://location/location-1',
        filename: 'basic.mp4',
        location: '/Dance/basic.mp4',
        frameRate: 25,
      });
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
        videoId: 'video-1',
        loopA: null,
        loopB: null,
        speed: null,
        title: 'Two',
        available: 1,
      },
    ];
    const props = { entries, onChange: vi.fn() };
    const view = render(
      <Player api={mockApi} video={video} onClose={vi.fn()} playlist={{ ...props, index: 0 }} />,
    );
    let media = await waitFor(() => {
      const element = view.container.querySelector('video');
      if (!element) throw new Error('video not loaded');
      return element;
    });
    fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), { target: { value: '0.35' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(media.volume).toBe(0.35);
    expect(media.muted).toBe(true);
    view.rerender(
      <Player api={mockApi} video={video} onClose={vi.fn()} playlist={{ ...props, index: 1 }} />,
    );
    media = await waitFor(() => {
      const element = view.container.querySelector('video');
      if (!element) throw new Error('video not loaded');
      return element;
    });
    fireEvent.loadedMetadata(media);
    expect(media.volume).toBe(0.35);
    expect(media.muted).toBe(true);
    fireEvent.error(media);
    await screen.findByText(/drive for “USB” isn't connected/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    media = await waitFor(() => {
      const element = view.container.querySelector('video');
      if (!element) throw new Error('video not loaded');
      return element;
    });
    fireEvent.loadedMetadata(media);
    expect(media.volume).toBe(0.35);
    expect(media.muted).toBe(true);
  });

  it('does not clear the next entry when an earlier clear request finishes late', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => (finish = resolve));
    const mockApi = api();
    vi.mocked(mockApi.setPlaylistEntryLoop).mockReturnValueOnce(pending);
    const entries: PlaylistEntry[] = [
      {
        id: 'e1',
        playlistId: 'p',
        position: 0,
        videoId: 'video-1',
        loopA: 1,
        loopB: 2,
        speed: 1,
        title: 'One',
        available: 1,
      },
      {
        id: 'e2',
        playlistId: 'p',
        position: 1,
        videoId: 'video-1',
        loopA: 3,
        loopB: 4,
        speed: 1,
        title: 'Two',
        available: 1,
      },
    ];
    const props = { entries, onChange: vi.fn(), onEntryUpdate: vi.fn() };
    const view = render(
      <Player api={mockApi} video={video} onClose={vi.fn()} playlist={{ ...props, index: 0 }} />,
    );
    await screen.findByRole('button', { name: 'Clear entry loop' });
    fireEvent.click(screen.getByRole('button', { name: 'Clear entry loop' }));
    view.rerender(
      <Player api={mockApi} video={video} onClose={vi.fn()} playlist={{ ...props, index: 1 }} />,
    );
    expect(screen.getByText(/A 3.00s.*B 4.00s/)).toBeInTheDocument();
    await act(async () => finish());
    await waitFor(() =>
      expect(props.onEntryUpdate).toHaveBeenCalledWith({
        ...entries[0]!,
        loopA: null,
        loopB: null,
        speed: null,
      }),
    );
    expect(screen.getByText(/A 3.00s.*B 4.00s/)).toBeInTheDocument();
  });

  it('ignores interrupted play requests, reports real failures, and clears them on playing', async () => {
    const playMock = vi.mocked(HTMLMediaElement.prototype.play);
    playMock.mockRejectedValueOnce(new DOMException('interrupted', 'AbortError'));
    const media = await renderPlayer();
    fireEvent.click(screen.getByRole('button', { name: 'Play / pause' }));
    await waitFor(() => expect(playMock).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText('interrupted')).not.toBeInTheDocument();
    playMock.mockRejectedValueOnce(new Error('decoder unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Play / pause' }));
    expect(await screen.findByText('decoder unavailable')).toBeInTheDocument();
    fireEvent.playing(media);
    expect(screen.queryByText('decoder unavailable')).not.toBeInTheDocument();
  });

  it('keeps a zero-width format error when playback starts', async () => {
    const media = await renderPlayer();
    Object.defineProperty(media, 'videoWidth', { configurable: true, value: 0 });
    fireEvent.loadedMetadata(media);
    expect(await screen.findByText(/Can't display this video's format/)).toBeInTheDocument();
    fireEvent.playing(media);
    expect(screen.getByText(/Can't display this video's format/)).toBeInTheDocument();
  });

  it('lets the media error own the message when play rejects as unsupported', async () => {
    const mockApi = api();
    const media = await renderPlayer(mockApi);
    Object.defineProperty(media, 'error', { configurable: true, value: { code: 4 } });
    fireEvent.error(media);
    await screen.findByText(/Can't play this format.*basic\.mp4/);
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(
      new DOMException('The element has no supported sources', 'NotSupportedError'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Play / pause' }));
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.getByText(/Can't play this format.*basic\.mp4/)).toBeInTheDocument();
    expect(screen.queryByText('The element has no supported sources')).not.toBeInTheDocument();
  });

  it('ignores a NotSupportedError from play when the media element has no error', async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(
      new DOMException('The element has no supported sources', 'NotSupportedError'),
    );
    await renderPlayer();
    fireEvent.click(screen.getByRole('button', { name: 'Play / pause' }));
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText('The element has no supported sources')).not.toBeInTheDocument();
  });

  it('clears a code-2 playback error when the next same-video playlist entry plays', async () => {
    const entries: PlaylistEntry[] = [
      {
        id: 'e1',
        playlistId: 'p',
        position: 0,
        videoId: 'video-1',
        loopA: null,
        loopB: null,
        speed: null,
        title: 'First',
        available: 1,
      },
      {
        id: 'e2',
        playlistId: 'p',
        position: 1,
        videoId: 'video-1',
        loopA: null,
        loopB: null,
        speed: null,
        title: 'Second',
        available: 1,
      },
    ];
    const props = { entries, onChange: vi.fn() };
    const mockApi = api();
    const view = render(
      <Player api={mockApi} video={video} onClose={vi.fn()} playlist={{ ...props, index: 0 }} />,
    );
    const media = await waitFor(() => {
      const element = view.container.querySelector('video');
      if (!element) throw new Error('video not loaded');
      return element;
    });
    Object.defineProperty(media, 'error', { configurable: true, value: { code: 2 } });
    fireEvent.error(media);
    expect(await screen.findByText(/Playback stopped.*drive is connected/)).toBeInTheDocument();
    const sourceCallsBeforeRerender = vi.mocked(mockApi.getPlaybackSource).mock.calls.length;
    view.rerender(
      <Player api={mockApi} video={video} onClose={vi.fn()} playlist={{ ...props, index: 1 }} />,
    );
    expect(screen.queryByText(/Playback stopped.*drive is connected/)).not.toBeInTheDocument();
    expect(mockApi.getPlaybackSource).toHaveBeenCalledTimes(sourceCallsBeforeRerender);
  });

  it('ignores a late media error from the previous same-video entry', async () => {
    let resolveRefresh!: (source: PlaybackSource) => void;
    const refresh = new Promise<PlaybackSource>((resolve) => (resolveRefresh = resolve));
    const mockApi = api();
    vi.mocked(mockApi.getPlaybackSource)
      .mockResolvedValueOnce({
        status: 'ready',
        url: 'dl-media://location/location-1',
        filename: 'basic.mp4',
        location: '/Dance/basic.mp4',
        frameRate: 25,
      })
      .mockReturnValueOnce(refresh);
    const entries: PlaylistEntry[] = [
      {
        id: 'e1',
        playlistId: 'p',
        position: 0,
        videoId: 'video-1',
        loopA: null,
        loopB: null,
        speed: null,
        title: 'First',
        available: 1,
      },
      {
        id: 'e2',
        playlistId: 'p',
        position: 1,
        videoId: 'video-1',
        loopA: null,
        loopB: null,
        speed: null,
        title: 'Second',
        available: 1,
      },
    ];
    const props = { entries, onChange: vi.fn() };
    const view = render(
      <Player api={mockApi} video={video} onClose={vi.fn()} playlist={{ ...props, index: 0 }} />,
    );
    const media = await waitFor(() => {
      const element = view.container.querySelector('video');
      if (!element) throw new Error('video not loaded');
      return element;
    });
    Object.defineProperty(media, 'error', { configurable: true, value: { code: 2 } });
    fireEvent.error(media);
    view.rerender(
      <Player api={mockApi} video={video} onClose={vi.fn()} playlist={{ ...props, index: 1 }} />,
    );
    await act(async () =>
      resolveRefresh({
        status: 'ready',
        url: 'dl-media://location/location-1',
        filename: 'basic.mp4',
        location: '/Dance/basic.mp4',
        frameRate: 25,
      }),
    );
    expect(screen.queryByText(/Playback stopped.*drive is connected/)).not.toBeInTheDocument();
  });

  it('keeps a playback-stopped message when the current entry loop changes', async () => {
    const mockApi = api();
    const entry: PlaylistEntry = {
      id: 'e1',
      playlistId: 'p',
      position: 0,
      videoId: 'video-1',
      loopA: 1,
      loopB: 2,
      speed: 1,
      title: 'First',
      available: 1,
    };
    const props = { onChange: vi.fn() };
    const view = render(
      <Player
        api={mockApi}
        video={video}
        onClose={vi.fn()}
        playlist={{ ...props, entries: [entry], index: 0 }}
      />,
    );
    const media = await waitFor(() => {
      const element = view.container.querySelector('video');
      if (!element) throw new Error('video not loaded');
      return element;
    });
    Object.defineProperty(media, 'error', { configurable: true, value: { code: 2 } });
    fireEvent.error(media);
    expect(await screen.findByText(/Playback stopped.*drive is connected/)).toBeInTheDocument();
    view.rerender(
      <Player
        api={mockApi}
        video={video}
        onClose={vi.fn()}
        playlist={{ ...props, entries: [{ ...entry, loopA: null, loopB: null }], index: 0 }}
      />,
    );
    expect(screen.getByText(/Playback stopped.*drive is connected/)).toBeInTheDocument();
  });

  it('shows offline volume and unsupported-format messages', async () => {
    render(
      <Player
        api={api({ status: 'offline', label: 'Archive SSD', labelKind: 'drive' })}
        video={video}
        onClose={vi.fn()}
      />,
    );
    expect(await screen.findByText(/drive for “Archive SSD” isn't connected/)).toBeInTheDocument();
    cleanup();
    const media = await renderPlayer();
    Object.defineProperty(media, 'error', { configurable: true, value: { code: 4 } });
    fireEvent.error(media);
    expect(
      await screen.findByText(/Can't play this format.*basic\.mp4.*\/Dance\/basic\.mp4/),
    ).toBeInTheDocument();
  });

  it('classifies decode, missing-source, zero-width, and initial load failures', async () => {
    let mockApi = api();
    let media = await renderPlayer(mockApi);
    Object.defineProperty(media, 'error', { configurable: true, value: { code: 3 } });
    fireEvent.error(media);
    expect(await screen.findByText(/Can't play this format/)).toBeInTheDocument();
    cleanup();

    mockApi = api();
    vi.mocked(mockApi.getPlaybackSource)
      .mockResolvedValueOnce({
        status: 'ready',
        url: 'dl-media://location/x',
        filename: 'x.mp4',
        location: '/x.mp4',
        frameRate: null,
      })
      .mockResolvedValueOnce({ status: 'offline', label: 'USB library', labelKind: 'library' });
    media = await renderPlayer(mockApi);
    Object.defineProperty(media, 'error', { configurable: true, value: { code: 4 } });
    fireEvent.error(media);
    expect(await screen.findByText(/file wasn't found.*USB library/i)).toBeInTheDocument();
    cleanup();

    media = await renderPlayer();
    Object.defineProperty(media, 'videoWidth', { configurable: true, value: 0 });
    fireEvent.loadedMetadata(media);
    expect(await screen.findByText(/Can't display this video's format/)).toBeInTheDocument();
    cleanup();

    mockApi = api();
    vi.mocked(mockApi.getPlaybackSource).mockRejectedValue(new Error('source lookup failed'));
    render(<Player api={mockApi} video={video} onClose={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('source lookup failed');
  });
});
