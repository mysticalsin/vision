import type { Page } from '@playwright/test';
import {
  ADMIN_STATE,
  expect,
  readCode,
  signInThroughUi,
  test,
  toastText,
  uniqueEmail,
} from './fixtures';
import { expectNoSeriousViolations } from './helpers/a11y';

test('an admin sign-in link asks for confirmation and does not sign in when opened', async ({
  page,
}) => {
  const token = 'A'.repeat(43);
  await page.goto(`/api/auth/link/${token}?next=https://evil.example`);
  await expect(page).toHaveURL(new RegExp(`/sign-in/link/${token}$`));
  await expect(page.getByRole('heading', { name: 'Sign in to Vision' })).toBeVisible();
  await expect(page.getByText(/Opening the email does not use it/)).toBeVisible();
  await expectNoSeriousViolations(page);
  await page.getByRole('button', { name: 'Continue and sign in' }).click();
  await expect(page).toHaveURL(/\/sign-in\?link=expired$/);
  await expect(page.getByRole('alert')).toContainText('sign-in link has expired');
  await expect(page).not.toHaveURL(/evil/);
});

function watchTokenReferers(page: Page, token: string) {
  const subresources: { url: string; referer: string }[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (!url.includes('/theme-init.js') && !url.includes('/assets/')) return;
    subresources.push({ url, referer: req.headers()['referer'] ?? '' });
  });
  return {
    subresources,
    expectNoToken() {
      expect(subresources.some((req) => req.url.includes('/theme-init.js'))).toBe(true);
      expect(subresources.some((req) => req.url.includes('/assets/'))).toBe(true);
      for (const req of subresources) expect(req.referer, req.url).not.toContain(token);
    },
  };
}

test('the confirm page does not send the token on theme-init or hashed assets', async ({
  page,
}) => {
  const token = 'C'.repeat(43);
  const watched = watchTokenReferers(page, token);
  await page.goto(`/sign-in/link/${token}`);
  await expect(page.getByRole('button', { name: 'Continue and sign in' })).toBeVisible();
  watched.expectNoToken();
});

test('a mixed-case confirm URL is a 404 and does not send the token', async ({ page }) => {
  const token = 'D'.repeat(43);
  const watched = watchTokenReferers(page, token);
  const response = await page.goto(`/Sign-in/link/${token}`);
  expect(response?.headers()['referrer-policy']).toBe('no-referrer');
  expect(response?.headers()['cache-control']).toBe('no-store');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue and sign in' })).toHaveCount(0);
  watched.expectNoToken();
  const linkCase = watchTokenReferers(page, token);
  const again = await page.goto(`/sign-in/Link/${token}`);
  expect(again?.headers()['referrer-policy']).toBe('no-referrer');
  expect(again?.headers()['cache-control']).toBe('no-store');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  linkCase.expectNoToken();
});

test('the expired-link alert has no rise delay when motion is reduced', async ({ page }) => {
  await page.goto('/sign-in?link=expired');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('sign-in link has expired');
  // The card keeps animation-delay: 80ms inline. Only the .vx-rise rule in globals.css
  // sets the used delay to 0s. Playwright emulates prefers-reduced-motion.
  const timing = await alert.evaluate((node) => {
    const rise = node.closest('.vx-rise');
    if (!(rise instanceof HTMLElement)) return { inline: '', used: '' };
    return { inline: rise.style.animationDelay, used: getComputedStyle(rise).animationDelay };
  });
  expect(timing.inline).toBe('80ms');
  expect(timing.used).toBe('0s');
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`sign-in (${scheme} theme)`, () => {
    test.use({ colorScheme: scheme });

    test('a member signs in with an emailed code and lands on the library', async ({ page }) => {
      const email = uniqueEmail();
      await signInThroughUi(page, email);

      await expect(page).toHaveURL('/');
      await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
      const nav = page.getByRole('navigation', { name: 'Primary' });
      await expect(nav.getByRole('link', { name: 'Customers' })).toBeVisible();
      await expect(nav.getByRole('link', { name: 'Anonymised' })).toBeVisible();
      await expect(nav.getByRole('link', { name: 'My screenings' })).toBeVisible();
      await expect(page.getByText('Admin', { exact: true })).toHaveCount(0);
      await expect(nav.getByRole('link', { name: 'Upload' })).toHaveCount(0);
    });

    test('a member opening /admin is told the section exists', async ({ page }) => {
      await signInThroughUi(page, uniqueEmail());
      await expect(page).toHaveURL('/');
      await page.goto('/admin');
      await expect(page.getByRole('heading', { name: 'This section exists' })).toBeVisible();
      await page.goto('/admin/users');
      await expect(page.getByRole('heading', { name: 'This section exists' })).toBeVisible();
    });

    test('sign-in has no serious accessibility violations on either step', async ({ page }) => {
      await page.goto('/sign-in');
      await expect(page.getByRole('heading', { name: 'Sign in to Vision' })).toBeVisible();
      await expectNoSeriousViolations(page);

      await page.getByLabel('Work email').fill(uniqueEmail());
      await page.getByRole('button', { name: 'Send code' }).click();
      await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
      await expectNoSeriousViolations(page);
    });

    test('the signed-in shell has no serious accessibility violations', async ({ page }) => {
      await signInThroughUi(page, uniqueEmail());
      await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
      await expectNoSeriousViolations(page);
    });
  });
}

