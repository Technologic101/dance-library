import { useEffect, useRef, useState } from 'react';
import type { Bookmark, DanceLibraryApi, PlaybackSource, VideoListItem } from '../shared/api';

const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
export function Player({
  api,
  video,
  onClose,
}: {
  api: DanceLibraryApi;
  video: VideoListItem;
  onClose: () => void;
}) {
  const media = useRef<HTMLVideoElement>(null),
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
  const [playError, setPlayError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    Promise.all([api.getPlaybackSource(video.id), api.listBookmarks(video.id)]).then(
      ([s, marks]) => {
        if (active) {
          setSource(s);
          setBookmarks(marks);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [api, video.id]);
  useEffect(() => {
    const v = media.current;
    if (v) {
      v.playbackRate = speed;
      v.preservesPitch = pitch;
    }
  }, [speed, pitch, source]);
  useEffect(() => {
    const v = media.current;
    if (!v || a == null || b == null) return;
    const loop = () => {
      if (v.currentTime >= b) v.currentTime = a;
    };
    v.addEventListener('timeupdate', loop);
    return () => v.removeEventListener('timeupdate', loop);
  }, [a, b, source]);
  function typing(target: EventTarget | null) {
    return (
      target instanceof Element &&
      (target.matches('input,textarea,select,[contenteditable=true]') ||
        Boolean(target.closest('[role=combobox][aria-expanded=true]')))
    );
  }
  function changeSpeed(delta: number) {
    const i = speeds.indexOf(speed),
      next = speeds[Math.max(0, Math.min(speeds.length - 1, i + delta))]!;
    setSpeed(next);
    setStatus(`Speed ${next}x`);
  }
  function step(delta: number) {
    const v = media.current;
    if (!v) return;
    v.pause();
    v.currentTime = Math.max(0, v.currentTime + delta / 30);
  }
  function seek(delta: number) {
    const v = media.current;
    if (v) v.currentTime = Math.max(0, v.currentTime + delta);
  }
  function clearLoop() {
    setA(null);
    setB(null);
    setStatus('Loop cleared');
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (typing(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === 'escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && k === 'b') {
        e.preventDefault();
        void addBookmark();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (k === ' ' || k === 'k') {
        e.preventDefault();
        const v = media.current;
        if (v) void (v.paused ? v.play() : Promise.resolve(v.pause()));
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
        setA(media.current?.currentTime ?? 0);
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
  }, [a, onClose, speed]);
  async function addBookmark() {
    const mark = await api.addBookmark(video.id, media.current?.currentTime ?? 0, label);
    setBookmarks(await api.listBookmarks(video.id));
    setLabel('');
    setStatus(`Bookmark added${mark.label ? `: ${mark.label}` : ''}`);
  }
  const filtered = bookmarks.filter(
    (x) => !bookmarkFilter || x.label?.toLowerCase().includes(bookmarkFilter.toLowerCase()),
  );
  return (
    <section
      className="player-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Practice ${video.displayTitle}`}
    >
      <header>
        <h2>{video.displayTitle}</h2>
        <button onClick={onClose} aria-label="Close player">
          Close
        </button>
      </header>
      {source?.status === 'offline' ? (
        <p role="alert">
          This video&apos;s drive isn&apos;t connected ({source.volumeLabel}). Plug it in and try
          again.
        </p>
      ) : null}
      {source?.status === 'ready' ? (
        <>
          <video
            ref={media}
            controls
            src={source.url}
            style={{ transform: mirror ? 'scaleX(-1)' : 'none' }}
            onError={() =>
              setPlayError(
                `Can't play this format in the app (e.g. some HEVC/AVI files). ${source.filename} · ${source.location}`,
              )
            }
          />
          {playError ? <p role="alert">{playError}</p> : null}
        </>
      ) : null}
      <div className="player-controls">
        <button
          onClick={() =>
            void (media.current?.paused
              ? media.current.play()
              : Promise.resolve(media.current?.pause()))
          }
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
        <button onClick={() => setA(media.current?.currentTime ?? 0)}>Set A</button>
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
            type="search"
            value={bookmarkFilter}
            onChange={(e) => setBookmarkFilter(e.target.value)}
          />
        </label>
        <ul>
          {filtered.map((mark) => (
            <li key={mark.id}>
              <button
                onClick={() => {
                  if (media.current) media.current.currentTime = mark.timeSeconds;
                }}
              >
                {formatTime(mark.timeSeconds)} {mark.label || 'Untitled'}
              </button>
              <button
                aria-label={`Delete ${mark.label || 'bookmark'}`}
                onClick={() =>
                  void api
                    .deleteBookmark(mark.id)
                    .then(() => api.listBookmarks(video.id))
                    .then(setBookmarks)
                }
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      </section>
      <details>
        <summary>Keyboard shortcuts</summary>
        <p>
          Space/K play · J/L or arrows seek · Shift+arrows 1s · ,/. frame · [/] speed · 1 normal · M
          mirror · A/B loop · Shift+A or \ clear · Ctrl/⌘B bookmark · Escape close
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
