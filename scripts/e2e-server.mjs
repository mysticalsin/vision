// Starts the app for Playwright: build the SPA, apply the D1 migrations to a fresh local database,
// then run `wrangler dev --env e2e` over HTTPS (fake AI and media, dev-outbox mailer).
// HTTPS because the session cookie is `Secure`: WebKit refuses to store it from a plain-http origin.
// Each browser project gets a server and a database of its own, so what one browser's tests create or change
// (the retention setting, the library, the search index) never reaches the other's:
//   E2E_PORT        port to listen on (default 8788)
//   E2E_HOST        host name the browser uses (default localhost); also the origin in the emailed links.
//                   A different host per server keeps the two session cookies apart in one saved storage state.
//   E2E_SKIP_BUILD  1 = the SPA was built already (by the server started first): do not build it again
// Secrets live in apps/api/.dev.vars.e2e (git-ignored). Random values are written when it is missing.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const api = join(root, 'apps/api');
const cache = join(root, '.cache');
const PORT = process.env.E2E_PORT ?? '8788';
const HOST = process.env.E2E_HOST ?? 'localhost';
const persist = join(api, `.wrangler/e2e-state-${PORT}`);
export const ADMIN_EMAIL = 'admin@mantu.com';

const env = {
  ...process.env,
  // Wrangler skips the migration "continue? (Y/n)" prompt in CI/non-interactive mode; the
  // harness uses stdio: 'inherit' (often a TTY under Playwright), so force non-interactive.
  CI: '1',
  // The recognition check is a separate entry on the Knowledge page. A normal build leaves it out.
  VITE_OCR_BENCH: '1',
  npm_config_cache: join(cache, 'npm'),
  WRANGLER_LOG_PATH: join(cache, 'wrangler'),
  XDG_CONFIG_HOME: join(cache, 'xdg'),
  WRANGLER_SEND_METRICS: 'false',
};
mkdirSync(env.WRANGLER_LOG_PATH, { recursive: true });
mkdirSync(env.XDG_CONFIG_HOME, { recursive: true });

function run(command, args, cwd) {
  const res = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

const varsFile = join(api, '.dev.vars.e2e');
if (!existsSync(varsFile)) {
  const secret = () => randomBytes(32).toString('base64url');
  writeFileSync(
    varsFile,
    [
      `OTP_PEPPER=${secret()}`,
      `SESSION_PEPPER=${secret()}`,
      `PLAYBACK_SECRET=${secret()}`,
      `MEDIA_SECRET=${secret()}`,
      `MEDIA_TOKEN_SECRET=${secret()}`,
      `SHARE_LINK_KEY=${secret()}`,
      `MCP_CREDENTIAL_KEY=${secret()}`,
      `BOOTSTRAP_ADMIN_EMAIL=${ADMIN_EMAIL}`,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
}

// A secrets file written before a variable existed gets the new one appended (existing values stay valid).
if (!/^SHARE_LINK_KEY=/m.test(readFileSync(varsFile, 'utf8'))) {
  appendFileSync(varsFile, `SHARE_LINK_KEY=${randomBytes(32).toString('base64url')}\n`);
}
if (!/^MCP_CREDENTIAL_KEY=/m.test(readFileSync(varsFile, 'utf8'))) {
  appendFileSync(varsFile, `MCP_CREDENTIAL_KEY=${randomBytes(32).toString('base64url')}\n`);
}

if (process.env.E2E_SKIP_BUILD !== '1') run('npm', ['run', 'build', '-w', '@vision/web'], root);

// A fresh database every run: rate limits and sign-ins from earlier runs never leak in.
rmSync(persist, { recursive: true, force: true });
run(
  join(root, 'node_modules/.bin/wrangler'),
  ['d1', 'migrations', 'apply', 'DB', '--local', '--env', 'e2e', '--persist-to', persist],
  api,
);

const server = spawn(
  join(root, 'node_modules/.bin/wrangler'),
  [
    'dev',
    '--env',
    'e2e',
    '--port',
    PORT,
    '--ip',
    '127.0.0.1',
    '--local-protocol',
    'https',
    '--persist-to',
    persist,
    '--var',
    `APP_ORIGIN:https://${HOST}:${PORT}`,
  ],
  { cwd: api, env, stdio: 'inherit' },
);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
server.on('exit', (code) => process.exit(code ?? 0));
