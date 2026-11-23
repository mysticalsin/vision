import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Workerd prints a handled workflow rejection as an info log (workers-sdk#16887).
// These two are the failure test's own step error and the rethrow that ends the instance.
const handledWorkflowFailure = (text: string) =>
  text.includes('uncaught exception') &&
  (text.includes('secret-token-123') ||
    text.includes('PipelineError: Processing failed in step analyze'));
const stdoutWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = ((
  chunk: string | Uint8Array,
  encoding?: BufferEncoding | ((err?: Error | null) => void),
  callback?: (err?: Error | null) => void,
) => {
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  const done = typeof encoding === 'function' ? encoding : callback;
  if (handledWorkflowFailure(text)) {
    done?.();
    return true;
  }
  return stdoutWrite(chunk, encoding as BufferEncoding, callback);
}) as typeof process.stdout.write;

const dir = path.dirname(fileURLToPath(import.meta.url));

// Tests run inside workerd. `wrangler.test.jsonc` mirrors the `dev` environment of
// wrangler.jsonc (local D1/R2, fake providers, no AI/Vectorize) without the environment
// warnings wrangler prints for it. Secrets are test-only values supplied here, never real ones.
// The D1 schema comes from the same migrations production uses (packages/db/migrations),
// applied by test/setup.ts before each test file.
export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(dir, '../../packages/db/migrations'));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.test.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            OTP_PEPPER: 'test-otp-pepper-0123456789abcdef0123456789abcdef',
            SESSION_PEPPER: 'test-session-pepper-0123456789abcdef0123456789',
            PLAYBACK_SECRET: 'test-playback-secret-0123456789abcdef0123456789',
            MEDIA_SECRET: 'test-media-secret-0123456789abcdef0123456789abc',
            SHARE_LINK_KEY: 'test-share-link-key-0123456789abcdef0123456789',
            MEDIA_TOKEN_SECRET: 'test-media-token-secret-0123456789abcdef012345',
            MCP_CREDENTIAL_KEY: 'test-mcp-credential-key-0123456789abcdef0123',
            BOOTSTRAP_ADMIN_EMAIL: 'admin@mantu.com',
          },
        },
      }),
    ],
    test: { setupFiles: ['./test/setup.ts'] },
  };
});
