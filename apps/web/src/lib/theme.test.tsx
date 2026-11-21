import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ThemeProvider, useTheme } from './theme';

function Controls() {
  const { setTheme } = useTheme();
  return (
    <>
      <button type="button" onClick={() => setTheme('dark')}>
        Use dark
      </button>
      <button type="button" onClick={() => setTheme('light')}>
        Use light
      </button>
    </>
  );
}

/** `theme-init.js` is not in this suite. Only `applyTheme` can set `data-theme` here. */
describe('applyTheme data-theme', () => {
  afterEach(() => {
    document.documentElement.classList.remove('dark');
    delete document.documentElement.dataset.theme;
    localStorage.clear();
  });

  it('writes data-theme for the resolved theme, including a later choice', async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider>
        <Controls />
      </ThemeProvider>,
    );
    expect(document.documentElement.dataset.theme).toBe('light');

    await user.click(screen.getByRole('button', { name: 'Use dark' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Use light' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });
});
