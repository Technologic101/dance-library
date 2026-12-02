import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type PathClassificationOptions = {
  platform?: NodeJS.Platform;
  roots?: readonly (string | undefined)[];
  realpath?: (value: string) => string;
};
function flavor(value: string, platform: NodeJS.Platform = process.platform) {
  return /^[a-zA-Z]:[\\/]/.test(value) || /^[/\\]{2}/.test(value) || platform === 'win32'
    ? path.win32
    : path.posix;
}
function normalized(candidate: string, platform = process.platform): string {
  const p = flavor(candidate, platform);
  let value = p.resolve(candidate).replaceAll('\\', '/').replace(/\/$/, '');
  value = value.normalize('NFC');
  if (platform === 'win32' || platform === 'darwin') value = value.toLowerCase();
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

/** Resolves roots and containing directories at most once during a catalog-sized run. */
export function createTempPathClassifier(
  roots: readonly string[] = [],
  options: Omit<PathClassificationOptions, 'roots'> = {},
): (candidate: string) => boolean {
  const realpathCache = new Map<string, string>();
  const cachedRealpath = (value: string) => {
    const cached = realpathCache.get(value);
    if (cached != null) return cached;
    const resolved = realPathWithMissingTail(value, options.realpath);
    realpathCache.set(value, resolved);
    return resolved;
  };
  for (const root of roots) cachedRealpath(root);
  const directoryCache = new Map<string, boolean>();
  return (candidate) => {
    const directory = path.dirname(candidate);
    const cached = directoryCache.get(directory);
    if (cached != null) return cached;
    const result = isTempLikePath(directory, {
      ...options,
      roots,
      realpath: cachedRealpath,
    });
    directoryCache.set(directory, result);
    return result;
  };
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
export function pathsOverlapLexicallyOrPhysically(
  a: string,
  b: string,
  options: Pick<PathClassificationOptions, 'platform' | 'realpath'> = {},
): boolean {
  const aForms = [a, realPathWithMissingTail(a, options.realpath)];
  const bForms = [b, realPathWithMissingTail(b, options.realpath)];
  return aForms.some((left) => bForms.some((right) => pathsOverlap(left, right, options.platform)));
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
