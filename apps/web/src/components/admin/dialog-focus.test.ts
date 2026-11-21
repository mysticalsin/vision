import { describe, expect, it } from 'vitest';
import { canTakeFocus, focusAfterRowRemove, resolveOpenerFocus } from './dialog-focus';

function button(disabled = false) {
  const el = document.createElement('button');
  el.type = 'button';
  if (disabled) el.disabled = true;
  document.body.append(el);
  return el;
}

describe('focusAfterRowRemove', () => {
  it('skips a disabled neighbour and focuses the next focusable control', () => {
    const north = button();
    const west = button();
    const east = button(true);
    const south = button();
    const list = document.createElement('ul');
    for (const control of [north, west, east, south]) {
      control.dataset.taxonomyRemove = '';
      list.append(control);
    }
    document.body.append(list);

    const successor = focusAfterRowRemove(
      [north, west, east, south],
      1,
      [],
      list,
      [document.body],
    );
    expect(successor).toBe(south);
    expect(canTakeFocus(successor)).toBe(true);

    list.remove();
    for (const control of [north, west, east, south]) control.remove();
  });

  it('falls back to the opener and then the list container when every neighbour is disabled', () => {
    const only = button(true);
    const opener = button();
    const add = document.createElement('input');
    const list = document.createElement('ul');
    only.dataset.taxonomyRemove = '';
    list.append(only);
    document.body.append(list, add, opener);

    const withAdd = focusAfterRowRemove([only], 0, [add], list, [opener, list]);
    expect(withAdd).toBe(add);

    const allDisabled = focusAfterRowRemove([only], 0, [], list, [opener, list]);
    expect(allDisabled).toBe(opener);

    list.remove();
    only.remove();
    opener.remove();
    add.remove();
  });
});

describe('resolveOpenerFocus', () => {
  function heading() {
    const el = document.createElement('h2');
    el.textContent = 'Customers';
    document.body.append(el);
    return el;
  }

  it('uses the opener when it can take focus', () => {
    const opener = button();
    const title = heading();
    expect(resolveOpenerFocus(opener, [title])).toBe(opener);
    opener.remove();
    title.remove();
  });

  it('falls back to a heading when the opener is disconnected', () => {
    const opener = button();
    const title = heading();
    opener.remove();
    expect(resolveOpenerFocus(opener, [title])).toBe(title);
    expect(document.activeElement).not.toBe(document.body);
    title.remove();
  });

  it('falls back to a heading when the opener is disabled', () => {
    const opener = button(true);
    const title = heading();
    expect(resolveOpenerFocus(opener, [title])).toBe(title);
    opener.remove();
    title.remove();
  });
});