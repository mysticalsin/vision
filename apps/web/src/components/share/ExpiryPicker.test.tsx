import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ExpiryPicker } from './ExpiryPicker';

const HELPER = 'The link works until 23:59:59 UTC on that day';

function describedBy(input: HTMLElement): HTMLElement[] {
  const ids = (input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return ids.map((id) => {
    const node = document.getElementById(id);
    expect(node, `aria-describedby target #${id}`).not.toBeNull();
    return node as HTMLElement;
  });
}

describe('ExpiryPicker helper text', () => {
  it('points the expiry date at the day-end hint', () => {
    render(<ExpiryPicker value={{ kind: 'date', value: '' }} onChange={() => {}} />);
    const input = screen.getByLabelText('Expiry date');
    expect(describedBy(input).some((node) => node.textContent?.includes(HELPER))).toBe(true);
  });

  it('keeps the hint and the error together in aria-describedby', () => {
    render(<ExpiryPicker value={{ kind: 'date', value: '2000-01-01' }} onChange={() => {}} />);
    const nodes = describedBy(screen.getByLabelText('Expiry date'));
    expect(nodes).toHaveLength(2);
    expect(nodes.some((node) => node.textContent?.includes(HELPER))).toBe(true);
    expect(nodes.some((node) => node.getAttribute('role') === 'alert')).toBe(true);
  });
});
