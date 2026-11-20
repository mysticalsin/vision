import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.cache/**',
      '**/.venv/**',
      '**/.wrangler/**',
      '.superpowers/**',
      // MPEG-TS segments are named *.ts; they are media, not TypeScript.
      'packages/cf/fixtures/**',
      // Tesseract's published worker and wasm glue. Not our source.
      'apps/web/public/assets/tesseract/**',
      // Deliberate violations that exercise the .semgrep.yml rules (never compiled).
      'scripts/security/semgrep-fixtures/**',
    ],
  },
  js.configs.recommended,
  // Plain scripts: Node tooling, and the one classic script the browser loads (apps/web/public).
  { files: ['scripts/**/*.mjs'], languageOptions: { globals: globals.node } },
  // Runs inside the page that draws the corpus. Not a Node script.
  { files: ['scripts/ocr-benchmark/degrade.js'], languageOptions: { globals: globals.browser } },
  { files: ['services/media/qa-odd-upload.mjs'], languageOptions: { globals: globals.node } },
  { files: ['apps/web/public/**/*.js'], languageOptions: { globals: globals.browser } },
  ...tseslint.configs.recommended,
  // packages/core is runtime-agnostic: no platform imports (adapters only).
  {
    files: ['packages/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['cloudflare:*', '@cloudflare/*'],
              message: 'core must not import platform code; use a port.',
            },
          ],
        },
      ],
    },
  },
  // Node built-ins are allowed in tests only.
  {
    files: ['packages/core/**/*.ts'],
    ignores: ['packages/core/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['cloudflare:*', '@cloudflare/*', 'node:*'],
              message: 'core must not import platform or Node code; use a port.',
            },
          ],
        },
      ],
    },
  },
);
