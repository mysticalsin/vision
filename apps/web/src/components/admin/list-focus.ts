import { useRef } from 'react';

/** Marks the delete or remove button on a settings row. The helper reads these in list order. */
export const ROW_DELETE_ATTR = 'data-settings-row-delete';

export function canTakeFocus(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el instanceof HTMLButtonElement && el.disabled) return false;
  if (el.getAttribute('aria-disabled') === 'true') return false;
  if (el.closest('[hidden]')) return false;
  return true;
}

/**
 * Focus `el` and show the ring. A pointer click leaves the browser in pointer modality, so a plain
 * `focus()` lands on the next control without `:focus-visible` and the ring stays off. A heading is
 * made programmatically focusable and stays out of the tab order.
 */
export function placeFocus(el: HTMLElement) {
  if (!canTakeFocus(el)) return;
  const naturally = el.matches(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]',
  );
  if (!naturally) el.tabIndex = -1;
  el.focus({ focusVisible: true });
}

function firstFocusable(candidates: readonly (HTMLElement | null)[]) {
  return candidates.find((el): el is HTMLElement => canTakeFocus(el)) ?? null;
}

/**
 * The control that should take focus after a confirmed delete.
 * `controls` is the row delete buttons in list order, captured before the row leaves.
 * The next row's button, the previous when this row was last, or the first focusable
 * empty-list candidate (add button, then heading) when nothing remains.
 */
export function focusAfterRowDelete(
  controls: readonly HTMLElement[],
  index: number,
  empty: readonly (HTMLElement | null)[],
  list: ParentNode | null,
): HTMLElement | null {
  if (index < 0 || controls.length === 0) return null;
  if (controls.length === 1) return firstFocusable(empty);
  const next = controls[index + 1];
  const previous = controls[index - 1];
  if (index < controls.length - 1 && canTakeFocus(next ?? null)) return next ?? null;
  if (index >= controls.length - 1 && canTakeFocus(previous ?? null)) return previous ?? null;

  const deleted = controls[index];
  const live = (
    list
      ? [...list.querySelectorAll<HTMLElement>(`[${ROW_DELETE_ATTR}]`)]
      : controls.filter((el) => canTakeFocus(el))
  ).filter((el) => el !== deleted);
  if (live.length === 0) return firstFocusable(empty);
  if (index < controls.length - 1) return live[Math.min(index, live.length - 1)] ?? null;
  return live[live.length - 1] ?? null;
}

/** Remembers the clicked row, then arms a successor when the delete actually removes it. */
export function useRowDeleteFocus() {
  const snapshot = useRef<{ controls: HTMLElement[]; index: number } | null>(null);
  const successor = useRef<HTMLElement | null>(null);

  const remember = (trigger: HTMLElement) => {
    const list = trigger.closest('ul, ol, [role="list"]');
    const controls = list ? [...list.querySelectorAll<HTMLElement>(`[${ROW_DELETE_ATTR}]`)] : [];
    snapshot.current = { controls, index: controls.indexOf(trigger) };
  };

  const arm = (list: ParentNode | null, empty: readonly (HTMLElement | null)[]) => {
    const shot = snapshot.current;
    snapshot.current = null;
    if (!shot) return;
    successor.current = focusAfterRowDelete(shot.controls, shot.index, empty, list);
  };

  const onCloseAutoFocus = (event: Event) => {
    const next = successor.current;
    successor.current = null;
    snapshot.current = null;
    if (!canTakeFocus(next)) return;
    event.preventDefault();
    placeFocus(next);
  };

  return { remember, arm, onCloseAutoFocus };
}
