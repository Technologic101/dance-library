import {
  levels,
  videoTypes,
  type BulkVideoUpdate,
  type CatalogValueKind,
  type VideoUpdate,
} from '../shared/api';

const ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;
const DATE = /^(\d{4})-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/;
const scalar = {
  title: 300,
  videoType: 0,
  styleId: 0,
  level: 0,
  eventName: 300,
  eventDate: 0,
  rating: 0,
  favorite: 0,
  notes: 10000,
} as const;

export function videoId(value: unknown): string {
  if (typeof value !== 'string' || !ID.test(value)) throw new Error('Invalid video id.');
  return value;
}
export function videoIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 500)
    throw new Error('Expected 1 to 500 video ids.');
  const ids = value.map(videoId);
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate video ids.');
  return ids;
}
export function valueKind(value: unknown): CatalogValueKind {
  if (value !== 'style' && value !== 'instructor' && value !== 'tag')
    throw new Error('Invalid catalog value kind.');
  return value;
}
export function shortText(value: unknown, max = 120): string {
  if (typeof value !== 'string') throw new Error('Expected text.');
  const clean = value.trim();
  if (!clean || clean.length > max) throw new Error(`Text must be 1 to ${max} characters.`);
  return clean;
}
export function searchText(value: unknown): string {
  if (typeof value !== 'string' || value.length > 120) throw new Error('Invalid search text.');
  return value;
}
export function finiteTime(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    throw new Error('Time must be a finite non-negative number.');
  return value;
}
export function bookmarkLabel(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw new Error('Invalid bookmark label.');
  const clean = value.trim();
  if (!clean) return null;
  if (clean.length > 200) throw new Error('Bookmark label is too long.');
  return clean;
}
export function moveDelta(value: unknown): -1 | 1 {
  if (value !== -1 && value !== 1) throw new Error('Move must be -1 or 1.');
  return value;
}
export function noArguments(values: readonly unknown[]): void {
  if (values.length !== 0) throw new Error('This operation takes no arguments.');
}
export function optionalUndoToken(values: readonly unknown[]): string | undefined {
  if (values.length > 1) throw new Error('Expected at most one undo token.');
  if (values.length === 0) return undefined;
  const token = values[0];
  if (typeof token !== 'string' || !ID.test(token)) throw new Error('Invalid undo token.');
  return token;
}
export function parseVideoUpdate(value: unknown, bulk: true): BulkVideoUpdate;
export function parseVideoUpdate(value: unknown, bulk?: false): VideoUpdate;
export function parseVideoUpdate(value: unknown, bulk = false): VideoUpdate | BulkVideoUpdate {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid update.');
  const allowed = new Set([
    ...Object.keys(scalar),
    ...(bulk
      ? ['addInstructorIds', 'removeInstructorIds', 'addTagIds', 'removeTagIds']
      : ['instructorIds', 'tagIds']),
  ]);
  for (const key of Object.keys(value))
    if (!allowed.has(key)) throw new Error(`Unknown update field: ${key}`);
  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, max] of Object.entries(scalar))
    if (Object.prototype.hasOwnProperty.call(input, key)) {
      const item = input[key];
      if (key === 'favorite') {
        if (typeof item !== 'boolean') throw new Error('favorite must be boolean.');
      } else if (key === 'rating') {
        if (
          item !== null &&
          (!Number.isInteger(item) || (item as number) < 1 || (item as number) > 5)
        )
          throw new Error('rating must be 1-5 or null.');
      } else if (key === 'videoType') {
        if (
          item !== null &&
          (typeof item !== 'string' || !videoTypes.some((type) => type === item))
        )
          throw new Error('Invalid video type.');
      } else if (key === 'level') {
        if (item !== null && (typeof item !== 'string' || !levels.some((level) => level === item)))
          throw new Error('Invalid level.');
      } else if (key === 'eventDate') {
        if (item !== null && (typeof item !== 'string' || !validCalendarDate(item)))
          throw new Error('eventDate must be YYYY-MM-DD or null.');
      } else if (key === 'styleId') {
        if (item !== null) videoId(item);
      } else if (item !== null && (typeof item !== 'string' || item.length > (max as number)))
        throw new Error(`${key} is too long.`);
      out[key] = typeof item === 'string' ? item.trim() || null : item;
    }
  for (const key of allowed)
    if (key.endsWith('Ids') && Object.prototype.hasOwnProperty.call(input, key)) {
      const ids = input[key];
      if (!Array.isArray(ids) || ids.length > 500) throw new Error('Expected at most 500 ids.');
      out[key] = ids.map(videoId);
      if (new Set(out[key] as string[]).size !== (out[key] as string[]).length)
        throw new Error('Duplicate ids.');
    }
  if (!Object.keys(out).length) throw new Error('Update has no fields.');
  return out as VideoUpdate | BulkVideoUpdate;
}

function validCalendarDate(value: string): boolean {
  const match = DATE.exec(value);
  if (!match) return false;
  const year = Number(match[1]),
    month = Number(match[2]),
    day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}
