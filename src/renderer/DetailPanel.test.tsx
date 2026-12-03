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
