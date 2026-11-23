// Shared plumbing for the attack tests: a local `wrangler dev --env e2e` server, a raw HTTP client that can send
// any path byte for byte (fetch would normalise `..` and `%2e%2e`), a cookie jar per actor, and the result log.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
export const CACHE = join(ROOT, '.cache');
export const SEC_CACHE = join(CACHE, 'sec');
const API = join(ROOT, 'apps/api');

// ---------------------------------------------------------------------------------------------- results

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface Result {
  id: string;
  area: string;
  title: string;
  pass: boolean;
  /** What a failure would mean. Passing checks keep it for the report. */
  severity: Severity;
  detail?: string;
}

const results: Result[] = [];

/** Records one check. `severity` is what a failure is worth; `detail` is shown with it. */
export function check(
  id: string,
  area: string,
  title: string,
  pass: boolean,
  severity: Severity,
  detail?: string,
): boolean {
  results.push({ id, area, title, pass, severity, ...(detail === undefined ? {} : { detail }) });
  const mark = pass ? 'PASS' : 'FAIL';
  console.log(`${mark} ${id} ${title}${!pass && detail ? `\n       ${detail}` : ''}`);
  return pass;
}

export const allResults = () => results;

// ---------------------------------------------------------------------------------------------- client

export interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  setCookie: string[];
  body: Buffer;
  text: string;
  ms: number;
  /** Parsed JSON body, or undefined when it is not JSON. */
  json: unknown;
}

export interface SendOptions {
  json?: unknown;
  body?: Buffer | string;
  headers?: Record<string, string | undefined>;
  /** Send `X-Vision-Request: 1` on non-safe methods (default true). */
  csrf?: boolean;
  /** Origin to send; `null` omits the header; default is the target's own origin. */
  origin?: string | null;
  /** Send the actor's cookies (default true). */
  cookies?: boolean;
  /** Give up after this long (default 60 s). A server that refuses early may leave a lying request hanging. */
  timeoutMs?: number;
}

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 8 });
// wrangler serves a self-signed certificate locally, so the local server's certificate cannot be verified. `send` refuses
// to use this agent for any host but loopback.
// nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 8, rejectUnauthorized: false });

export class Actor {
  readonly jar = new Map<string, string>();
  constructor(
    readonly base: string,
    /** Sent as CF-Connecting-IP: rate limits are per /24, so every scenario picks its own network. */
    public ip: string,
    readonly label = 'anon',
  ) {}

