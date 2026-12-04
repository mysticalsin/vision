import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { ADMIN_STATE, expect, test } from './fixtures';

const RFP = `Buyer: TEST Harbour
Need: A warehouse delivery plan for TEST Harbour
Scope: One region
`;

test.use({ storageState: ADMIN_STATE });

function zipText(bytes: Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'bid-out-'));
  const file = join(dir, 'proposal.zip');
  writeFileSync(file, bytes);
  return execFileSync(
    'python3',
    [
      '-c',
      `import zipfile,sys
z=zipfile.ZipFile(sys.argv[1])
parts=[]
for name in z.namelist():
    if name.endswith(('.xml','.rels')):
        parts.append(z.read(name).decode('utf-8','ignore'))
print('\\n'.join(parts))`,
      file,
    ],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
  );
}

async function boxesOverlap(page: Page, film: string, notice: string): Promise<boolean> {
  return page.evaluate(
    ([filmSelector, noticeSelector]: readonly [string, string]) => {
      const filmBox = document.querySelector(filmSelector)?.getBoundingClientRect();
      const noticeBox = document.querySelector(noticeSelector)?.getBoundingClientRect();
      if (!filmBox || !noticeBox || filmBox.height === 0 || noticeBox.height === 0) return true;
      return !(
        filmBox.bottom <= noticeBox.top ||
        noticeBox.bottom <= filmBox.top ||
        filmBox.right <= noticeBox.left ||
        noticeBox.right <= filmBox.left
      );
    },
    [film, notice] as const,
  );
}