test.describe('sign-in flow', () => {
  test('shows the same generic message whether or not the address can sign in', async ({
    page,
  }) => {
    await page.goto('/sign-in');
    await page.getByLabel('Work email').fill('someone@not-allowed.example');
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    await expect(
      page.getByText("If this address can use Vision, we've sent a code."),
    ).toBeVisible();
  });

  test('rejects an invalid email address before sending anything', async ({ page }) => {
    await page.goto('/sign-in');
    await page.getByLabel('Work email').fill('not-an-email');
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByText('Enter a valid work email address.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sign in to Vision' })).toBeVisible();
  });

  test('a wrong code shows an error, clears the boxes and allows another try', async ({ page }) => {
    const email = uniqueEmail();
    await page.goto('/sign-in');
    await page.getByLabel('Work email').fill(email);
    const since = Date.now();
    await page.getByRole('button', { name: 'Send code' }).click();
    const real = await readCode(page.request, email, since);
    const wrong = real === '000000' ? '111111' : '000000';

    await page.getByLabel('Digit 1 of 6').click();
    await page.keyboard.type(wrong);
    await expect(page.getByRole('alert')).toContainText('not valid or has expired');
    await expect(page.getByLabel('Digit 1 of 6')).toHaveValue('');

    await page.getByLabel('Digit 1 of 6').click();
    await page.keyboard.type(real);
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
  });

  test('pasting the code fills all six boxes and signs in', async ({ page, context }) => {
    const email = uniqueEmail();
    await page.goto('/sign-in');
    await page.getByLabel('Work email').fill(email);
    const since = Date.now();
    await page.getByRole('button', { name: 'Send code' }).click();
    const code = await readCode(page.request, email, since);

    await page.getByLabel('Digit 1 of 6').click();
    await page.evaluate((text) => {
      const data = new DataTransfer();
      data.setData('text', text);
      document.activeElement?.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }, code);
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
    void context;
  });

  test('resend is offered after 30 seconds', async ({ page }) => {
    await page.clock.install();
    await page.goto('/sign-in');
    await page.getByLabel('Work email').fill(uniqueEmail());
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByText(/Resend code in \d+ s/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Resend code' })).toHaveCount(0);
    await page.clock.fastForward(31_000);
    await expect(page.getByRole('button', { name: 'Resend code' })).toBeVisible();
  });

  test('shows the banner when an admin sign-in link has expired', async ({ page }) => {
    await page.goto('/sign-in?link=expired');
    await expect(page.getByRole('alert')).toContainText('sign-in link has expired');
  });

  test('sends signed-out visitors to sign-in and back to the page they asked for', async ({
    page,
  }) => {
    await page.goto('/customers');
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fcustomers$/);
    const email = uniqueEmail();
    await page.getByLabel('Work email').fill(email);
    const since = Date.now();
    await page.getByRole('button', { name: 'Send code' }).click();
    const code = await readCode(page.request, email, since);
    await page.getByLabel('Digit 1 of 6').click();
    await page.keyboard.type(code);
    await expect(page).toHaveURL('/customers');
    await expect(page.getByRole('heading', { level: 1, name: 'Customers' })).toBeVisible();
  });

  test('ignores an external next address (no open redirect)', async ({ page }) => {
    await signInThroughUi(page, uniqueEmail(), '//evil.example/phish');
    await expect(page).toHaveURL('/');
  });

  test('signs out and returns to the sign-in page', async ({ page }) => {
    await signInThroughUi(page, uniqueEmail());
    await page.getByRole('button', { name: /Account menu/ }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.goto('/');
    await expect(page).toHaveURL(/\/sign-in$/);
  });
});

