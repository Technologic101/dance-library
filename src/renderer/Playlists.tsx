import { useEffect, useState } from 'react';
import type { DanceLibraryApi, Playlist, PlaylistEntry } from '../shared/api';

export function Playlists({
  api,
  selectedIds,
  onPlay,
}: {
  api: DanceLibraryApi;
  selectedIds: string[];
  onPlay: (id: string) => void;
}) {
  const [lists, setLists] = useState<Playlist[]>([]),
    [active, setActive] = useState(''),
    [entries, setEntries] = useState<PlaylistEntry[]>([]),
    [name, setName] = useState('');
  const reload = () => api.listPlaylists().then(setLists);
  const reloadEntries = (id = active) =>
    id ? api.listPlaylistEntries(id).then(setEntries) : Promise.resolve(setEntries([]));
  useEffect(() => {
    void reload();
  }, [api]);
  useEffect(() => {
    void reloadEntries(active);
  }, [active]);
  return (
    <section className="playlists" aria-label="Practice playlists">
      <h2>Playlists</h2>
      <label>
        Playlist{' '}
        <select value={active} onChange={(e) => setActive(e.target.value)}>
          <option value="">Choose…</option>
          {lists.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      </label>
      <div>
        <input
          aria-label="New playlist name"
          value={name}
          maxLength={120}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          disabled={!name.trim()}
          onClick={() =>
            void api.createPlaylist(name).then((x) => {
              setName('');
              return reload().then(() => setActive(x.id));
            })
          }
        >
          Create
        </button>
      </div>
      <button
        disabled={!active || !selectedIds.length}
        onClick={() => void api.addPlaylistEntries(active, selectedIds).then(() => reloadEntries())}
      >
        Add selection
      </button>
      <ol>
        {entries.map((entry, index) => (
          <li key={entry.id}>
            <button disabled={!entry.available} onClick={() => onPlay(entry.videoId)}>
              {entry.title}
            </button>
            <button
              aria-label={`Move ${entry.title} up`}
              disabled={index === 0}
              onClick={() => void api.movePlaylistEntry(entry.id, -1).then(() => reloadEntries())}
            >
              ↑
            </button>
            <button
              aria-label={`Move ${entry.title} down`}
              disabled={index === entries.length - 1}
              onClick={() => void api.movePlaylistEntry(entry.id, 1).then(() => reloadEntries())}
            >
              ↓
            </button>
            <button
              aria-label={`Remove ${entry.title}`}
              onClick={() => void api.removePlaylistEntry(entry.id).then(() => reloadEntries())}
            >
              Remove
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
