import { useEffect } from 'react';
import { BROWSER_STORES } from '@vision/core';

/** Keys a screening page may keep, and only after the viewer clicks Allow. */
export const VIEWER_STORAGE_KEYS = BROWSER_STORES.map((store) => store.key);

let persist = false;
/** Lets clearViewerStorage remove its own keys while writes stay blocked. */
let clearing = false;
let depth = 0;
let originalSet: typeof Storage.prototype.setItem | null = null;
let originalRemove: typeof Storage.prototype.removeItem | null = null;
let originalClear: typeof Storage.prototype.clear | null = null;
let restoreWindows: (() => void) | null = null;

function writesAllowed(): boolean {
  return persist;
}

/**
 * jsdom applies a named property write to the storage map directly. A browser calls setItem.
 * Replacing the window properties covers both, and is skipped when the host object cannot be replaced.
 */
function guardWindowStorage(name: 'localStorage' | 'sessionStorage'): (() => void) | null {
  const real = window[name];
  const proxy = new Proxy(real, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, prop, value) {
      if (typeof prop !== 'string' || !writesAllowed()) return true;
      target.setItem(prop, String(value));
      return true;
    },
    deleteProperty(target, prop) {
      if (typeof prop !== 'string' || (!writesAllowed() && !clearing)) return true;
      target.removeItem(prop);
      return true;
    },
    defineProperty(target, prop, descriptor) {
      if (typeof prop !== 'string' || !writesAllowed()) return true;
      if (descriptor.value !== undefined) target.setItem(prop, String(descriptor.value));
      return true;
    },
  });
  const previous = Object.getOwnPropertyDescriptor(window, name);
  try {
    Object.defineProperty(window, name, {
      configurable: true,
      enumerable: true,
      get: () => proxy,
    });
  } catch {
    return null;
  }
  return () => {
    if (previous) Object.defineProperty(window, name, previous);
    else delete window[name];
  };
}

/**
 * While a viewer page is open, nothing is written to localStorage or sessionStorage until Allow.
 * removeItem and clear are blocked too, except the explicit wipe of viewer keys.
 * Staff pages never install this, so their own keys keep working.
 */
export function installViewerStorageGuard(): () => void {
  if (depth === 0) {
    originalSet = Storage.prototype.setItem;
    originalRemove = Storage.prototype.removeItem;
    originalClear = Storage.prototype.clear;
    const savedSet = originalSet;
    const savedRemove = originalRemove;
    const savedClear = originalClear;
    Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
      if (!writesAllowed()) return;
      savedSet.call(this, key, value);
    };
    Storage.prototype.removeItem = function (this: Storage, key: string) {
      if (!writesAllowed() && !clearing) return;
      savedRemove.call(this, key);
    };
    Storage.prototype.clear = function (this: Storage) {
      if (!writesAllowed()) return;
      savedClear.call(this);
    };
    const restoreLocal = guardWindowStorage('localStorage');
    const restoreSession = guardWindowStorage('sessionStorage');
    restoreWindows = () => {
      restoreLocal?.();
      restoreSession?.();
    };
  }
  depth += 1;
  persist = false;
  return () => {
    depth -= 1;
    if (depth === 0 && originalSet && originalRemove && originalClear) {
      Storage.prototype.setItem = originalSet;
      Storage.prototype.removeItem = originalRemove;
      Storage.prototype.clear = originalClear;
      originalSet = null;
      originalRemove = null;
      originalClear = null;
      restoreWindows?.();
      restoreWindows = null;
      persist = false;
      clearing = false;
    }
  };
}

export function setViewerPersistence(on: boolean): void {
  persist = on;
}

/** Removes the viewer keys from both stores. The HttpOnly viewer cookie is not one of them. */
export function clearViewerStorage(): void {
  clearing = true;
  try {
    for (const key of VIEWER_STORAGE_KEYS) {
      try {
        localStorage.removeItem(key);
      } catch {
        /* storage blocked */
      }
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* storage blocked */
      }
    }
  } finally {
    clearing = false;
  }
}

/** Blocks browser storage for the lifetime of a viewer page. */
export function useViewerStorageGuard(): void {
  useEffect(() => installViewerStorageGuard(), []);
}
