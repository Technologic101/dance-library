import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPathWithin, isTempLikePath } from './pathClassification';

describe('path classification', () => {
  it('recognizes user and OS temporary locations across path styles', () => {
    expect(isTempLikePath(path.join(os.homedir(), 'Downloads', 'Takeout'))).toBe(true);
    expect(isTempLikePath(path.join(os.homedir(), 'Desktop', 'clip.mp4'))).toBe(true);
    expect(isTempLikePath('/tmp/export')).toBe(true);
    expect(isTempLikePath('/private/var/folders/ab/cache')).toBe(true);
    expect(isTempLikePath('C:\\Users\\Anthony\\Downloads\\Takeout')).toBe(true);
  });

  it('does not use substring matching and checks path boundaries', () => {
    expect(isTempLikePath('/Volumes/Archive/Desktop Videos')).toBe(false);
    expect(isPathWithin('/library/year/file.mp4', '/library')).toBe(true);
    expect(isPathWithin('/library-other/file.mp4', '/library')).toBe(false);
  });
});