  cookieHeader(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  /** `path` goes on the wire exactly as written. */
  send(method: string, path: string, o: SendOptions = {}): Promise<Res> {
    const url = new URL(this.base);
    const headers: Record<string, string> = { 'CF-Connecting-IP': this.ip };
    const safe = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
    if (!safe && o.csrf !== false) headers['X-Vision-Request'] = '1';
    const origin = o.origin === undefined ? url.origin : o.origin;
    if (origin !== null && !safe) headers['Origin'] = origin;
    if (o.cookies !== false && this.jar.size > 0) headers['Cookie'] = this.cookieHeader();
    let payload: Buffer | undefined;
    if (o.json !== undefined) {
      payload = Buffer.from(JSON.stringify(o.json));
      headers['Content-Type'] = 'application/json';
    } else if (o.body !== undefined) {
      payload = typeof o.body === 'string' ? Buffer.from(o.body) : o.body;
    }
    if (payload) headers['Content-Length'] = String(payload.length);
    for (const [k, v] of Object.entries(o.headers ?? {})) {
      if (v === undefined) delete headers[k];
      else headers[k] = v;
    }
    const started = performance.now();
    return new Promise<Res>((resolve, reject) => {
      const secure = url.protocol === 'https:';
      if (secure && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
        reject(new Error('refusing to skip TLS verification for a host that is not loopback'));
        return;
      }
      const req = (secure ? https : http).request(
        {
          host: url.hostname,
          port: url.port,
          method,
          path,
          headers,
          agent: secure ? httpsAgent : httpAgent,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const body = Buffer.concat(chunks);
            const text = body.toString('utf8');
            const setCookie = res.headers['set-cookie'] ?? [];
            for (const line of setCookie) this.store(line);
            let json: unknown;
            try {
              json = JSON.parse(text);
            } catch {
              json = undefined;
            }
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              setCookie,
              body,
              text,
              ms: performance.now() - started,
              json,
            });
          });
        },
      );
      req.on('error', reject);
      req.setTimeout(o.timeoutMs ?? 60_000, () => req.destroy(new Error('request timed out')));
      if (payload) req.write(payload);
      req.end();
    });
  }

  private store(line: string): void {
    const [pair = '', ...attrs] = line.split(';').map((s) => s.trim());
    const eq = pair.indexOf('=');
    if (eq < 1) return;
    const name = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    const maxAge = attrs.find((a) => /^max-age=/i.test(a));
    if (value === '' || (maxAge && Number(maxAge.split('=')[1]) <= 0)) this.jar.delete(name);
    else this.jar.set(name, value);
  }

  get = (path: string, o?: SendOptions) => this.send('GET', path, o);
  post = (path: string, json?: unknown, o: SendOptions = {}) =>
    this.send('POST', path, json === undefined ? o : { ...o, json });
  put = (path: string, json?: unknown, o: SendOptions = {}) =>
    this.send('PUT', path, json === undefined ? o : { ...o, json });
  patch = (path: string, json?: unknown, o: SendOptions = {}) =>
    this.send('PATCH', path, json === undefined ? o : { ...o, json });
  del = (path: string, o?: SendOptions) => this.send('DELETE', path, o);

  /** A copy that shares nothing: same network, no cookies. */
  fresh(label?: string): Actor {
    return new Actor(this.base, this.ip, label ?? 'anon');
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A different /24 for every call, so scenarios do not share rate-limit buckets. */
let nextNet = 10 + Math.floor(Math.random() * 30_000);
export function freshIp(): string {
  nextNet += 1;
  return `10.${Math.floor(nextNet / 250) % 250}.${nextNet % 250}.7`;
}

export function errorCode(res: Res): string | undefined {
  const j = res.json as { error?: { code?: string } } | undefined;
  return j?.error?.code;
}

// ---------------------------------------------------------------------------------------------- server

export interface Server {
  base: string;
  port: number;
  stop(): Promise<void>;
}

const wranglerEnv = () => ({
  ...process.env,
  npm_config_cache: join(CACHE, 'npm'),
  WRANGLER_LOG_PATH: join(CACHE, 'wrangler'),
  XDG_CONFIG_HOME: join(CACHE, 'xdg'),
  WRANGLER_SEND_METRICS: 'false',
});

/** The e2e secrets file (git-ignored). Random values are written when it is missing, as scripts/e2e-server.mjs does. */
export function devVarsPath(): string {
  const file = join(API, '.dev.vars.e2e');
  if (!existsSync(file)) {
    const secret = () => randomBytes(32).toString('base64url');
    writeFileSync(
      file,
      [
        'OTP_PEPPER',
        'SESSION_PEPPER',
        'PLAYBACK_SECRET',
        'MEDIA_SECRET',
        'MEDIA_TOKEN_SECRET',
        'SHARE_LINK_KEY',
        'MCP_CREDENTIAL_KEY',
      ]
        .map((k) => `${k}=${secret()}`)
        .concat(['BOOTSTRAP_ADMIN_EMAIL=admin@mantu.com', ''])
        .join('\n'),
      { mode: 0o600 },
    );
  }
  const current = readFileSync(file, 'utf8');
  if (!/^MCP_CREDENTIAL_KEY=/m.test(current)) {
    appendFileSync(file, `MCP_CREDENTIAL_KEY=${randomBytes(32).toString('base64url')}\n`);
  }
  return file;
}

/** The secrets the server runs with, for white-box checks (forging tokens with the wrong key, and so on). */
export function readSecrets(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(devVarsPath(), 'utf8').split('\n')) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line);
    if (m?.[1] && m[2] !== undefined) out[m[1]] = m[2];
  }
  return out;
}

/** The built SPA for the server. Built once into .cache so the working `apps/web/dist` (used by e2e runs) is untouched. */
function webDist(): string {
  const dir = join(SEC_CACHE, 'web-dist');
  if (!existsSync(join(dir, 'index.html'))) {
    const res = spawnSync('npx', ['vite', 'build', '--outDir', dir, '--emptyOutDir'], {
      cwd: join(ROOT, 'apps/web'),
      env: wranglerEnv(),
      stdio: 'inherit',
    });
    if (res.status !== 0) throw new Error('could not build the web app');
  }
  return dir;
}

