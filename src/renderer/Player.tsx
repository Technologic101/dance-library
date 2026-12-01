import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  Bookmark,
  DanceLibraryApi,
  PlaybackSource,
  PlaylistEntry,
  VideoListItem,
} from '../shared/api';

const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
function matchesFilter(mark: Bookmark, filter: string) {
  return !filter || Boolean(mark.label?.toLowerCase().includes(filter.toLowerCase()));
}
export function Player({
  api,
  video,
  onClose,
  playlist,
}: {
  api: DanceLibraryApi;
  video: Pick<VideoListItem, 'id' | 'displayTitle'>;
  onClose: () => void;
  playlist?: {
    entries: PlaylistEntry[];
    index: number;
    onChange: (index: number) => void;
    onEntryUpdate?: (entry: PlaylistEntry) => void;
  };
}) {
  const media = useRef<HTMLVideoElement>(null),
    dialog = useRef<HTMLElement>(null),
    bookmarkFilterInput = useRef<HTMLInputElement>(null),
    bookmarkFilterRef = useRef(''),
    opener = useRef<HTMLElement | null>(null),
    editButtons = useRef(new Map<string, HTMLButtonElement>()),
    currentVideoId = useRef(video.id),
    currentPlaybackKey = useRef(''),
    currentEntryId = useRef<string | undefined>(undefined),
    [source, setSource] = useState<PlaybackSource | null>(null);
  const [speed, setSpeed] = useState(1),
    [pitch, setPitch] = useState(true),
    [mirror, setMirror] = useState(false);
  const [a, setA] = useState<number | null>(null),
    [b, setB] = useState<number | null>(null),
    [status, setStatus] = useState('');
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]),
    [label, setLabel] = useState(''),
    [bookmarkFilter, setBookmarkFilter] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null),
    [error, setError] = useState<string | null>(null),
    [playError, setPlayError] = useState<string | null>(null),
    [formatError, setFormatError] = useState<string | null>(null);
  const [duration, setDuration] = useState(0),
    [currentTime, setCurrentTime] = useState(0),
    [volume, setVolume] = useState(1),
    [muted, setMuted] = useState(false),
    [editingBookmark, setEditingBookmark] = useState<string | null>(null),
    [editLabel, setEditLabel] = useState('');
  const entry = playlist?.entries[playlist.index];
  currentVideoId.current = video.id;
  currentEntryId.current = entry?.id;
  currentPlaybackKey.current = `${video.id}:${entry?.id ?? ''}`;
  bookmarkFilterRef.current = bookmarkFilter;
  useEffect(() => {
    let active = true;
    setSource(null);
    setBookmarks([]);
    setLoadError(null);
    setError(null);
    setPlayError(null);
    setFormatError(null);
    setDuration(0);
    setCurrentTime(0);
    setEditingBookmark(null);
    Promise.all([api.getPlaybackSource(video.id), api.listBookmarks(video.id)])
      .then(([s, marks]) => {
        if (active) {
          setSource(s);
          setBookmarks(marks);
        }
      })
      .catch(
        (error: unknown) =>
          active && setLoadError(error instanceof Error ? error.message : String(error)),
      );
    return () => {
      active = false;
    };
  }, [api, video.id]);
  useEffect(() => {
    setA(entry?.loopA ?? null);
    setB(entry?.loopB ?? null);
    setSpeed(entry?.speed ?? 1);
  }, [entry?.id, entry?.loopA, entry?.loopB, entry?.speed]);
  useEffect(() => {
    setPlayError(null);
  }, [entry?.id]);
  useEffect(() => {
    const v = media.current;
    if (v) {
      v.playbackRate = speed;
      v.preservesPitch = pitch;
      v.volume = volume;
      v.muted = muted;
    }
  }, [speed, pitch, volume, muted, source, entry?.id]);
  useEffect(() => {
    const v = media.current;
    if (!v || a == null || b == null) return;
    let token = 0,
      cancelled = false;
    const check = () => {
      if (v.currentTime >= b) v.currentTime = a;
    };
    const frame = () => {
      if (cancelled) return;
      check();
      token =
        'requestVideoFrameCallback' in v
          ? v.requestVideoFrameCallback(frame)
          : requestAnimationFrame(frame);
    };
    v.addEventListener('timeupdate', check);
    frame();
    return () => {
      cancelled = true;
      v.removeEventListener('timeupdate', check);
      if ('cancelVideoFrameCallback' in v) v.cancelVideoFrameCallback(token);
      else cancelAnimationFrame(token);
    };
  }, [a, b, source, entry?.id]);
  useEffect(() => {
    const node = dialog.current;
    opener.current ??= document.activeElement as HTMLElement | null;
    const restoreFocus = opener.current;
    const background = node?.parentElement?.querySelectorAll<HTMLElement>(
      ':scope > :not(.player-overlay)',
    );
    background?.forEach((item) => item.setAttribute('inert', ''));
    node?.focus();
    return () => {
      background?.forEach((item) => item.removeAttribute('inert'));
      restoreFocus?.focus();
    };
  }, []);
  function typing(target: EventTarget | null) {
    return (
      target instanceof Element &&
      (target.matches('input:not([type=range]),textarea,[contenteditable=true]') ||
        Boolean(target.closest('[role=combobox][aria-expanded=true]')))
    );
  }
  const changeSpeed = useCallback(
    (delta: number) => {
      const i = speeds.indexOf(speed),
        next = speeds[Math.max(0, Math.min(speeds.length - 1, i + delta))]!;
      setSpeed(next);
      setStatus(`Speed ${next}x`);
    },
    [speed],
  );
  const step = useCallback(
    (delta: number) => {
      const v = media.current;
      if (!v) return;
      v.pause();
      v.currentTime = Math.max(
        0,
        v.currentTime +
          delta / (source?.status === 'ready' && source.frameRate ? source.frameRate : 30),
      );
    },
    [source],
  );
  function seek(delta: number) {
    const v = media.current;
    if (v) v.currentTime = Math.max(0, v.currentTime + delta);
  }
  const clearLoop = useCallback(() => {
    setA(null);
    setB(null);
    setStatus('Loop cleared');
  }, []);
  const movePlaylist = useCallback(
    (delta: number) => {
      if (!playlist) return;
      let next = playlist.index + delta;
      while (next >= 0 && next < playlist.entries.length) {
        if (playlist.entries[next]?.available) {
          playlist.onChange(next);
          return;
        }
        next += delta;
      }
    },
    [playlist],
  );
  const addBookmark = useCallback(async () => {
    const id = video.id;
    try {
      const mark = await api.addBookmark(id, media.current?.currentTime ?? 0, label);
      const marks = await api.listBookmarks(id);
      if (currentVideoId.current !== id) return;
      setBookmarks(marks);
      setError(null);
      setLabel('');
      setStatus(`Bookmark added${mark.label ? `: ${mark.label}` : ''}`);
    } catch (error) {
      if (currentVideoId.current === id)
        setError(error instanceof Error ? error.message : String(error));
    }
  }, [api, label, video.id]);
  const report = useCallback(
    (error: unknown) => {
      if (currentVideoId.current === video.id)
        setError(error instanceof Error ? error.message : String(error));
    },
    [video.id],
  );
  const play = useCallback(async (element: HTMLVideoElement) => {
    const playbackKey = currentPlaybackKey.current;
    try {
      await element.play();
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (error instanceof DOMException && error.name === 'NotSupportedError') return;
      if (element.error) return;
      if (currentPlaybackKey.current === playbackKey)
        setPlayError(error instanceof Error ? error.message : String(error));
    }
  }, []);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      const k = e.key.toLowerCase();
      if (k === 'escape') {
        e.preventDefault();
        if (editingBookmark) {
          const id = editingBookmark;
          setEditingBookmark(null);
          queueMicrotask(() => editButtons.current.get(id)?.focus());
          return;
        }
        onClose();
        return;
      }
      if (typing(e.target)) return;
      if (
        e.target instanceof HTMLSelectElement &&
        (e.key === ' ' || e.key === 'Enter' || e.key.startsWith('Arrow'))
      )
        return;
      if (
        e.target instanceof HTMLInputElement &&
        e.target.type === 'range' &&
        (e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight' ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown')
      )
        return;
      if ((e.ctrlKey || e.metaKey) && k === 'b') {
        e.preventDefault();
        void addBookmark();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (k === 'n') {
        e.preventDefault();
        movePlaylist(1);
      } else if (k === 'p') {
        e.preventDefault();
        movePlaylist(-1);
      } else if (k === ' ' && e.target instanceof Element && e.target.matches('button,summary')) {
        return;
      } else if (k === ' ' || k === 'k') {
        e.preventDefault();
        const v = media.current;
        if (v) void (v.paused ? play(v) : Promise.resolve(v.pause()));
      } else if (k === 'j' || e.key === 'ArrowLeft') {
        e.preventDefault();
        seek(e.shiftKey ? -1 : -5);
      } else if (k === 'l' || e.key === 'ArrowRight') {
        e.preventDefault();
        seek(e.shiftKey ? 1 : 5);
      } else if (e.key === ',') {
        e.preventDefault();
        step(-1);
      } else if (e.key === '.') {
        e.preventDefault();
        step(1);
      } else if (e.key === '[' || e.key === '-') {
        changeSpeed(-1);
      } else if (e.key === ']' || e.key === '=') {
        changeSpeed(1);
      } else if (e.key === '1') {
        setSpeed(1);
        setStatus('Speed 1x');
      } else if (k === 'm') {
        setMirror((v) => !v);
      } else if (k === 'a' && !e.shiftKey) {
        const start = media.current?.currentTime ?? 0;
        setA(start);
        if (b != null && start >= b) setB(null);
        setStatus('Loop start set');
      } else if (k === 'b') {
        const end = media.current?.currentTime ?? 0;
        if (a != null && end > a) {
          setB(end);
          setStatus('Loop end set');
        } else setStatus('Loop end must be after loop start');
      } else if ((k === 'a' && e.shiftKey) || e.key === '\\') clearLoop();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [
    a,
    addBookmark,
    b,
    changeSpeed,
    clearLoop,
    editingBookmark,
    movePlaylist,
    onClose,
    play,
    speed,
    step,
  ]);
  const filtered = bookmarks.filter((mark) => matchesFilter(mark, bookmarkFilter));
  useEffect(() => {
    if (editingBookmark && !filtered.some((mark) => mark.id === editingBookmark))
      setEditingBookmark(null);
  }, [editingBookmark, filtered]);
  const retry = async () => {
    const id = video.id;
    setLoadError(null);
    setPlayError(null);
    setFormatError(null);
    setSource(null);
    try {
      const next = await api.getPlaybackSource(id);
      if (currentVideoId.current === id) setSource(next);
    } catch (error) {
      if (currentVideoId.current === id)
        setLoadError(error instanceof Error ? error.message : String(error));
    }
  };
  const syncTimeline = (v: HTMLVideoElement) => {
    setDuration(Number.isFinite(v.duration) ? Math.max(0, v.duration) : 0);
    setCurrentTime(Number.isFinite(v.currentTime) ? Math.max(0, v.currentTime) : 0);
  };
  return (
    <section
      className="player-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Practice ${video.displayTitle}`}
      ref={dialog}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const items = [
          ...event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled),input,select,summary',
          ),
        ];
        const first = items[0],
          last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
    >
      <header>
        <h2>{video.displayTitle}</h2>
        <button onClick={onClose} aria-label="Close player">
          Close
        </button>
      </header>
      {source?.status === 'offline' ? (
        <p role="alert">
          {source.labelKind === 'drive'
            ? `The drive for “${source.label}” isn't connected.`
            : `The file wasn't found in the connected library “${source.label}”.`}{' '}
          {source.labelKind === 'drive' ? 'Connect it, then ' : ''}
          <button onClick={() => void retry()}>Retry</button>.
        </p>
      ) : null}
      {source?.status === 'excluded' ? (
        <p role="alert">This video is excluded from the library.</p>
      ) : null}
      {source?.status === 'ready' ? (
        <>
          <video
            key={entry?.id ?? video.id}
            ref={media}
            autoPlay={Boolean(playlist)}
            src={source.url}
            style={{ transform: mirror ? 'scaleX(-1)' : 'none' }}
            onLoadedMetadata={(event) => {
              event.currentTarget.playbackRate = speed;
              event.currentTarget.preservesPitch = pitch;
              event.currentTarget.volume = volume;
              event.currentTarget.muted = muted;
              syncTimeline(event.currentTarget);
              if (event.currentTarget.videoWidth === 0)
                setFormatError(`Can't display this video's format. ${source.filename}`);
              if (a != null) event.currentTarget.currentTime = a;
              if (playlist) void play(event.currentTarget);
            }}
            onDurationChange={(event) => syncTimeline(event.currentTarget)}
            onTimeUpdate={(event) => syncTimeline(event.currentTarget)}
            onSeeked={(event) => syncTimeline(event.currentTarget)}
            onEnded={(event) => {
              if (a != null && b != null) {
                event.currentTarget.currentTime = a;
                void play(event.currentTarget);
              } else movePlaylist(1);
            }}
            onPlaying={() => setPlayError(null)}
            onError={async (event) => {
              const id = video.id;
              const playbackKey = currentPlaybackKey.current;
              const code = event.currentTarget.error?.code;
              const refreshed = await api.getPlaybackSource(id).catch(() => null);
              if (currentVideoId.current !== id || currentPlaybackKey.current !== playbackKey)
                return;
              if (refreshed && refreshed.status !== 'ready') {
                setSource(refreshed);
                return;
              }
              if (code === 3 || code === 4)
                setFormatError(
                  `Can't play this format in the app (e.g. some HEVC/AVI files). ${source.filename} · ${source.location}`,
                );
              else
                setPlayError(
                  `Playback stopped. Check that the video's drive is connected. ${source.filename}`,
                );
            }}
          />
          <div className="seek-control">
            <div className="seek-track" aria-hidden="true">
              {a != null && b != null && duration > 0 ? (
                <span
                  className="loop-region"
                  style={{
                    left: `${(a / duration) * 100}%`,
                    width: `${((b - a) / duration) * 100}%`,
                  }}
                />
              ) : null}
              {a != null && duration > 0 ? (
                <span
                  className="loop-marker marker-a"
                  style={{ left: `${(a / duration) * 100}%` }}
                />
              ) : null}
              {b != null && duration > 0 ? (
                <span
                  className="loop-marker marker-b"
                  style={{ left: `${(b / duration) * 100}%` }}
                />
              ) : null}
            </div>
            <input
              type="range"
              aria-label="Playback position"
              min="0"
              max={duration}
              step="any"
              value={Math.min(currentTime, duration)}
              onChange={(event) => {
                const next = Number(event.target.value);
                if (media.current) media.current.currentTime = next;
                setCurrentTime(next);
              }}
            />
            <output aria-label="Playback time">
              {formatTime(currentTime)} / {formatTime(duration)}
            </output>
          </div>
        </>
      ) : null}
      {formatError ? <p role="alert">{formatError}</p> : null}
      {playError ? <p role="alert">{playError}</p> : null}
      {loadError ? <p role="alert">{loadError}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <div className="player-controls">
        <button
          onClick={() => {
            const element = media.current;
            if (element) void (element.paused ? play(element) : Promise.resolve(element.pause()));
          }}
        >
          Play / pause
        </button>
        <label>
          Speed{' '}
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
            {speeds.map((x) => (
              <option key={x} value={x}>
                {x}x
              </option>
            ))}
          </select>
        </label>
        <button aria-pressed={pitch} onClick={() => setPitch((x) => !x)}>
          Keep pitch
        </button>
        <button aria-pressed={mirror} onClick={() => setMirror((x) => !x)}>
          Mirror
        </button>
        <label>
          Volume{' '}
          <input
            type="range"
            aria-label="Volume"
            min="0"
            max="1"
            step="0.05"
            value={volume}
            onChange={(event) => {
              const next = Number(event.target.value);
              setVolume(next);
              if (media.current) media.current.volume = next;
            }}
          />
        </label>
        <button
          aria-pressed={muted}
          onClick={() => {
            const next = !muted;
            setMuted(next);
            if (media.current) media.current.muted = next;
          }}
        >
          Mute
        </button>
        <button
          onClick={() => {
            const start = media.current?.currentTime ?? 0;
            setA(start);
            if (b != null && start >= b) setB(null);
          }}
        >
          Set A
        </button>
        <button
          onClick={() => {
            const end = media.current?.currentTime ?? 0;
            if (a != null && end > a) setB(end);
            else setStatus('Loop end must be after loop start');
          }}
        >
          Set B
        </button>
        <button onClick={clearLoop}>Clear loop</button>
        <button onClick={() => step(-1)}>Previous frame</button>
        <button onClick={() => step(1)}>Next frame</button>
        {playlist ? (
          <>
            <button disabled={playlist.index === 0} onClick={() => movePlaylist(-1)}>
              Previous entry
            </button>
            <button
              disabled={playlist.index === playlist.entries.length - 1}
              onClick={() => movePlaylist(1)}
            >
              Next entry
            </button>
            <button
              disabled={a == null || b == null || !entry}
              onClick={() =>
                entry &&
                a != null &&
                b != null &&
                void api
                  .setPlaylistEntryLoop(entry.id, a, b, speed)
                  .then(() => {
                    if (currentEntryId.current === entry.id) setError(null);
                    playlist.onEntryUpdate?.({ ...entry, loopA: a, loopB: b, speed });
                  })
                  .catch(report)
              }
            >
              Save loop to this entry
            </button>
            <button
              disabled={!entry || (entry.loopA == null && entry.loopB == null)}
              onClick={() =>
                entry &&
                void api
                  .setPlaylistEntryLoop(entry.id, null, null, null)
                  .then(() => {
                    playlist.onEntryUpdate?.({ ...entry, loopA: null, loopB: null, speed: null });
                    if (currentEntryId.current === entry.id) {
                      setError(null);
                      clearLoop();
                    }
                  })
                  .catch(report)
              }
            >
              Clear entry loop
            </button>
          </>
        ) : null}
      </div>
      <p aria-live="polite">
        {status}
        {a != null ? ` · A ${a.toFixed(2)}s` : ''}
        {b != null ? ` · B ${b.toFixed(2)}s` : ''}
      </p>
      <section className="bookmarks">
        <h3>Bookmarks</h3>
        <label>
          Label <input value={label} maxLength={200} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <button onClick={() => void addBookmark()}>Add at current time</button>
        <label>
          Filter bookmarks{' '}
          <input
            ref={bookmarkFilterInput}
            type="search"
            value={bookmarkFilter}
            onChange={(e) => setBookmarkFilter(e.target.value)}
          />
        </label>
        <ul>
          {filtered.map((mark) => (
            <li key={mark.id}>
              {editingBookmark === mark.id ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    const id = video.id;
                    const affectedRow = event.currentTarget.closest('li');
                    void api
                      .updateBookmark(mark.id, mark.timeSeconds, editLabel)
                      .then(() => api.listBookmarks(id))
                      .then((marks) => {
                        if (currentVideoId.current === id) {
                          const shouldMoveFocus =
                            document.activeElement === document.body ||
                            Boolean(affectedRow?.contains(document.activeElement));
                          setBookmarks(marks);
                          setError(null);
                          setEditingBookmark(null);
                          queueMicrotask(() => {
                            if (!shouldMoveFocus) return;
                            (marks.some(
                              (item) =>
                                item.id === mark.id &&
                                matchesFilter(item, bookmarkFilterRef.current),
                            )
                              ? editButtons.current.get(mark.id)
                              : bookmarkFilterInput.current
                            )?.focus();
                          });
                        }
                      })
                      .catch(report);
                  }}
                >
                  <label>
                    Edit bookmark label{' '}
                    <input
                      autoFocus
                      value={editLabel}
                      maxLength={200}
                      onChange={(event) => setEditLabel(event.target.value)}
                    />
                  </label>
                  <button type="submit">Save</button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingBookmark(null);
                      queueMicrotask(() => editButtons.current.get(mark.id)?.focus());
                    }}
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <button
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && media.current)
                      media.current.currentTime = mark.timeSeconds;
                  }}
                  onClick={() => {
                    if (media.current) media.current.currentTime = mark.timeSeconds;
                  }}
                >
                  {formatTime(mark.timeSeconds)} {mark.label || 'Untitled'}
                </button>
              )}
              <button
                aria-label={`Delete ${mark.label || 'bookmark'}`}
                onClick={(event) =>
                  void (() => {
                    const id = video.id;
                    const affectedRow = event.currentTarget.closest('li');
                    return api
                      .deleteBookmark(mark.id)
                      .then(() => api.listBookmarks(id))
                      .then((marks) => {
                        if (currentVideoId.current === id) {
                          const shouldMoveFocus =
                            document.activeElement === document.body ||
                            Boolean(affectedRow?.contains(document.activeElement));
                          const visible = marks.filter((item) =>
                            matchesFilter(item, bookmarkFilterRef.current),
                          );
                          const deletedIndex = Math.max(
                            0,
                            bookmarks
                              .filter((item) => matchesFilter(item, bookmarkFilterRef.current))
                              .findIndex((item) => item.id === mark.id),
                          );
                          const focusMark = visible[Math.min(deletedIndex, visible.length - 1)];
                          setBookmarks(marks);
                          setError(null);
                          if (editingBookmark === mark.id) setEditingBookmark(null);
                          queueMicrotask(() => {
                            if (!shouldMoveFocus) return;
                            (focusMark
                              ? editButtons.current.get(focusMark.id)
                              : bookmarkFilterInput.current
                            )?.focus();
                          });
                        }
                      })
                      .catch(report);
                  })()
                }
              >
                Delete
              </button>
              <button
                ref={(node) => {
                  if (node) editButtons.current.set(mark.id, node);
                  else editButtons.current.delete(mark.id);
                }}
                aria-label={`Edit ${mark.label || 'bookmark'}`}
                onClick={() => {
                  setEditingBookmark(mark.id);
                  setEditLabel(mark.label ?? '');
                }}
              >
                Edit
              </button>
            </li>
          ))}
        </ul>
      </section>
      <details>
        <summary>Keyboard shortcuts</summary>
        <p>
          Space/K play · J/L or arrows seek · Shift+arrows 1s · ,/. frame · [/] speed · 1 normal · M
          mirror · A/B loop · Shift+A or \ clear · Ctrl/⌘B bookmark · N/P playlist · Escape close
        </p>
      </details>
    </section>
  );
}
function formatTime(seconds: number) {
  const m = Math.floor(seconds / 60),
    s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
