import os from 'node:os';
import path from 'node:path';

function normalized(candidate: string): string {
  return path.resolve(candidate).replaceAll('\\', '/').replace(/\/$/, '').toLowerCase();
}

function within(candidate: string, root: string): boolean {
  const value = normalized(candidate);
  const parent = normalized(root);
  return value === parent || value.startsWith(`${parent}/`);
}

/** Cross-platform conservative classification for locations unsuitable as durable storage. */
export function isTempLikePath(candidate: string): boolean {
  const home = os.homedir();
  const roots = [
    path.join(home, 'Downloads'),
    path.join(home, 'Desktop'),
    os.tmpdir(),
    '/tmp',
    '/private/tmp',
    '/var/tmp',
    '/private/var/folders',
    process.env.TEMP,
    process.env.TMP,
    process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'Downloads'),
    process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'Desktop'),
  ].filter((value): value is string => Boolean(value));
  if (roots.some((root) => within(candidate, root))) return true;

  const portable = candidate.replaceAll('\\', '/').toLowerCase();
  return /(?:^|\/)users\/[^/]+\/(?:downloads|desktop)(?:\/|$)/.test(portable);
}

export function isPathWithin(candidate: string, root: string): boolean {
  return within(candidate, root);
}