/** Starts `wrangler dev --env e2e` on a fresh database. `vars` override wrangler vars (e.g. AUTH_PROVIDER). */
export async function startServer(
  name: string,
  port: number,
  vars: Record<string, string> = {},
  opts: { https?: boolean } = {},
): Promise<Server> {
  devVarsPath();
  const state = join(SEC_CACHE, `state-${name}`);
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state, { recursive: true });
  const wrangler = join(ROOT, 'node_modules/.bin/wrangler');
  const env = wranglerEnv();
  mkdirSync(env.WRANGLER_LOG_PATH, { recursive: true });
  const migrate = spawnSync(
    wrangler,
    ['d1', 'migrations', 'apply', 'DB', '--local', '--env', 'e2e', '--persist-to', state],
    { cwd: API, env, encoding: 'utf8' },
  );
  if (migrate.status !== 0) throw new Error(`migrations failed: ${migrate.stderr}`);

  const base = `${opts.https === false ? 'http' : 'https'}://127.0.0.1:${port}`;
  const args = [
    'dev',
    '--env',
    'e2e',
    '--port',
    String(port),
    '--ip',
    '127.0.0.1',
    ...(opts.https === false ? [] : ['--local-protocol', 'https']),
    '--persist-to',
    state,
    '--assets',
    webDist(),
    '--var',
    `APP_ORIGIN:${base}`,
    ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
  ];
  const child: ChildProcess = spawn(wrangler, args, {
    cwd: API,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout?.on('data', (d: Buffer) => (log += d.toString()));
  child.stderr?.on('data', (d: Buffer) => (log += d.toString()));
  let exited = false;
  child.on('exit', () => (exited = true));

  const probe = new Actor(base, '10.255.255.1');
  const deadline = Date.now() + 180_000;
  for (;;) {
    if (exited) throw new Error(`wrangler exited early:\n${log.slice(-2000)}`);
    try {
      const res = await probe.get('/api/public/meta');
      if (res.status === 200) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) {
      child.kill('SIGTERM');
      throw new Error(`server did not start:\n${log.slice(-2000)}`);
    }
    await sleep(500);
  }
  writeFileSync(join(SEC_CACHE, `wrangler-${name}.log`), '');
  return {
    base,
    port,
    async stop() {
      if (!exited) {
        child.kill('SIGTERM');
        await new Promise((r) => setTimeout(r, 1500));
        if (!exited) child.kill('SIGKILL');
      }
      writeFileSync(join(SEC_CACHE, `wrangler-${name}.log`), log);
    },
  };
}

// ---------------------------------------------------------------------------------------------- scenarios

const CODE_LINE = /^(\d{6})$/m;

/** The newest sign-in code mailed to `email` since `since`, read from the dev outbox. */
export async function readCode(actor: Actor, email: string, since: number): Promise<string> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const res = await actor.get(`/api/dev/outbox?to=${encodeURIComponent(email)}&since=${since}`);
    const msgs = (res.json as { text: string }[] | undefined) ?? [];
    for (const m of msgs) {
      const code = CODE_LINE.exec(m.text)?.[1];
      if (code) return code;
    }
    await sleep(150);
  }
  throw new Error(`no code mailed to ${email}`);
}

/** The newest message to `email` since `since` whose text matches `re`. */
export async function readMail(
  actor: Actor,
  email: string,
  since: number,
  re: RegExp = /./,
): Promise<{ to: string; subject: string; text: string; html?: string }> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const res = await actor.get(`/api/dev/outbox?to=${encodeURIComponent(email)}&since=${since}`);
    const msgs = (res.json as { to: string; subject: string; text: string }[] | undefined) ?? [];
    const found = msgs.find((m) => re.test(m.text) || re.test(m.subject));
    if (found) return found;
    await sleep(150);
  }
  throw new Error(`no matching mail to ${email}`);
}

/** Staff sign-in by email code. Returns an actor holding the session cookie. */
export async function signInStaff(base: string, email: string, ip = freshIp()): Promise<Actor> {
  const actor = new Actor(base, ip, email);
  const since = Date.now() - 1;
  const asked = await actor.post('/api/auth/otp/request', { email });
  if (asked.status !== 202) throw new Error(`code request for ${email}: ${asked.status}`);
  const code = await readCode(actor, email, since);
  const res = await actor.post('/api/auth/otp/verify', { email, code });
  if (res.status !== 200) throw new Error(`verify for ${email}: ${res.status} ${res.text}`);
  return actor;
}

