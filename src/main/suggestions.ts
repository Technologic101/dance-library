import path from 'node:path';
import type Database from 'better-sqlite3';
import type { CatalogSuggestion, SuggestionField } from '../shared/api';

type Source = 'filename' | 'folder' | 'album';
type Candidate = { text: string; source: Source };
const eventWords =
  /\b(workshop|event|congress|festival|retreat|intensive|bootcamp|convention|weekend|marathon|camp|jam)\b/i;

function key(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();
}
function words(value: string): string[] {
  return key(value).match(/[a-z0-9]+/g) ?? [];
}
function matches(text: string, name: string): boolean {
  const haystack = words(text);
  const needle = words(name);
  if (!needle.length || needle.length > haystack.length) return false;
  return haystack.some((_, index) =>
    needle.every((word, offset) => haystack[index + offset] === word),
  );
}
function specific(
  names: { id: string; name: string }[],
  candidates: Candidate[],
  onlyLongest: boolean,
) {
  const found = names.filter((item) =>
    candidates.some((candidate) => matches(candidate.text, item.name)),
  );
  if (!onlyLongest) return found;
  const longest = found.sort(
    (a, b) => words(b.name).length - words(a.name).length || b.name.length - a.name.length,
  )[0];
  return longest ? [longest] : [];
}

export function isSafeRelativePath(
  relative: string,
  pathApi: Pick<typeof path, 'isAbsolute' | 'sep'> = path,
): boolean {
  return (
    relative !== '' &&
    !pathApi.isAbsolute(relative) &&
    relative !== '..' &&
    !relative.startsWith(`..${pathApi.sep}`)
  );
}

export function listSuggestions(db: Database.Database, videoId: string): CatalogSuggestion[] {
  const locations = db
    .prepare(
      `
    SELECT vl.path, vl.filename, vl.source_kind AS sourceKind, l.path AS libraryRoot,
      (SELECT te.source_path FROM takeout_exports te
       WHERE te.library_id=vl.library_id ORDER BY te.imported_at DESC LIMIT 1) AS takeoutRoot
    FROM video_locations vl JOIN libraries l ON l.id=vl.library_id
    WHERE vl.video_id=? ORDER BY vl.path
  `,
    )
    .all(videoId) as {
    path: string;
    filename: string;
    sourceKind: string;
    libraryRoot: string;
    takeoutRoot: string | null;
  }[];
  if (!locations.length) return [];
  const candidates: Candidate[] = [];
  for (const location of locations) {
    addCandidate(candidates, location.filename.replace(/\.[^.\\/]+$/, ''), 'filename');
    const root = location.sourceKind === 'takeout' ? location.takeoutRoot : location.libraryRoot;
    if (root) {
      const relative = path.relative(root, path.dirname(location.path));
      if (isSafeRelativePath(relative))
        for (const part of relative.split(/[\\/]/).filter(Boolean))
          addCandidate(candidates, part, 'folder');
    }
  }
  const albums = db
    .prepare(
      `
    SELECT a.name FROM takeout_location_albums a
    JOIN video_locations vl ON vl.id=a.location_id
    WHERE vl.video_id=? AND vl.source_kind='takeout'
  `,
    )
    .all(videoId) as { name: string }[];
  for (const album of albums) addCandidate(candidates, album.name, 'album');

  const sourceMap = (value: string, allowed?: Source[]) => {
    const out = new Set<Source>();
    for (const candidate of candidates)
      if ((!allowed || allowed.includes(candidate.source)) && matches(candidate.text, value))
        out.add(candidate.source);
    return [...out];
  };
  const dismissed = new Set(
    (
      db.prepare(`SELECT field,value FROM suggestion_dismissals WHERE video_id=?`).all(videoId) as {
        field: string;
        value: string;
      }[]
    ).map((row) => `${row.field}\u0000${key(row.value)}`),
  );
  const row = db
    .prepare(
      `SELECT video_type AS videoType, level, event_name AS eventName, style_id AS styleId FROM videos WHERE id=?`,
    )
    .get(videoId) as
    | {
        videoType: string | null;
        level: string | null;
        eventName: string | null;
        styleId: string | null;
      }
    | undefined;
  if (!row) throw new Error('Video not found.');
  const existing = (table: string, join: string, column: string) =>
    new Set(
      (
        db
          .prepare(
            `SELECT x.name FROM ${table} x JOIN ${join} j ON j.${column}=x.id WHERE j.video_id=?`,
          )
          .all(videoId) as { name: string }[]
      ).map((x) => key(x.name)),
    );
  const result: CatalogSuggestion[] = [];
  const existingInstructors = existing('instructors', 'video_instructors', 'instructor_id');
  const existingTags = existing('tags', 'video_tags', 'tag_id');
  const seen = new Set<string>();
  const push = (field: SuggestionField, value: string, valueId?: string) => {
    const identity = `${field}\u0000${key(value)}`;
    if (seen.has(identity)) return;
    if (dismissed.has(identity)) return;
    const sources = sourceMap(value, field === 'eventName' ? ['folder', 'album'] : undefined);
    if (sources.length) {
      seen.add(identity);
      result.push({ field, value, ...(valueId ? { valueId } : {}), sources });
    }
  };
  const styles = db.prepare('SELECT id,name FROM styles ORDER BY name COLLATE NOCASE').all() as {
    id: string;
    name: string;
  }[];
  if (!row.styleId)
    for (const item of specific(styles, candidates, true)) push('style', item.name, item.id);
  const instructors = db
    .prepare('SELECT id,name FROM instructors ORDER BY name COLLATE NOCASE')
    .all() as { id: string; name: string }[];
  for (const item of specific(instructors, candidates, false))
    if (!existingInstructors.has(key(item.name))) push('instructors', item.name, item.id);
  const tags = db.prepare('SELECT id,name FROM tags ORDER BY name COLLATE NOCASE').all() as {
    id: string;
    name: string;
  }[];
  for (const item of specific(tags, candidates, false))
    if (!existingTags.has(key(item.name))) push('tags', item.name, item.id);
  const typeAliases: Array<[string, string[]]> = [
    ['lesson', ['lesson']],
    ['demo', ['demo']],
    ['social dance', ['social dance', 'social']],
    ['performance', ['performance']],
  ];
  if (!row.videoType)
    for (const [value, aliases] of typeAliases)
      if (aliases.some((alias) => candidates.some((candidate) => matches(candidate.text, alias))))
        push('videoType', value);
  const levelAliases: Array<[string, string[]]> = [
    ['Beginner', ['beginner']],
    ['Intermediate', ['intermediate']],
    ['Advanced', ['advanced']],
    ['Master', ['master']],
    ['All levels', ['all levels', 'all-levels']],
  ];
  if (!row.level)
    for (const [value, aliases] of levelAliases)
      if (aliases.some((alias) => candidates.some((candidate) => matches(candidate.text, alias))))
        push('level', value);
  if (!row.eventName)
    for (const candidate of candidates)
      if (candidate.source !== 'filename' && eventWords.test(candidate.text))
        push('eventName', candidate.text);
  return result;
}

function addCandidate(out: Candidate[], text: string, source: Source): void {
  if (text.trim()) out.push({ text, source });
}

export function dismissSuggestion(
  db: Database.Database,
  videoId: string,
  field: SuggestionField,
  value: string,
): void {
  db.prepare(
    `INSERT OR IGNORE INTO suggestion_dismissals(video_id,field,value,dismissed_at) VALUES(?,?,?,?)`,
  ).run(videoId, field, value, new Date().toISOString());
}
