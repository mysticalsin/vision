import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Backdrop } from '@/components/brand/Backdrop';

describe('Backdrop', () => {
  it('marks the night surface so the light scrollbar gutter is not reserved', () => {
    const { container } = render(
      <Backdrop>
        <h1>Verify your email to open this screening</h1>
      </Backdrop>,
    );
    expect(container.firstElementChild).toHaveClass('vx-night');
  });
});
