import { render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Backdrop } from './Backdrop';

describe('Backdrop', () => {
  afterEach(() => {
    document.documentElement.classList.remove('vx-backdrop');
  });

  it('marks the document while mounted so the scrollbar gutter can use the hero', () => {
    const view = render(
      <Backdrop>
        <p>Hero</p>
      </Backdrop>,
    );
    expect(document.documentElement.classList.contains('vx-backdrop')).toBe(true);
    view.unmount();
    expect(document.documentElement.classList.contains('vx-backdrop')).toBe(false);
  });
});
