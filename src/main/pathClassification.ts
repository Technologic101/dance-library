import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type PathClassificationOptions = {
  platform?: NodeJS.Platform;
  roots?: readonly (string | undefined)[];
  realpath?: (value: string) => string;
};
function flavor(value: string) {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\') ? path.win32 : path;
}
function normalized(candidate: string, platform = process.platform): string {
  const p = flavor(candidate);
  let value = p.resolve(candidate).replaceAll('\\', '/').replace(/\/$/, '');
  if (platform === 'win32' || p === path.win32) value = value.toLowerCase();
  return value;
}
function within(candidate: string, root: string, platform = process.platform): boolean {
  const value = normalized(candidate, platform),
    parent = normalized(root, platform);
  return value === parent || (parent !== '' && value.startsWith(`${parent}/`));
}
export function realPathWithMissingTail(
  candidate: string,
  realpath: (value: string) => string = fs.realpathSync.native,
): string {
  const tail: string[] = [];
  let current = path.resolve(candidate);
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return candidate;
    tail.unshift(path.basename(current));
    current = parent;
  }
  try {
    return path.join(realpath(current), ...tail);
  } catch {
    return candidate;
  }
}
export function isTempLikePath(
  candidate: string,
  options: PathClassificationOptions = {},
): boolean {
  const home = os.homedir();
  const roots = [
    ...(options.roots ?? []),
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
  ].filter((v): v is string => Boolean(v));
  const forms = [candidate, realPathWithMissingTail(candidate, options.realpath)];
  if (
    forms.some((form) =>
      roots.some((root) =>
        [root, realPathWithMissingTail(root, options.realpath)].some((rootForm) =>
          within(form, rootForm, options.platform),
        ),
      ),
    )
  )
    return true;
  return /(?:^|\/)users\/[^/]+\/(?:onedrive(?: - [^/]+)?\/)?(?:downloads|desktop)(?:\/|$)/.test(
    candidate.replaceAll('\\', '/').toLowerCase(),
  );
}
export function isPathWithin(
  candidate: string,
  root: string,
  platform = process.platform,
): boolean {
  return within(candidate, root, platform);
}
export function pathsOverlap(a: string, b: string, platform = process.platform): boolean {
  return within(a, b, platform) || within(b, a, platform);
}
export function isFilesystemRoot(candidate: string): boolean {
  const p = flavor(candidate),
    resolved = p.resolve(candidate);
  return resolved === p.parse(resolved).root;
}
export function isAncestorOfTempLikeRoot(
  candidate: string,
  roots: readonly string[] = [],
): boolean {
  const home = os.homedir();
  return [
    ...roots,
    path.join(home, 'Downloads'),
    path.join(home, 'Desktop'),
    os.tmpdir(),
    '/tmp',
    '/private/tmp',
    '/var/tmp',
    '/private/var/folders',
  ].some((root) => isPathWithin(root, candidate));
}
