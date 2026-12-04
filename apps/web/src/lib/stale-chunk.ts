import type { ComponentType } from 'react';

const MARKER = 'r';

/** A script from the previous build: the browser asked for a module and got a failure or the page. */
export function isStaleChunkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : '';
  return (
    message.includes('Failed to fetch dynamically imported module') ||
    message.includes('error loading dynamically imported module') ||
    message.includes('Importing a module script failed') ||
    message.includes('MIME type')
  );
}

/**
 * One automatic reload, remembered on the address so a second failure can show the error.
 * A second report in the same document does not reload again and does not show the error.
 * Returns true when a reload is already underway or this call started one.
 */
let reloading = false;
let unloading = false;
let reloadTimer: number | null = null;
let seenLocation: Location | null = null;

function cancelPendingReload(): void {
  if (reloadTimer !== null) {
    window.clearTimeout(reloadTimer);
    reloadTimer = null;
  }
  reloading = false;
}

export function beginReload(): boolean {
  if (seenLocation !== window.location) {
    seenLocation = window.location;
    cancelPendingReload();
    unloading = false;
  }
  if (unloading) return false;
  if (reloading) return true;
  const url = new URL(window.location.href);
  if (url.searchParams.get(MARKER) === '1') return false;
  const path = window.location.pathname;
  reloading = true;
  // A navigation that cancels an in-flight module also reports a preload failure. Wait a turn
  // and reload only if we are still on the page whose script failed and not unloading.
  reloadTimer = window.setTimeout(() => {
    reloadTimer = null;
    if (unloading || window.location.pathname !== path) {
      reloading = false;
      return;
    }
    const url = new URL(window.location.href);
    if (url.searchParams.get(MARKER) === '1') return;
    url.searchParams.set(MARKER, '1');
    window.location.replace(`${url.pathname}${url.search}${url.hash}`);
  }, 100);
  return true;
}

/** Removes the reload marker after the page's own script has loaded. */
export function stripReloadMarker(): void {
  const url = new URL(window.location.href);
  if (url.searchParams.get(MARKER) !== '1') return;
  url.searchParams.delete(MARKER);
  const next = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState(window.history.state, '', next);
}

/** Loads a lazy page. A stale script reloads once; any other failure is left for the route error. */
export function loadDefault(
  load: () => Promise<{ default: ComponentType }>,
): Promise<{ Component: ComponentType }> {
  return load()
    .then((mod) => {
      stripReloadMarker();
      return { Component: mod.default };
    })
    .catch((error: unknown) => {
      if (isStaleChunkError(error) && beginReload()) return new Promise(() => {});
      throw error;
    });
}

let installed = false;

/** Vite reports a preload failure on this event before the import rejection. */
export function installStaleChunkReload(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const markUnloading = () => {
    unloading = true;
    cancelPendingReload();
  };
  window.addEventListener('beforeunload', markUnloading);
  window.addEventListener('pagehide', markUnloading);
  window.addEventListener('pageshow', () => {
    unloading = false;
  });
  window.addEventListener('vite:preloadError', (event) => {
    if (beginReload()) event.preventDefault();
  });
}
