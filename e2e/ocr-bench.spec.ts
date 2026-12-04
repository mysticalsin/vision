import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cer, percentile, wer, withinLatencyBudget } from '../apps/web/src/lib/ocr/score';
import { ADMIN_STATE, expect, test } from './fixtures';

/**
 * Headed recognition check. Playwright retries stay 0 (see playwright.config.ts).
 * The worker is warm before the timed runs. A PDF is rasterised once, then timed.
 */

test.use({ storageState: ADMIN_STATE, headless: false });

interface Fixture {
  name: string;
  file: string;
  mime: string;
  kind: 'clean' | 'degraded';
  expect: 'hold' | 'improve';
  reference: string;
}

interface RunResult {
  texts: string[];
  timesMs: number[];
  pipelineBytes: number;
  steps: string[];
  heapBytes: number | null;
  confidences: number[];
}

const RUNS = 5;
const root = join(process.cwd(), 'e2e', 'fixtures', 'ocr');

test('synthetic pages improve on the degraded set and hold on the clean set', async ({
  page,
}, info) => {
  test.setTimeout(900_000);
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as {
    fixtures: Fixture[];
  };
  await page.goto('/knowledge');
  await expect(page.getByRole('heading', { name: 'Knowledge', exact: true })).toBeVisible();
  await page.waitForFunction(() => '__ocrBench' in window);

  const rows = [];
  for (const fixture of manifest.fixtures) {
    const bytesB64 = readFileSync(join(root, fixture.file)).toString('base64');
    const kind = fixture.file.endsWith('.pdf') ? 'pdf' : 'image';
    const measure = async (mode: 'baseline' | 'upgraded'): Promise<RunResult> =>
      page.evaluate(
        async (request) => {
          const hook = (
            window as Window & {
              __ocrBench?: (body: typeof request) => Promise<RunResult>;
            }
          ).__ocrBench;
          if (!hook) throw new Error('recognition check is not registered');
          return hook(request);
        },
        { bytesB64, mime: fixture.mime, mode, kind, runs: RUNS },
      );
    const baseline = await measure('baseline');
    const upgraded = await measure('upgraded');
    const score = (result: RunResult) => {
      const errors = result.texts.map((text) => cer(text, fixture.reference));
      const words = result.texts.map((text) => wer(text, fixture.reference));
      return {
        cer: percentile(errors, 0.5),
        wer: percentile(words, 0.5),
        p50Ms: percentile(result.timesMs, 0.5),
        p95Ms: percentile(result.timesMs, 0.95),
        pipelineBytes: result.pipelineBytes,
        heapBytes: result.heapBytes,
        steps: result.steps,
        text: result.texts[0] ?? '',
        timesMs: result.timesMs,
      };
    };
    rows.push({
      name: fixture.name,
      kind: fixture.kind,
      expect: fixture.expect,
      reference: fixture.reference,
      baseline: score(baseline),
      upgraded: score(upgraded),
    });
  }

  const report = {
    browser: info.project.name,
    headed: true,
    retries: 0,
    runs: RUNS,
    latency: {
      cleanP95Factor: 1.15,
      cleanP95SlackMs: 750,
      degradedP95Factor: 3,
      degradedP95SlackMs: 1000,
      note: 'Nearest rank. Timed runs start after one warm pass and, for a PDF, after raster.',
    },
    fixtures: rows,
  };
  writeFileSync(
    join(root, `benchmark-${info.project.name}.json`),
    `${JSON.stringify(report, null, 2)}\n`,
  );

  for (const row of rows) {
    expect(row.upgraded.cer, `${row.name} CER`).toBeLessThanOrEqual(row.baseline.cer);
    const budget = row.kind === 'clean' ? 'clean' : 'degraded';
    expect(
      withinLatencyBudget(budget, row.baseline.p95Ms, row.upgraded.p95Ms),
      `${row.name} p95 ${row.upgraded.p95Ms} vs ${row.baseline.p95Ms}`,
    ).toBe(true);
    if (row.expect === 'improve') {
      expect(row.upgraded.cer, `${row.name} should beat the baseline`).toBeLessThan(
        row.baseline.cer,
      );
    }
  }
});
