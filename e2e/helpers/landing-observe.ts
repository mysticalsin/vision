import type { Page } from '@playwright/test';

export interface ReadLandingSurface {
  accent: string;
  highlight: string;
  font: string;
  motion: 'on' | 'off';
  regions: string[];
}

/** Read the landing marks from our own page. This does not open another site. */
export async function readLandingSurface(page: Page): Promise<ReadLandingSurface> {
  return page.locator('.story-page').evaluate((root) => {
    const motion = root.getAttribute('data-motion') === 'off' ? 'off' : 'on';
    const regions = [...root.querySelectorAll('[data-region]')].map(
      (node) => node.getAttribute('data-region') ?? '',
    );
    return {
      accent: root.getAttribute('data-accent') ?? '',
      highlight: root.getAttribute('data-highlight') ?? '',
      font: root.getAttribute('data-font') ?? '',
      motion,
      regions,
    };
  });
}
