import { afterEach, describe, expect, it } from 'vitest';
import { clearViewerStorage, installViewerStorageGuard } from './viewer-storage';

describe('viewer storage guard', () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('blocks setItem, property assignment, removeItem and clear before Allow, and stores nothing', () => {
    localStorage.setItem('vision-theme', 'dark');
    sessionStorage.setItem('vision.watched', '1');
    const restore = installViewerStorageGuard();
    try {
      sessionStorage.setItem('vision.reel', '2');
      sessionStorage['vision.uploads'] = '{}';
      localStorage.removeItem('vision-theme');
      localStorage.clear();
      expect(sessionStorage.getItem('vision.reel')).toBeNull();
      expect(sessionStorage.getItem('vision.uploads')).toBeNull();
      expect(localStorage.getItem('vision-theme')).toBe('dark');
      expect(sessionStorage.getItem('vision.watched')).toBe('1');
      expect([...Object.keys(sessionStorage)].sort()).toEqual(['vision.watched']);
      clearViewerStorage();
      expect(localStorage.getItem('vision-theme')).toBeNull();
      expect(sessionStorage.getItem('vision.watched')).toBeNull();
    } finally {
      restore();
    }
  });
});