test.describe('routes', () => {
  test('/s/:token is case-sensitive: /S/... is not a screening', async ({ page }) => {
    await page.goto('/s/some-token');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Verify your email to open this screening' }),
    ).toBeVisible();
    await page.goto('/S/some-token');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  });

  test('unknown addresses show the not-found page', async ({ page }) => {
    await page.goto('/no/such/page');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  });
});

test.describe('admin', () => {
  test.use({ storageState: ADMIN_STATE });

  test('an admin sees the Admin section and the admin pages', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Primary' });
    await expect(nav.getByRole('link', { name: 'Users' })).toBeVisible();
    await nav.getByRole('link', { name: 'Users' }).click();
    await expect(page).toHaveURL('/admin/users');
    await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible();
  });
});

test.describe('theme and layout', () => {
  test('the theme choice sticks across a reload', async ({ page }) => {
    await signInThroughUi(page, uniqueEmail());
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
    await page.getByRole('button', { name: 'Theme' }).click();
    await page.getByRole('menuitemradio', { name: 'Dark' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.getByRole('button', { name: 'Theme' }).click();
    await page.getByRole('menuitemradio', { name: 'Light' }).click();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
  });

  test('on a phone the sidebar is a sheet opened from the top bar', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInThroughUi(page, uniqueEmail());
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Primary' })).toBeHidden();
    await page.getByRole('button', { name: 'Open navigation' }).click();
    const nav = page.getByRole('dialog').getByRole('navigation', { name: 'Primary' });
    await expect(nav).toBeVisible();
    await nav.getByRole('link', { name: 'Customers' }).click();
    await expect(page).toHaveURL('/customers');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('menus, sheets and toasts do not break the Content Security Policy', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __csp: string[] };
      w.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) =>
        w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`),
      );
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await signInThroughUi(page, uniqueEmail());
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
    await page.getByRole('button', { name: 'Theme' }).click();
    await expect(page.getByRole('menuitemradio', { name: 'Light' })).toBeVisible();
    await expect(page.locator('html')).toHaveClass(/vx-scroll-locked/);
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).not.toHaveClass(/vx-scroll-locked/);
    await page.getByRole('button', { name: /Account menu/ }).click();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
  });

  test('closing the mobile navigation returns focus to the menu button', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInThroughUi(page, uniqueEmail());
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
    const menu = page.getByRole('button', { name: 'Open navigation' });

    await menu.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(menu).toBeFocused();

    await menu.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(menu).toBeFocused();
  });

  test('a failed sign-out keeps the user signed in and says so', async ({ page }) => {
    await signInThroughUi(page, uniqueEmail());
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
    await page.route('**/api/auth/signout', (route) => route.abort());
    await page.getByRole('button', { name: /Account menu/ }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    // Radix also mirrors a toast into a hidden live region, so the text appears twice: look at the visible one.
    await expect(toastText(page, 'Could not sign out')).toBeVisible();
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
  });

  test('the skip link jumps to the content', async ({ page }) => {
    await signInThroughUi(page, uniqueEmail());
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
    // Focus it directly: Safari's Tab key skips links unless the user changes a setting.
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await skip.focus();
    await expect(skip).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
  });
});

test('sign-in applies the theme from the external script without a CSP violation', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      w.__csp.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  await page.goto('/sign-in');
  await expect(page.getByRole('heading', { name: 'Sign in to Vision' })).toBeVisible();
  const report = await page.evaluate(() => ({
    csp: (window as unknown as { __csp: string[] }).__csp,
    style: document.documentElement.getAttribute('style') ?? '',
    scheme: getComputedStyle(document.documentElement).colorScheme,
  }));
  expect(report.csp).toEqual([]);
  // theme-init.js sets this before the stylesheet. style-src stays 'self'; the attribute is
  // allowed by style-src-attr and names the same scheme the page is using.
  expect(report.scheme).toMatch(/^(light|dark)$/);
  expect(report.style).toMatch(new RegExp(`color-scheme:\\s*${report.scheme}\\s*;?`, 'i'));
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), {
      timeout: 5_000,
    })
    .toMatch(/^(light|dark)$/);
});