/** A viewer's session on one screening. */
export async function signInViewer(
  base: string,
  token: string,
  email: string,
  ip = freshIp(),
): Promise<Actor> {
  const actor = new Actor(base, ip, `viewer:${email}`);
  const since = Date.now() - 1;
  const asked = await actor.post(`/api/public/s/${token}/otp/request`, { email });
  if (asked.status !== 202) throw new Error(`viewer code request: ${asked.status}`);
  const code = await readCode(actor, email, since);
  const res = await actor.post(`/api/public/s/${token}/otp/verify`, { email, code });
  if (res.status !== 200) throw new Error(`viewer verify: ${res.status} ${res.text}`);
  return actor;
}

export const FIXTURE_MP4 = join(ROOT, 'services/media/tests/fixtures/sample.mp4');

interface ReviewBody {
  version: { status: string; id: string };
  detections: { id: string; status: string }[];
}

/** Uploads the fixture, waits for the (fake) pipeline, resolves detections and, unless told not to, publishes. */
export async function seedVideo(
  admin: Actor,
  title: string,
  o: { publish?: boolean } = {},
): Promise<{ videoId: string; versionId: string }> {
  const bytes = readFileSync(FIXTURE_MP4);
  const created = await admin.post('/api/admin/uploads', {
    kind: 'final',
    filename: `${title}.mp4`,
    size: bytes.length,
    contentType: 'video/mp4',
  });
  if (created.status !== 201) throw new Error(`upload create: ${created.status} ${created.text}`);
  const { uploadId } = created.json as { uploadId: string };
  const part = await admin.send('PUT', `/api/admin/uploads/${uploadId}/parts/1`, {
    body: bytes,
    headers: { 'Content-Type': 'application/octet-stream' },
  });
  if (part.status !== 200) throw new Error(`part: ${part.status} ${part.text}`);
  const done = await admin.post(`/api/admin/uploads/${uploadId}/complete`);
  if (done.status !== 200) throw new Error(`complete: ${done.status} ${done.text}`);
  const { videoId } = done.json as { videoId: string };

  const deadline = Date.now() + 90_000;
  let review: ReviewBody | undefined;
  while (Date.now() < deadline) {
    const res = await admin.get(`/api/admin/videos/${videoId}/review`);
    if (res.status === 200) {
      const r = res.json as ReviewBody;
      if (r.version.status === 'needs_review') {
        review = r;
        break;
      }
      if (r.version.status === 'failed') throw new Error('pipeline failed');
    }
    await sleep(300);
  }
  if (!review) throw new Error('pipeline did not reach review');
  if (o.publish === false) return { videoId, versionId: review.version.id };

  for (const d of review.detections.filter((x) => x.status === 'pending')) {
    const res = await admin.post(`/api/admin/detections/${d.id}/resolve`, {
      action: 'dismiss',
      reason: 'Not a customer (security test seed)',
    });
    if (res.status !== 200) throw new Error(`resolve: ${res.status} ${res.text}`);
  }
  const published = await admin.post(`/api/admin/videos/${videoId}/publish`, {
    section: 'anonymised',
    noCustomerConfirmed: true,
  });
  if (published.status !== 200) throw new Error(`publish: ${published.status} ${published.text}`);
  const renamed = await admin.patch(`/api/admin/videos/${videoId}`, { title });
  if (renamed.status !== 200) throw new Error(`rename: ${renamed.status} ${renamed.text}`);
  return { videoId, versionId: review.version.id };
}

/** Creates a screening as `creator`; returns its id and token. */
export async function createShare(
  creator: Actor,
  body: Record<string, unknown>,
): Promise<{ id: string; token: string; url: string }> {
  const res = await creator.post('/api/shares', body);
  if (res.status !== 201) throw new Error(`create share: ${res.status} ${res.text}`);
  const { id, url } = res.json as { id: string; url: string };
  const token = url.slice(url.lastIndexOf('/') + 1);
  return { id, token, url };
}

export function stats(xs: number[]): { mean: number; sd: number; n: number } {
  const n = xs.length;
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  return { mean, sd, n };
}

/** The sample without its slowest `fraction` (GC pauses and scheduler noise are not a signal). */
export function trimmed(xs: number[], fraction = 0.02): number[] {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted.slice(0, Math.ceil(sorted.length * (1 - fraction)));
}

/** Welch's t statistic between two samples. */
export function welch(a: number[], b: number[]): number {
  const sa = stats(a);
  const sb = stats(b);
  return (sa.mean - sb.mean) / Math.sqrt(sa.sd ** 2 / sa.n + sb.sd ** 2 / sb.n);
}
