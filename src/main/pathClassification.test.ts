import fs from 'node:fs';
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
    expect(isTempLikePath('C:\\Users\\me\\OneDrive\\Desktop\\Takeout')).toBe(true);
  });

  it('does not use substring matching and checks path boundaries', () => {
    expect(isTempLikePath('/Volumes/Archive/Desktop Videos')).toBe(false);
    expect(isPathWithin('/library/year/file.mp4', '/library')).toBe(true);
    expect(isPathWithin('/library-other/file.mp4', '/library')).toBe(false);
  });

  it('keeps Linux containment case-sensitive', () => {
    expect(isPathWithin('/data/library/file.mp4', '/data/Library', 'linux')).toBe(false);
    expect(isPathWithin('/users/me/file.mp4', '/Users/Me', 'darwin')).toBe(true);
    expect(isPathWithin('C:\\Users\\ME\\file.mp4', 'c:\\users\\me', 'win32')).toBe(true);
  });

  it('follows a durable-looking symlink into a temporary root', () => {
    const link = path.join(process.cwd(), `.downloads-link-${process.pid}`);
    try {
      fs.symlinkSync(os.tmpdir(), link, 'dir');
      expect(isTempLikePath(path.join(link, 'video.mp4'))).toBe(true);
    } finally {
      fs.rmSync(link, { force: true });
    }
  });
});
