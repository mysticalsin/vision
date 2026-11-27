import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AiTab } from '@/components/admin/settings/AiTab';
import { json, renderWithProviders, stubApi } from './helpers';

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function filesIn(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesIn(path));
    else if (entry.name.endsWith('.tsx')) out.push(path);
  }
  return out;
}

/**
 * Words that must not appear in the interface. A property access such as
 * `HTMLElement.prototype` is not that copy: the dot keeps it out.
 */
const BANNED_INTERFACE_COPY =
  /Demo AI|non-confidential videos|Workers AI \(demo\)|(?<!\.)\bprototype\b|\bbeta\b|sample-only|test mode/i;

describe('no demo AI wording', () => {
  it('does not render the demo banner, the Demo badge, or demo provider copy', async () => {
    stubApi({
      '/api/admin/settings': () =>
        json({
          retentionMonths: 24,
          rightsGate: 'off',
          aiProvider: 'workers-ai',
          demoAiBanner: true,
        }),
    });
    renderWithProviders(<AiTab />);
    expect(await screen.findByText('In use')).toBeInTheDocument();
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/Demo AI: use non-confidential videos only/);
    expect(text).not.toMatch(/Workers AI \(demo\)/);
    expect(text).not.toMatch(/\bDemo\b/);
    expect(text).not.toMatch(/non-confidential/i);
    expect(text).not.toMatch(/prototype|beta|test mode|sample-only/i);
  });

  it('keeps demo, prototype, beta, and sample-only wording out of the interface source', () => {
    expect('HTMLElement.prototype').not.toMatch(BANNED_INTERFACE_COPY);
    expect('a prototype').toMatch(BANNED_INTERFACE_COPY);
    for (const file of filesIn(join(process.cwd(), 'src'))) {
      expect(stripComments(readFileSync(file, 'utf8')), file).not.toMatch(BANNED_INTERFACE_COPY);
    }
  });
});
