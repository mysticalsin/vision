import { useRef } from 'react';

export function canTakeFocus(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el instanceof HTMLButtonElement && el.disabled) return false;
  if (el.getAttribute('aria-disabled') === 'true') return false;
  if (el.closest('[hidden]')) return false;
  return true;
}

/** Focus `el` and show its ring. A heading is made programmatically focusable and stays out of the tab order. */
export function placeFocus(el: HTMLElement) {
  if (!canTakeFocus(el)) return;
  const naturally = el.matches(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]',
  );
  if (!naturally) el.tabIndex = -1;
  // Chrome keeps pointer modality after a click on Close, Cancel, or the backdrop, so a bare
  // focus() returns to the right control with no ring. Ask for the indicator.
  el.focus({ focusVisible: true });
}

function firstFocusable(candidates: readonly (HTMLElement | null)[]) {
  return candidates.find((el): el is HTMLElement => canTakeFocus(el)) ?? null;
}

/** The opener when it is still focusable, otherwise the first stable fallback (heading or container). */
export function resolveOpenerFocus(
  opener: HTMLElement | null,
  fallback: readonly (HTMLElement | null)[],
): HTMLElement | null {
  if (canTakeFocus(opener)) return opener;
  return firstFocusable(fallback);
}

function nearestFocusable(live: readonly HTMLElement[], start: number): HTMLElement | null {
  for (let i = Math.max(0, start); i < live.length; i += 1) {
    const candidate = live[i];
    if (canTakeFocus(candidate ?? null)) return candidate ?? null;
  }
  for (let i = Math.min(start, live.length - 1); i >= 0; i -= 1) {
    const candidate = live[i];
    if (canTakeFocus(candidate ?? null)) return candidate ?? null;
  }
  return null;
}

/** After a row is removed, focus the next matching control, the previous one, or an empty-list target. */
export function focusAfterRowRemove(
  controls: readonly HTMLElement[],
  index: number,
  empty: readonly (HTMLElement | null)[],
  list: ParentNode | null,
  fallback: readonly (HTMLElement | null)[] = [],
): HTMLElement | null {
  if (index < 0 || controls.length === 0) return firstFocusable([...empty, ...fallback]);
  if (controls.length === 1) return firstFocusable([...empty, ...fallback]);
  const next = controls[index + 1];
  const previous = controls[index - 1];
  if (index < controls.length - 1 && canTakeFocus(next ?? null)) return next ?? null;
  if (index >= controls.length - 1 && canTakeFocus(previous ?? null)) return previous ?? null;

  const deleted = controls[index];
  const live = (
    list
      ? [...list.querySelectorAll<HTMLElement>('[data-taxonomy-remove]')]
      : controls.filter((el) => canTakeFocus(el))
  ).filter((el) => el !== deleted);
  if (live.length === 0) return firstFocusable([...empty, ...fallback]);
  const start = index < controls.length - 1 ? Math.min(index, live.length - 1) : live.length - 1;
  const near = nearestFocusable(live, start);
  if (near) return near;
  return firstFocusable([...empty, ...fallback]);
}

/** Remembers the opener when a dialog opens and restores it on close unless a successor was chosen. */
export function useDialogOpener(getFallback?: () => readonly (HTMLElement | null)[]) {
  const opener = useRef<HTMLElement | null>(null);

  const capture = (trigger?: HTMLElement | null) => {
    const current = trigger ?? document.activeElement;
    opener.current = current instanceof HTMLElement && current !== document.body ? current : null;
  };

  const onCloseAutoFocus = (event: Event) => {
    if (event.defaultPrevented) return;
    const target = opener.current;
    opener.current = null;
    const restore = resolveOpenerFocus(target, getFallback?.() ?? []);
    if (!restore) return;
    event.preventDefault();
    placeFocus(restore);
  };

  return { capture, onCloseAutoFocus };
}

/** Arms a one-shot successor for the next dialog close (e.g. after a confirmed row delete). */
export function useDialogSuccessor() {
  const successor = useRef<HTMLElement | null>(null);

  const arm = (next: HTMLElement | null) => {
    successor.current = next;
  };

  const onCloseAutoFocus = (event: Event) => {
    const next = successor.current;
    successor.current = null;
    if (!canTakeFocus(next)) return;
    event.preventDefault();
    placeFocus(next);
  };

  return { arm, onCloseAutoFocus };
}