test('a dropped RFP becomes a landing page, a PowerPoint, and a Word document', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const opens: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/landing-opens')) {
      opens.push(request.url());
    }
  });

  await page.goto('/bids');
  const pipeline = page.getByTestId('bids-page');
  await expect(page.getByRole('heading', { name: 'Bid Pipeline', exact: true })).toBeVisible();
  await expect(pipeline.locator('#rfp-company option', { hasText: 'Montu' })).toHaveCount(0);
  await expect(pipeline.locator('#rfp-company option', { hasText: 'Mantu' })).toHaveCount(1);
  await expect(pipeline.locator('#rfp-company option', { hasText: 'Amaris' })).toHaveCount(1);
  await expect(pipeline.locator('#bid-model-provider')).toHaveCount(0);
  await expect(pipeline.getByTestId('studio-model-panel')).toHaveCount(0);
  await expect(pipeline.getByLabel('Provider')).toHaveCount(0);
  await expect(pipeline.getByLabel('Key')).toHaveCount(0);
  await expect(pipeline).not.toContainText('Anthropic');
  await expect(pipeline).not.toContainText('Gemini');
  await expect(pipeline).not.toContainText('Claude');

  const name = `harbour-${testInfo.project.name}.txt`;
  let createdBidId: string | null = null;
  try {
    await page.locator('#rfp-file').setInputFiles({
      name,
      mimeType: 'text/plain',
      buffer: Buffer.from(RFP),
    });
    await expect(page.getByTestId('field-buyer')).toContainText('TEST Harbour');
    createdBidId = /\/bids\/([^/?#]+)/.exec(page.url())?.[1] ?? null;
    const past = page.getByTestId('past-work');
    await expect(past).toBeVisible();
    await expect(past).toHaveAttribute('data-origin', 'local-sample');
    await expect(past).toContainText('Spotlight Rev is not connected');
    await expect(past).not.toContainText('Stories on this page were pulled from Spotlight Rev.');
    await expect(past).toContainText('Mantu');
    await expect(past).not.toContainText('Montu');

    const outputs = page.getByTestId('bid-outputs');
    await expect(outputs.getByRole('link', { name: 'Landing page' })).toBeVisible();
    await expect(outputs.getByRole('link', { name: 'PowerPoint' })).toBeVisible();
    await expect(outputs.getByRole('link', { name: 'Word document' })).toBeVisible();
    await expect(page.getByTestId('bid-page')).not.toContainText('Anthropic');
    await expect(page.getByTestId('bid-page')).not.toContainText('Gemini');
    await expect(page.getByTestId('bid-page')).not.toContainText('Claude');

    await outputs.getByRole('link', { name: 'Landing page' }).click();
    await expect(page.getByTestId('landing-page')).toBeVisible();
    await expect(page.locator('.story-page')).toHaveAttribute('data-customer', 'mantu');
    await expect(page.locator('.story-title')).toBeVisible();
    const film = page.locator('[data-region="film"] video');
    await expect(film).toBeVisible();
    await expect(film).toHaveAttribute('src', '/landings/mantu.mp4');
    const notice = page.getByRole('dialog', { name: 'Accept tracking?' });
    await expect(notice).toBeVisible();
    await expect(page.getByRole('button', { name: 'Accept' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Refuse' })).toBeVisible();
    expect(await boxesOverlap(page, '[data-region="film"] video', '.story-cookie')).toBe(false);
    await page.reload();
    await expect(page.getByRole('dialog', { name: 'Accept tracking?' })).toBeVisible();
    expect(await page.evaluate(() => document.cookie)).not.toContain('vision_landing_track');
    expect(opens).toEqual([]);
    await expect(page.getByTestId('landing-page')).not.toContainText('Anthropic');
    await expect(page.getByTestId('landing-page')).not.toContainText('Gemini');

    await page.goBack();
    await expect(outputs.getByRole('link', { name: 'PowerPoint' })).toBeVisible();

    const pptxDownload = page.waitForEvent('download');
    await outputs.getByRole('link', { name: 'PowerPoint' }).click();
    const pptx = await pptxDownload;
    expect(pptx.suggestedFilename()).toBe('proposal.pptx');
    const pptxPath = await pptx.path();
    expect(pptxPath).toBeTruthy();
    const pptxBytes = await import('node:fs').then((fs) => fs.readFileSync(pptxPath as string));
    expect(pptxBytes.subarray(0, 2).toString()).toBe('PK');
    const pptxText = zipText(pptxBytes);
    expect(pptxText).toContain('TEST Harbour');
    expect(pptxText).not.toContain('Montu');

    const docxDownload = page.waitForEvent('download');
    await outputs.getByRole('link', { name: 'Word document' }).click();
    const docx = await docxDownload;
    expect(docx.suggestedFilename()).toBe('proposal.docx');
    const docxPath = await docx.path();
    expect(docxPath).toBeTruthy();
    const docxBytes = await import('node:fs').then((fs) => fs.readFileSync(docxPath as string));
    expect(docxBytes.subarray(0, 2).toString()).toBe('PK');
    const docxText = zipText(docxBytes);
    expect(docxText).toContain('TEST Harbour');
    expect(docxText).not.toContain('Montu');

    await page.goto('/for/mantu');
    await expect(page.locator('.story-page')).toHaveAttribute('data-customer', 'mantu');
    await expect(page.getByRole('heading', { level: 1 })).not.toContainText('TEST Harbour');
    await expect(page.locator('body')).not.toContainText('TEST Harbour');

    await page.goto('/for/montu');
    await expect(page.getByRole('heading', { name: 'This page is not available.' })).toBeVisible();

    await page.goto('/bids');
    await expect(page.getByTestId('bids-page')).not.toContainText('Anthropic');
    await expect(page.getByTestId('bids-page')).not.toContainText('Gemini');
    await expect(page.getByTestId('bids-page')).not.toContainText('Claude');
    await expect(page.getByTestId('studio-model-panel')).toHaveCount(0);
  } finally {
    if (createdBidId) {
      const origin = new URL(page.url()).origin;
      await page.request
        .delete(`/api/bids/${createdBidId}`, {
          headers: { 'X-Vision-Request': '1', Origin: origin },
        })
        .catch(() => undefined);
    }
  }
});
