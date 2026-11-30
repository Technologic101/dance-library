import { useCallback, useEffect, useState } from 'react';
import type { DanceLibraryApi, Playlist, PlaylistEntry } from '../shared/api';

export function Playlists({
  api,
  selectedIds,
  onPlay,
}: {
  api: DanceLibraryApi;
  selectedIds: string[];
  onPlay: (entry: PlaylistEntry, entries: PlaylistEntry[]) => void;
}) {
  const [lists, setLists] = useState<Playlist[]>([]),
    [active, setActive] = useState(''),
    [entries, setEntries] = useState<PlaylistEntry[]>([]),
    [name, setName] = useState(''),
    [rename, setRename] = useState('');
  const reload = useCallback(() => api.listPlaylists().then(setLists), [api]);
  const reloadEntries = useCallback(
    (id = active) =>
      id ? api.listPlaylistEntries(id).then(setEntries) : Promise.resolve(setEntries([])),
    [active, api],
  );
  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    void reloadEntries(active);
  }, [active, reloadEntries]);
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
      {active ? (
        <div>
          <input
            aria-label="Rename playlist"
            value={rename}
            maxLength={120}
            placeholder={lists.find((list) => list.id === active)?.name}
            onChange={(event) => setRename(event.target.value)}
          />
          <button
            disabled={!rename.trim()}
            onClick={() =>
              void api.renamePlaylist(active, rename).then(() => {
                setRename('');
                return reload();
              })
            }
          >
            Rename
          </button>
          <button
            onClick={() => {
              const selected = lists.find((list) => list.id === active);
              if (
                selected &&
                window.confirm(
                  `Delete playlist “${selected.name}”? Video files will not be deleted.`,
                )
              )
                void api.deletePlaylist(active).then(() => {
                  setActive('');
                  setEntries([]);
                  return reload();
                });
            }}
          >
            Delete playlist
          </button>
        </div>
      ) : null}
      <ol>
        {entries.map((entry, index) => (
          <li
            key={entry.id}
            onKeyDown={(event) => {
              if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
              event.preventDefault();
              const delta = event.key === 'ArrowUp' ? -1 : 1;
              void api.movePlaylistEntry(entry.id, delta).then(() => reloadEntries());
            }}
          >
            <button disabled={!entry.available} onClick={() => onPlay(entry, entries)}>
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
