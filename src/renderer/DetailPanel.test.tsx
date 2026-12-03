// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogSuggestion, DanceLibraryApi, VideoDetails } from '../shared/api';
import { DetailPanel } from './DetailPanel';

const baseDetail: VideoDetails = {
  id: 'video-1',
  displayTitle: 'lesson.mp4',
  title: null,
  videoType: null,
  style: null,
  instructors: [{ id: 'existing', name: 'Existing' }],
  level: null,
  eventName: null,
  eventDate: null,
  tags: [],
  rating: null,
  favorite: false,
  notes: null,
  lessonDemos: [],
};

const suggestion: CatalogSuggestion = {
  field: 'instructors',
  value: 'Alice',
  valueId: 'alice',
  sources: ['filename'],
};

function makeApi(detail = baseDetail, suggestions: CatalogSuggestion[] = [suggestion]) {
  const updateVideo = vi.fn(async () => ({
    ...detail,
    instructors: [...detail.instructors, { id: 'alice', name: 'Alice' }],
    undoToken: 'undo-token',
  }));
  const listSuggestions = vi.fn(async () => suggestions);
  const dismissSuggestion = vi.fn(async () => {});
  const api = {
    getVideoDetails: vi.fn(async () => detail),
    listSuggestions,
    updateVideo,
    dismissSuggestion,
  } as unknown as DanceLibraryApi;
  return { api, updateVideo, listSuggestions, dismissSuggestion };
}

function renderPanel(api: DanceLibraryApi, ids = ['video-1'], onSaved = vi.fn(async () => {})) {
  render(
    <DetailPanel api={api} ids={ids} onClose={vi.fn()} onSaved={onSaved} onDirtyChange={vi.fn()} />,
  );
  return onSaved;
}

afterEach(() => cleanup());

describe('DetailPanel suggestions', () => {
  it('keeps text typed while an accept is in flight', async () => {
    let resolveUpdate: ((value: VideoDetails & { undoToken: string }) => void) | undefined;
    const updateVideo = vi.fn(
      () =>
        new Promise<VideoDetails & { undoToken: string }>((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    const { api, listSuggestions } = makeApi();
    api.updateVideo = updateVideo;
    renderPanel(api);
    const accept = await screen.findByRole('button', { name: 'Accept' });
    fireEvent.click(accept);
    const notes = await screen.findByLabelText('Notes');
    fireEvent.change(notes, { target: { value: 'Typed during accept' } });
    resolveUpdate!({
      ...baseDetail,
      instructors: [...baseDetail.instructors, { id: 'alice', name: 'Alice' }],
      undoToken: 'undo-token',
    });
    await waitFor(() => expect(listSuggestions).toHaveBeenCalledTimes(2));
    await waitFor(() => expect((notes as HTMLTextAreaElement).value).toBe('Typed during accept'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(updateVideo).toHaveBeenLastCalledWith('video-1', {
        notes: 'Typed during accept',
      }),
    );
  });

  it('keeps an accepted value when history reload fails, so the next accept merges it', async () => {
    const bob: CatalogSuggestion = { ...suggestion, value: 'Bob', valueId: 'bob' };
    const updateVideo = vi.fn(async (_id: string, patch: { instructorIds?: string[] }) => ({
      ...baseDetail,
      instructors: (patch.instructorIds ?? []).map((id) => ({
        id,
        name: id === 'alice' ? 'Alice' : 'Bob',
      })),
      undoToken: 'undo-token',
    }));
    const listSuggestions = vi
      .fn()
      .mockResolvedValueOnce([suggestion, bob])
      .mockResolvedValueOnce([bob])
      .mockResolvedValueOnce([]);
    const api = {
      getVideoDetails: vi.fn(async () => baseDetail),
      listSuggestions,
      updateVideo,
      dismissSuggestion: vi.fn(async () => {}),
    } as unknown as DanceLibraryApi;
    const onSaved = vi.fn(async () => {
      throw new Error('reload failed');
    });
    renderPanel(api, ['video-1'], onSaved);
    const acceptButtons = await screen.findAllByRole('button', { name: 'Accept' });
    fireEvent.click(acceptButtons[0]!);
    await screen.findByText(/Bob/);
    await screen.findByText(/could not be recorded in history/);
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(updateVideo).toHaveBeenCalledTimes(2));
    expect(updateVideo.mock.calls[1]?.[1]).toEqual({
      instructorIds: ['existing', 'alice', 'bob'],
    });
  });

  it('does not accept while notes are dirty and preserves the typed notes', async () => {
    const { api, updateVideo } = makeApi();
    renderPanel(api);
    const notes = await screen.findByLabelText('Notes');
    fireEvent.change(notes, { target: { value: 'Keep this note' } });
    const accept = await screen.findByRole('button', { name: 'Accept' });
    expect((accept as HTMLButtonElement).disabled).toBe(true);
    expect((notes as HTMLTextAreaElement).value).toBe('Keep this note');
    expect(updateVideo).not.toHaveBeenCalled();
  });

  it('accepts without applying on open, preserves existing ids, and forwards undo', async () => {
    const { api, updateVideo, listSuggestions } = makeApi();
    const onSaved = renderPanel(api);
    await screen.findByRole('button', { name: 'Accept' });
    expect(updateVideo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(updateVideo).toHaveBeenCalled());
    expect(updateVideo).toHaveBeenCalledWith('video-1', { instructorIds: ['existing', 'alice'] });
    expect(onSaved).toHaveBeenCalledWith(1, 'undo-token');
    expect(listSuggestions).toHaveBeenCalledTimes(2);
  });

  it('dismisses a suggestion and removes its row', async () => {
    const { api, dismissSuggestion } = makeApi();
    renderPanel(api);
    await screen.findByRole('button', { name: 'Dismiss' });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() =>
      expect(dismissSuggestion).toHaveBeenCalledWith('video-1', 'instructors', 'Alice'),
    );
    expect(screen.queryByText(/Alice/)).toBeNull();
  });

  it('does not load or show suggestions in bulk mode', async () => {
    const { api, listSuggestions } = makeApi();
    renderPanel(api, ['video-1', 'video-2']);
    await screen.findByLabelText('Notes');
    expect(listSuggestions).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Suggestions' })).toBeNull();
  });
});
