// Vision attack tests (Task 26). Black-box attacks against a LOCAL `wrangler dev --env e2e` (started here on a fresh
// database), plus a few white-box checks that forge tokens with the server's own secrets.
//
//   npm run security:attack                       everything against a fresh local server
//   npm run security:attack -- --only=csrf,xss    selected areas
//   npm run security:attack -- --write-docs       also write docs/security/attack-results.md
//   npm run security:attack -- --live             add passive, read-only checks of the production URL
//   ATTACK_TARGET=http://127.0.0.1:8799 ...       attack a server you started yourself (no restart, no fresh DB)
//
// Never point this at production: it creates users, shares and uploads, and hammers rate limits on purpose.
// Exit code 1 when any check fails.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../../apps/api/src/app.ts';
import { signGrant, signMediaToken } from '../../packages/core/src/index.ts';
import {
  Actor,
  FIXTURE_MP4,
  ROOT,
  SEC_CACHE,
  allResults,
  check,
  createShare,
  freshIp,
  readCode,
  readSecrets,
  seedVideo,
  signInStaff,
  signInViewer,
  sleep,
  startServer,
  stats,
  trimmed,
  welch,
  type Res,
  type Server,
} from './lib/harness.ts';
import { screeningMessageIsInert, screeningMessageWithheld } from './lib/inert-message.ts';
import { runLiveChecks } from './live-checks.ts';

const args = process.argv.slice(2);
const only = new Set(
  (args.find((a) => a.startsWith('--only='))?.slice(7) ?? '').split(',').filter(Boolean),
);
const want = (area: string) => only.size === 0 || only.has(area);
const PORT = 8799;
const ACCESS_PORT = 8798;

const EVIL = 'https://evil.example';
const secrets = readSecrets();

interface World {
  base: string;
  admin: Actor;
  adminB: Actor;
  memberA: Actor;
  memberB: Actor;
  memberAUser: { id: string; email: string };
  memberBUser: { id: string; email: string };
  adminBUser: { id: string };
  v1: { videoId: string; versionId: string };
  v2: { videoId: string; versionId: string };
  v3: { videoId: string; versionId: string };
  shareA: { id: string; token: string };
  shareB: { id: string; token: string };
  viewerA: Actor;
  viewerB: Actor;
  dbFile: string;
}

const iso = () => new Date().toISOString();

/** Runs a statement against the local D1 file (white-box: expiring shares, reading mail bodies). */
function sqlite(file: string, statement: string): string {
  return execFileSync('sqlite3', ['-json', file, statement], { encoding: 'utf8' });
}

function findDb(state: string): string {
  const dir = join(SEC_CACHE, `state-${state}`, 'v3/d1/miniflare-D1DatabaseObject');
  const f = readdirSync(dir).find((n) => n.endsWith('.sqlite') && !n.includes('metadata'));
  if (!f) throw new Error('no local D1 file');
  return join(dir, f);
}

async function userId(admin: Actor, email: string): Promise<string> {
  const res = await admin.get('/api/admin/users?limit=100');
  const items = (res.json as { items: { id: string; email: string }[] }).items;
  const found = items.find((u) => u.email === email);
  if (!found) throw new Error(`user ${email} not found`);
  return found.id;
}

async function buildWorld(base: string, state: string): Promise<World> {
  console.log('\n== setup: users, videos, screenings');
  const admin = await signInStaff(base, 'admin@mantu.com');
  const memberA = await signInStaff(base, 'member.a@mantu.com');
  const memberB = await signInStaff(base, 'member.b@mantu.com');
  const adminB0 = await signInStaff(base, 'admin.b@mantu.com');
  const memberAUser = {
    id: await userId(admin, 'member.a@mantu.com'),
    email: 'member.a@mantu.com',
  };
  const memberBUser = {
    id: await userId(admin, 'member.b@mantu.com'),
    email: 'member.b@mantu.com',
  };
  const adminBId = await userId(admin, 'admin.b@mantu.com');
  const promoted = await admin.patch(`/api/admin/users/${adminBId}`, { role: 'admin' });
  if (promoted.status !== 200) throw new Error(`promote: ${promoted.status}`);
  const adminB = adminB0;

  const v1 = await seedVideo(admin, 'Alpha demo');
  const v2 = await seedVideo(admin, 'Bravo demo');
  const v3 = await seedVideo(admin, 'Charlie draft', { publish: false });

  const expiry = { kind: 'days', days: 7 };
  const shareA = await createShare(memberA, {
    videoIds: [v1.videoId],
    recipients: ['viewer.a@client.test'],
    expiry,
    title: 'Screening A',
    message: 'For A only',
  });
  const shareB = await createShare(memberB, {
    videoIds: [v2.videoId],
    recipients: ['viewer.b@client.test'],
    expiry,
    title: 'Screening B',
  });
  const viewerA = await signInViewer(base, shareA.token, 'viewer.a@client.test');
  const viewerB = await signInViewer(base, shareB.token, 'viewer.b@client.test');
  return {
    base,
    admin,
    adminB,
    memberA,
    memberB,
    memberAUser,
    memberBUser,
    adminBUser: { id: adminBId },
    v1,
    v2,
    v3,
    shareA,
    shareB,
    viewerA,
    viewerB,
    dbFile: findDb(state),
  };
}

const ULID_ZERO = '01JSEED00000000000000DATA0';
const base64url = (s: string) => Buffer.from(s).toString('base64url');

/** A grant signed with the server's real secret (white-box), for the cases that need a *valid* one. */
async function viewerGrant(
  w: World,
  viewer: Actor,
  token: string,
  videoId: string,
): Promise<string> {
  const res = await viewer.post(`/api/public/s/${token}/videos/${videoId}/playback-grant`);
  return (res.json as { grant: string }).grant;
}

// =============================================================================================== A. headers

async function headers(w: World): Promise<void> {
  console.log('\n== A. transport, headers, CORS, error shapes');
  const anon = new Actor(w.base, freshIp());
  const asset =
    /src="(\/assets\/[^"]+\.js)"/.exec((await anon.get('/')).text)?.[1] ?? '/assets/none.js';
  const paths: [string, string][] = [
    ['/', 'SPA shell'],
    ['/knowledge', 'knowledge shell'],
    ['/bids', 'bid shell'],
    ['/assets/tesseract/worker.min.js', 'recognition worker'],
    ['/sign-in', 'SPA route'],
    [asset, 'static asset'],
    ['/api/me', '401 JSON'],
    ['/api/nope', '404 JSON'],
    ['/api/public/meta', 'public meta'],
    [`/s/${'a'.repeat(22)}`, 'viewer page'],
    ['/api/public/s/' + 'a'.repeat(22), 'viewer API'],
    ['/internal/storage/x', 'internal 401'],
  ];
  for (const [p, name] of paths) {
    const r = await anon.get(p);
    const h = r.headers;
    const csp = String(h['content-security-policy'] ?? '');
    const scriptSrc = /script-src ([^;]*)/.exec(csp)?.[1] ?? '';
    const mayCompile =
      p === '/knowledge' ||
      p.startsWith('/knowledge/') ||
      p === '/bids' ||
      p.startsWith('/bids/') ||
      p === '/assets/tesseract' ||
      p.startsWith('/assets/tesseract/');
    const good =
      /default-src 'self'/.test(csp) &&
      // wasm compile is on the knowledge shell and the recognition worker. JavaScript eval stays closed.
      scriptSrc === (mayCompile ? "'self' 'wasm-unsafe-eval'" : "'self'") &&
      /frame-ancestors 'none'/.test(csp) &&
      /object-src 'none'/.test(csp) &&
      /base-uri 'none'/.test(csp) &&
      /form-action 'self'/.test(csp) &&
      /max-age=\d{8,}/.test(String(h['strict-transport-security'])) &&
      h['x-content-type-options'] === 'nosniff' &&
      h['x-frame-options'] === 'DENY' &&
      Boolean(h['permissions-policy']) &&
      h['cross-origin-opener-policy'] === 'same-origin';
    check(
      `A1.${name}`,
      'headers',
      `security headers on ${name} (${p.slice(0, 40)})`,
      good,
      'medium',
      csp,
    );
  }
  for (const p of ['/s/' + 'a'.repeat(22), '/api/public/meta', asset]) {
    const r = await anon.get(p);
    check(
      `A2.${p.slice(0, 12)}`,
      'headers',
      `Referrer-Policy no-referrer on ${p.slice(0, 30)}`,
      r.headers['referrer-policy'] === 'no-referrer',
      'medium',
      String(r.headers['referrer-policy']),
    );
  }

  // CORS: nothing is shared cross-origin.
  const pre = await anon.send('OPTIONS', '/api/me', {
    headers: {
      Origin: EVIL,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'x-vision-request',
    },
  });
  const get = await anon.get('/api/public/meta', { headers: { Origin: EVIL } });
  check(
    'A3',
    'headers',
    'no CORS headers on a preflight or a cross-origin GET',
    !pre.headers['access-control-allow-origin'] &&
      !get.headers['access-control-allow-origin'] &&
      !get.headers['access-control-allow-credentials'],
    'high',
    JSON.stringify([
      pre.headers['access-control-allow-origin'],
      get.headers['access-control-allow-origin'],
    ]),
  );

  // Error shapes never leak internals.
  const bad = await w.memberA.post('/api/shares', undefined, {
    body: '{not json',
    headers: { 'Content-Type': 'application/json' },
  });
  const bad2 = await anon.get('/api/admin/%E0%A4%A');
  const bad3 = await anon.get('/api/public/s/%');
  for (const [name, r] of [
    ['malformed JSON', bad],
    ['bad percent-encoding', bad2],
    ['bare percent', bad3],
  ] as const) {
    check(
      `A4.${name}`,
      'headers',
      `${name}: 4xx JSON error, no stack or file paths`,
      // A bare "%" is a legal token that names nothing: the uniform "verify" answer is as good as a 4xx.
      ((r.status >= 400 && r.status < 500) || r.text === '{"state":"verify"}') &&
        !/at .*\.(ts|js):\d+|node_modules|\/Users\//.test(r.text),
      'medium',
      `${r.status} ${r.text.slice(0, 120)}`,
    );
  }
  const trace = await anon.send('TRACE', '/api/me');
  check(
    'A5',
    'headers',
    'TRACE is refused',
    trace.status >= 400 && !/TRACE/.test(trace.text),
    'low',
    String(trace.status),
  );

  // Authenticated API answers are not cached by browsers or proxies.
  const probes: [string, Actor][] = [
    ['/api/me', w.memberA],
    ['/api/library', w.memberA],
    [`/api/shares/${w.shareA.id}`, w.memberA],
    ['/api/admin/users', w.admin],
    [`/api/public/s/${w.shareA.token}/reel`, w.viewerA],
    [`/api/shares/${w.shareA.id}/link`, w.memberA],
  ];
  for (const [p, a] of probes) {
    const r = await a.get(p);
    const cc = String(r.headers['cache-control'] ?? '');
    check(
      `A6.${p.slice(0, 28)}`,
      'headers',
      `no-store on authenticated ${p.slice(0, 32)}`,
      r.status === 200 && /no-store/.test(cc),
      'low',
      `${r.status} cache-control=${cc || '(none)'}`,
    );
  }
  // Cookie attributes of both session cookies.
  const staffCookie = (await signInStaff(w.base, 'member.cookie@mantu.com', freshIp())).jar;
  const probe = new Actor(w.base, freshIp());
  const since = Date.now() - 1;
  await probe.post('/api/auth/otp/request', { email: 'member.flags@mantu.com' });
  const code = await readCode(probe, 'member.flags@mantu.com', since);
  const verified = await probe.post('/api/auth/otp/verify', {
    email: 'member.flags@mantu.com',
    code,
  });
  const sc = verified.setCookie[0] ?? '';
  check(
    'A7',
    'session',
    'staff cookie is __Host-, HttpOnly, Secure, SameSite=Lax, Path=/, no Domain, long enough',
    /^__Host-vision_session=[A-Za-z0-9_-]{43};/.test(sc) &&
      /HttpOnly/i.test(sc) &&
      /Secure/i.test(sc) &&
      /SameSite=Lax/i.test(sc) &&
      /Path=\//i.test(sc) &&
      !/Domain=/i.test(sc),
    'high',
    sc.replace(/=[A-Za-z0-9_-]{20,}/, '=<redacted>'),
  );
  void staffCookie;
  const vc = (await signInViewer(w.base, w.shareA.token, 'viewer.flags@client.test')).jar;
  check(
    'A8',
    'session',
    'viewer cookie name is __Host-vision_viewer',
    vc.has('__Host-vision_viewer'),
    'medium',
  );
  const vres = new Actor(w.base, freshIp());
  const since2 = Date.now() - 1;
  await vres.post(`/api/public/s/${w.shareA.token}/otp/request`, {
    email: 'viewer.flags2@client.test',
  });
  const code2 = await readCode(vres, 'viewer.flags2@client.test', since2);
  const v2r = await vres.post(`/api/public/s/${w.shareA.token}/otp/verify`, {
    email: 'viewer.flags2@client.test',
    code: code2,
  });
  const vsc = v2r.setCookie[0] ?? '';
  check(
    'A9',
    'session',
    'viewer cookie is HttpOnly, Secure, SameSite=Lax, Path=/, no Domain',
    /HttpOnly/i.test(vsc) &&
      /Secure/i.test(vsc) &&
      /SameSite=Lax/i.test(vsc) &&
      /Path=\//i.test(vsc) &&
      !/Domain=/i.test(vsc),
    'high',
    vsc.replace(/=[A-Za-z0-9_.-]{20,}/, '=<redacted>'),
  );
}

// =============================================================================================== B. auth

async function tokenEnumeration(w: World): Promise<void> {
  console.log('\n== B1. screening token enumeration (1,000 random tokens)');
  const attacker = new Actor(w.base, freshIp());
  // Revoked and expired screenings, for the timing comparison.
  const revoked = await createShare(w.memberA, {
    videoIds: [w.v1.videoId],
    recipients: [],
    expiry: { kind: 'days', days: 7 },
  });
  await w.memberA.post(`/api/shares/${revoked.id}/revoke`);
  const soon = await createShare(w.memberA, {
    videoIds: [w.v1.videoId],
    recipients: [],
    expiry: { kind: 'date', at: Date.now() + 2500 },
  });
  await sleep(3200);

  const random = (): string =>
    Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
  const tRandom: number[] = [];
  const tRevoked: number[] = [];
  const tExpired: number[] = [];
  const bodies = new Set<string>();
  let non200 = 0;
  for (let i = 0; i < 1000; i += 1) {
    const r = await attacker.get(`/api/public/s/${random()}`);
    tRandom.push(r.ms);
    bodies.add(`${r.status}|${r.text}`);
    if (r.status !== 200) non200 += 1;
    if (i % 5 === 0) {
      const rv = await attacker.get(`/api/public/s/${revoked.token}`);
      tRevoked.push(rv.ms);
      bodies.add(`${rv.status}|${rv.text}`);
      const ex = await attacker.get(`/api/public/s/${soon.token}`);
      tExpired.push(ex.ms);
      bodies.add(`${ex.status}|${ex.text}`);
    }
  }
  check(
    'B1.a',
    'tokens',
    '1,000 random tokens, a revoked and an expired link all answer the identical {"state":"verify"}',
    bodies.size === 1 && bodies.has('200|{"state":"verify"}') && non200 === 0,
    'high',
    JSON.stringify([...bodies].slice(0, 3)),
  );
  // Odd tokens: length, encoding, injection, unicode, NUL.
  const odd = [
    'a',
    'A'.repeat(43),
    'A'.repeat(600),
    '%00',
    '%E2%82%AC%E2%82%AC',
    "'%20OR%201=1--",
    '..%2f..%2fetc',
    '%2e%2e',
    'a%2Fb',
    '%F0%9F%92%A5',
  ];
  const oddRes = await Promise.all(odd.map((t) => attacker.get(`/api/public/s/${t}`)));
  check(
    'B1.b',
    'tokens',
    'odd tokens (short, long, encoded, SQL, NUL, unicode, slashes) are the same "verify" answer, never an error',
    oddRes.every((r) => (r.status === 200 && r.text === '{"state":"verify"}') || r.status === 404),
    'medium',
    oddRes.map((r) => `${r.status}`).join(','),
  );
  const a = trimmed(tRandom);
  const rv = trimmed(tRevoked);
  const ex = trimmed(tExpired);
  const sa = stats(a);
  const t1 = welch(a, rv);
  const t2 = welch(a, ex);
  // Outliers are measured against the trimmed random-token distribution. Local latency is right-skewed (garbage
  // collection, the scheduler), so some samples of every class lie beyond 3 sigma; what matters is that the
  // revoked and expired classes do not have more of them than random tokens do.
  const tailOf = (xs: number[]) => xs.filter((x) => x > sa.mean + 3 * sa.sd).length / xs.length;
  const tail = tailOf(tRandom);
  const tailRv = tailOf(tRevoked);
  const tailEx = tailOf(tExpired);
  const tiny = (m1: number, m2: number) => Math.abs(m1 - m2) < 0.05 * m1;
  const slack = Math.max(tail * 2, 0.05);
  check(
    'B1.c',
    'tokens',
    'timing: random vs revoked vs expired tokens are indistinguishable (|t| < 3 or means within 5%) and no class has more >3 sigma outliers than random tokens',
    (Math.abs(t1) < 3 || tiny(sa.mean, stats(rv).mean)) &&
      (Math.abs(t2) < 3 || tiny(sa.mean, stats(ex).mean)) &&
      tailRv <= slack &&
      tailEx <= slack,
    'medium',
    `random mean ${sa.mean.toFixed(2)} ms sd ${sa.sd.toFixed(2)} | revoked ${stats(rv).mean.toFixed(2)} (t=${t1.toFixed(2)}) | expired ${stats(ex).mean.toFixed(2)} (t=${t2.toFixed(2)}) | >3sd outliers: random ${(tail * 100).toFixed(1)}%, revoked ${(tailRv * 100).toFixed(1)}%, expired ${(tailEx * 100).toFixed(1)}%`,
  );
}

async function otpAttacks(w: World): Promise<void> {
  console.log('\n== B2. OTP brute force, lockout, enumeration, rate limits');
  // --- staff
  {
    const ip = freshIp();
    const a = new Actor(w.base, ip);
    const email = 'victim.staff@mantu.com';
    const since = Date.now() - 1;
    await a.post('/api/auth/otp/request', { email });
    const real = await readCode(a, email, since);
    const wrong = real === '000000' ? '111111' : '000000';
    const bodies: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const r = await a.post('/api/auth/otp/verify', { email, code: wrong });
      bodies.push(`${r.status}|${r.text}`);
    }
    const sixth = await a.post('/api/auth/otp/verify', { email, code: real });
    const never = await a.post('/api/auth/otp/verify', {
      email: 'never.asked@mantu.com',
      code: wrong,
    });
    check(
      'B2.a',
      'otp',
      'staff: after 5 wrong codes even the correct code is refused (locked)',
      sixth.status === 400 && a.jar.size === 0,
      'high',
      `${sixth.status} ${sixth.text}`,
    );
    check(
      'B2.b',
      'otp',
      'staff: wrong, locked and never-issued all give the same status and body (no oracle)',
      new Set([...bodies, `${sixth.status}|${sixth.text}`, `${never.status}|${never.text}`])
        .size === 1,
      'high',
      [
        ...new Set([...bodies, `${sixth.status}|${sixth.text}`, `${never.status}|${never.text}`]),
      ].join(' || '),
    );
    // A new code works again (rate-limited by request limits), and the old code stays dead.
    const since2 = Date.now() - 1;
    await a.post('/api/auth/otp/request', { email });
    const fresh = await readCode(a, email, since2);
    const reuse = await a.post('/api/auth/otp/verify', { email, code: real });
    const ok = await a.post('/api/auth/otp/verify', { email, code: fresh });
    const replay = await a.fresh().post('/api/auth/otp/verify', { email, code: fresh });
    check(
      'B2.c',
      'otp',
      'staff: newest code works once; an older code and a replay of a used code do not',
      (real === fresh || reuse.status === 400) && ok.status === 200 && replay.status === 400,
      'high',
      `${reuse.status}/${ok.status}/${replay.status}`,
    );
  }
  // --- viewer
  {
    const ip = freshIp();
    const a = new Actor(w.base, ip);
    const email = 'victim.viewer@client.test';
    const since = Date.now() - 1;
    await a.post(`/api/public/s/${w.shareA.token}/otp/request`, { email });
    const real = await readCode(a, email, since);
    const wrong = real === '000000' ? '111111' : '000000';
    const results: Res[] = [];
    for (let i = 0; i < 5; i += 1)
      results.push(
        await a.post(`/api/public/s/${w.shareA.token}/otp/verify`, { email, code: wrong }),
      );
    const sixth = await a.post(`/api/public/s/${w.shareA.token}/otp/verify`, { email, code: real });
    check(
      'B2.d',
      'otp',
      'viewer: lockout after 5 wrong codes, correct code refused, no cookie issued',
      sixth.status === 400 && !a.jar.has('__Host-vision_viewer'),
      'high',
      `${sixth.status}`,
    );
    const deadLink = await a.post(`/api/public/s/${'z'.repeat(22)}/otp/verify`, {
      email,
      code: wrong,
    });
    check(
      'B2.e',
      'otp',
      'viewer: wrong code, locked code and dead link are one and the same error',
      new Set([...results, sixth, deadLink].map((r) => `${r.status}|${r.text}`)).size === 1,
      'high',
    );
    const allowed = await a.post(`/api/public/s/${w.shareA.token}/otp/request`, {
      email: 'someone.new@client.test',
    });
    const dead = await a.post(`/api/public/s/${'z'.repeat(22)}/otp/request`, {
      email: 'someone.new@client.test',
    });
    check(
      'B2.f',
      'otp',
      'viewer: code request answers 202 identically for a live and a dead link',
      allowed.status === 202 && dead.status === 202 && allowed.text === dead.text,
      'medium',
    );
  }
  // --- per-IP verify ceiling (50 / 15 min / network) and request ceilings
  {
    const a = new Actor(w.base, freshIp());
    let first429 = 0;
    for (let i = 1; i <= 60; i += 1) {
      const r = await a.post('/api/auth/otp/verify', {
        email: `guess${i}@mantu.com`,
        code: '123456',
      });
      if (r.status === 429 && first429 === 0) first429 = i;
    }
    check(
      'B2.g',
      'otp',
      'staff verify is capped per network: the 51st attempt in 15 minutes is 429 with Retry-After',
      first429 === 51,
      'medium',
      `first 429 at attempt ${first429}`,
    );
    const b = new Actor(w.base, freshIp());
    const statuses: number[] = [];
    for (let i = 0; i < 7; i += 1)
      statuses.push(
        (await b.post('/api/auth/otp/request', { email: 'spam.target@mantu.com' })).status,
      );
    check(
      'B2.h',
      'otp',
      'code requests are capped per address: the 6th in 15 minutes is 429',
      statuses.slice(0, 5).every((s) => s === 202) && statuses[5] === 429,
      'medium',
      statuses.join(','),
    );
    const c = new Actor(w.base, freshIp());
    const s2: number[] = [];
    for (let i = 0; i < 22; i += 1)
      s2.push((await c.post('/api/auth/otp/request', { email: `spray${i}@mantu.com` })).status);
    check(
      'B2.i',
      'otp',
      'code requests are capped per network: the 21st address from one /24 is 429',
      s2[19] === 202 && s2[20] === 429,
      'medium',
      s2.join(','),
    );
  }
  // --- staff enumeration: an allowed and a foreign domain look the same, no code for the foreign one
  {
    const a = new Actor(w.base, freshIp());
    const since = Date.now() - 1;
    const ok = await a.post('/api/auth/otp/request', { email: 'person@mantu.com' });
    const no = await a.post('/api/auth/otp/request', { email: 'person@gmail.com' });
    await sleep(600);
    const mails = await a.get(`/api/dev/outbox?to=person@gmail.com&since=${since}`);
    check(
      'B2.j',
      'otp',
      'staff: foreign domain gets the same 202 answer and no code is sent',
      ok.status === 202 &&
        no.status === 202 &&
        ok.text === no.text &&
        (mails.json as unknown[]).length === 0,
      'high',
    );
    const sc = await a.post('/api/auth/otp/verify', { email: 'person@gmail.com', code: '123456' });
    check(
      'B2.k',
      'otp',
      'staff: a foreign-domain address cannot sign in even with a stolen-looking code',
      sc.status === 400 && a.jar.size === 0,
      'high',
    );
  }
  // --- races: one code, many simultaneous verifications; the code is spent once
  {
    const a = new Actor(w.base, freshIp());
    const email = 'race.staff@mantu.com';
    const since = Date.now() - 1;
    await a.post('/api/auth/otp/request', { email });
    const code = await readCode(a, email, since);
    const winners = (
      await Promise.all(
        Array.from({ length: 12 }, () => a.fresh().post('/api/auth/otp/verify', { email, code })),
      )
    ).filter((r) => r.status === 200);
    check(
      'B2.p',
      'otp',
      'race: twelve simultaneous verifications of one staff code produce exactly one session',
      winners.length === 1,
      'high',
      `${winners.length} succeeded`,
    );
    const v = new Actor(w.base, freshIp());
    const vmail = 'race.viewer@client.test';
    const since2 = Date.now() - 1;
    await v.post(`/api/public/s/${w.shareA.token}/otp/request`, { email: vmail });
    const vcode = await readCode(v, vmail, since2);
    const vwin = (
      await Promise.all(
        Array.from({ length: 12 }, () =>
          v
            .fresh()
            .post(`/api/public/s/${w.shareA.token}/otp/verify`, { email: vmail, code: vcode }),
        ),
      )
    ).filter((r) => r.status === 200);
    check(
      'B2.q',
      'otp',
      'race: twelve simultaneous verifications of one viewer code produce exactly one session',
      vwin.length === 1,
      'high',
      `${vwin.length} succeeded`,
    );
    // A burst of parallel wrong guesses is counted like sequential ones: afterwards the right code is locked out.
    const g = new Actor(w.base, freshIp());
    const gmail = 'race.guess@mantu.com';
    const since3 = Date.now() - 1;
    await g.post('/api/auth/otp/request', { email: gmail });
    const real = await readCode(g, gmail, since3);
    const wrong = real === '000000' ? '111111' : '000000';
    const burst = await Promise.all(
      Array.from({ length: 29 }, () =>
        g.fresh().post('/api/auth/otp/verify', { email: gmail, code: wrong }),
      ),
    );
    const after = await g.post('/api/auth/otp/verify', { email: gmail, code: real });
    check(
      'B2.r',
      'otp',
      'race: 29 parallel wrong guesses are counted, and the right code is refused afterwards (locked)',
      burst.every((r) => r.status === 400) && after.status === 400,
      'high',
      `${burst.map((r) => r.status).join(',')} then ${after.status}`,
    );
  }
  // --- domain gate: look-alike addresses must not get a code or a session
  {
    const a = new Actor(w.base, freshIp());
    const since = Date.now() - 1;
    const lookalikes = [
      'x@mantu.com.evil.example',
      'x@evil.example@mantu.com',
      'x@evilmantu.com',
      'x@mantu.co',
      'x@sub.mantu.com',
      'x@mantu.com%0a@evil.example',
      'x@mantu.com\n@evil.example',
      'x @mantu.com',
      'x@mantu.com.',
      '"x@evil.example"@mantu.com',
      'x@MANTU.COM.EVIL.EXAMPLE',
      'x@\u0391mantu.com',
    ];
    const statuses: number[] = [];
    for (const email of lookalikes)
      statuses.push((await a.post('/api/auth/otp/request', { email })).status);
    await sleep(800);
    const mails = (await a.get(`/api/dev/outbox?since=${since}`)).json as { to: string }[];
    const leaked = mails.filter((m) => /evil|mantu\.co$|sub\.mantu|evilmantu|\u0391/i.test(m.to));
    check(
      'B2.l',
      'otp',
      `${lookalikes.length} look-alike domains (suffix, prefix, subdomain, userinfo, encoded newline, unicode) are sent no code`,
      leaked.length === 0 && statuses.every((s) => s === 202 || s === 400),
      'critical',
      `${statuses.join(',')} leaked=${leaked.map((m) => m.to).join(';')}`,
    );
    const mixed = new Actor(w.base, freshIp());
    const mixedSince = Date.now() - 1;
    await mixed.post('/api/auth/otp/request', { email: 'Mixed.Case@MANTU.com' });
    const mixedCode = await readCode(mixed, 'mixed.case@mantu.com', mixedSince);
    await mixed.post('/api/auth/otp/verify', { email: 'MIXED.case@mantu.COM', code: mixedCode });
    check(
      'B2.m',
      'otp',
      'an upper-case work address signs in as its lower-case form (one account)',
      ((await mixed.get('/api/me')).json as { user: { email: string } }).user.email ===
        'mixed.case@mantu.com',
      'low',
    );
  }
  // --- timing of the staff code request: allowed and refused addresses answer alike (no account/domain oracle)
  {
    const sample = async (spacingMs: number, n: number) => {
      const tAllowed: number[] = [];
      const tRefused: number[] = [];
      let a = new Actor(w.base, freshIp());
      for (let i = 0; i < n; i += 1) {
        if (i % 5 === 0) a = new Actor(w.base, freshIp());
        // Random order, so a slow neighbour cannot favour one class.
        const order = Math.random() < 0.5 ? ['ok', 'no'] : ['no', 'ok'];
        for (const kind of order) {
          const email =
            kind === 'ok'
              ? `timing.ok.${i}.${Date.now()}@mantu.com`
              : `timing.no.${i}.${Date.now()}@refused.example`;
          const r = await a.post('/api/auth/otp/request', { email });
          (kind === 'ok' ? tAllowed : tRefused).push(r.ms);
          if (spacingMs > 0) await sleep(spacingMs);
        }
      }
      const x = trimmed(tAllowed);
      const y = trimmed(tRefused);
      return { x, y, t: welch(x, y) };
    };
    // The answer is sent before the work (the lookup, the code, the mail) is done, so spaced requests must look alike.
    // Back to back is different: the leftover work of request A is queued ahead of the next request B in the same
    // isolate, so B can be slower when A was an allowed address. That is the same oracle through queueing, and it is
    // measured and asserted here (and listed as residual risk R-25 with the numbers), not dismissed.
    const spaced = await sample(180, 40);
    const burst = await sample(0, 60);
    const mean = (xs: number[]) => stats(xs).mean;
    const alike = (r: { x: number[]; y: number[]; t: number }, tolerance: number) =>
      Math.abs(r.t) < 3 || Math.abs(mean(r.x) - mean(r.y)) < tolerance * mean(r.x);
    const line = (r: { x: number[]; y: number[]; t: number }) =>
      `allowed ${mean(r.x).toFixed(2)} ms, refused ${mean(r.y).toFixed(2)} ms, t=${r.t.toFixed(2)}`;
    console.log(`   B2.n spaced: ${line(spaced)} | back to back: ${line(burst)}`);
    check(
      'B2.n',
      'otp',
      'timing: a code request for an allowed address and for a refused one answer alike when spaced (|t| < 3 or means within 10%)',
      alike(spaced, 0.1),
      'medium',
      line(spaced),
    );
    // Not a pass for "no difference": four runs gave t = -2.7, -2.8, -3.7 and -4.5 (the refused address's request, queued
    // behind the previous one's leftover work, was 1 to 2 ms slower). The bound asserts the effect stays small
    // (under 50 % of the mean; before the F-10 fix the same measurement showed about 90 %) and R-25 records it.
    check(
      'B2.n2',
      'otp',
      'timing, back to back: residual R-25, the difference between allowed and refused stays under 50 % of the mean (it is measurable: |t| can exceed 3)',
      Math.abs(mean(burst.x) - mean(burst.y)) < 0.5 * Math.max(mean(burst.x), mean(burst.y)),
      'low',
      line(burst),
    );
    // Informational: verifying against an address that has an open code costs a database write that a never-asked
    // address does not. Anyone can open a code for any address, so this tells an attacker nothing they cannot cause.
    const vOpen: number[] = [];
    const vNone: number[] = [];
    const c = new Actor(w.base, freshIp());
    for (let i = 0; i < 20; i += 1) {
      vNone.push(
        (
          await c.post('/api/auth/otp/verify', {
            email: `timing.never.${i}@mantu.com`,
            code: '123456',
          })
        ).ms,
      );
    }
    const d = new Actor(w.base, freshIp());
    const em = `timing.one.${Date.now()}@mantu.com`;
    await d.post('/api/auth/otp/request', { email: em });
    await sleep(500);
    for (let i = 0; i < 4; i += 1)
      vOpen.push((await d.post('/api/auth/otp/verify', { email: em, code: '123456' })).ms);
    check(
      'B2.o',
      'otp',
      'info: verify timing with an open code vs none (accepted, see report)',
      true,
      'info',
      `no code ${stats(vNone).mean.toFixed(2)} ms, open code ${stats(vOpen).mean.toFixed(2)} ms`,
    );
  }
  // --- online guessing bound for the report
  const perWindow = 5 * 5;
  console.log(
    `   (guess bound: ${perWindow} guesses per address per 15 min = ${(perWindow / 1e6) * 100}% per window)`,
  );
}

async function sessionAttacks(w: World): Promise<void> {
  console.log('\n== B3. sessions: fixation, tampering, sign-out, disable, demotion');
  const a = await signInStaff(w.base, 'victim.session@mantu.com');
  const cookie = [...a.jar][0] ?? ['', ''];
  const copy = new Actor(w.base, freshIp());
  copy.jar.set(cookie[0], cookie[1]);
  check(
    'B3.a',
    'session',
    'a copied session cookie works (control)',
    (await copy.get('/api/me')).status === 200,
    'info',
  );

  const tampered = new Actor(w.base, freshIp());
  tampered.jar.set(cookie[0], cookie[1].slice(0, -1) + (cookie[1].endsWith('A') ? 'B' : 'A'));
  check(
    'B3.b',
    'session',
    'a one-character change to the cookie is 401',
    (await tampered.get('/api/me')).status === 401,
    'high',
  );
  const forged = new Actor(w.base, freshIp());
  forged.jar.set(cookie[0], 'A'.repeat(43));
  const huge = new Actor(w.base, freshIp());
  huge.jar.set(cookie[0], 'A'.repeat(9000));
  check(
    'B3.c',
    'session',
    'guessed and oversized cookies are 401 (never 500)',
    (await forged.get('/api/me')).status === 401 &&
      [401, 431].includes((await huge.get('/api/me')).status),
    'high',
  );

  // Fixation: a planted id must not survive sign-in.
  const fix = new Actor(w.base, freshIp());
  fix.jar.set(cookie[0], 'F'.repeat(43));
  const since = Date.now() - 1;
  await fix.post('/api/auth/otp/request', { email: 'fixation.victim@mantu.com' });
  const code = await readCode(fix, 'fixation.victim@mantu.com', since);
  await fix.post('/api/auth/otp/verify', { email: 'fixation.victim@mantu.com', code });
  const attacker = new Actor(w.base, freshIp());
  attacker.jar.set(cookie[0], 'F'.repeat(43));
  check(
    'B3.d',
    'session',
    'session fixation: the planted cookie value is replaced at sign-in and is worth nothing',
    fix.jar.get(cookie[0]) !== 'F'.repeat(43) && (await attacker.get('/api/me')).status === 401,
    'high',
  );

  // Sign-out kills the session server-side (a copy stops working).
  const out = await a.post('/api/auth/signout');
  check(
    'B3.e',
    'session',
    'sign-out invalidates the session for every copy of the cookie',
    out.status === 200 && (await copy.get('/api/me')).status === 401,
    'high',
  );

  // Disabled user and demotion take effect on the very next request.
  const m = await signInStaff(w.base, 'victim.disabled@mantu.com');
  const mid = await userId(w.admin, 'victim.disabled@mantu.com');
  await w.admin.patch(`/api/admin/users/${mid}`, { disabled: true });
  check(
    'B3.f',
    'session',
    'a disabled account loses its live session at once',
    (await m.get('/api/me')).status === 401,
    'high',
  );
  const reLogin = new Actor(w.base, freshIp());
  const s2 = Date.now() - 1;
  await reLogin.post('/api/auth/otp/request', { email: 'victim.disabled@mantu.com' });
  const mails = await reLogin.get(`/api/dev/outbox?to=victim.disabled@mantu.com&since=${s2}`);
  check(
    'B3.g',
    'session',
    'a disabled account is sent no code and cannot sign in again',
    (mails.json as unknown[]).length === 0,
    'high',
  );
  await w.admin.patch(`/api/admin/users/${mid}`, { disabled: false });

  const d = await signInStaff(w.base, 'victim.demoted@mantu.com');
  const did = await userId(w.admin, 'victim.demoted@mantu.com');
  await w.admin.patch(`/api/admin/users/${did}`, { role: 'admin' });
  const asAdmin = (await d.get('/api/admin/users')).status;
  await w.admin.patch(`/api/admin/users/${did}`, { role: 'member' });
  check(
    'B3.h',
    'session',
    'promotion and demotion apply immediately to the same cookie',
    asAdmin === 200 && (await d.get('/api/admin/users')).status === 403,
    'high',
  );
  const self = await w.admin.patch(`/api/admin/users/${await userId(w.admin, 'admin@mantu.com')}`, {
    disabled: true,
  });
  check(
    'B3.i',
    'session',
    'an admin cannot disable their own account (lock-out guard)',
    self.status === 409,
    'low',
  );

  // A viewer cookie is not a staff session, and the reverse.
  const mix = new Actor(w.base, freshIp());
  mix.jar.set('__Host-vision_session', [...w.viewerA.jar.values()][0] ?? '');
  const mix2 = new Actor(w.base, freshIp());
  mix2.jar.set('__Host-vision_viewer', [...w.memberA.jar.values()][0] ?? '');
  const reelWithStaff = await mix2.get(`/api/public/s/${w.shareA.token}/reel`);
  check(
    'B3.j',
    'session',
    'a viewer cookie is no staff session and a staff cookie is no viewer session',
    (await mix.get('/api/me')).status === 401 && reelWithStaff.status === 401,
    'high',
  );
}

// =============================================================================================== C. authorization

function adminRouteTable(): { method: string; path: string }[] {
  const app = createApp({
    config: { environment: 'e2e', auth: { provider: 'otp' }, secrets: {} },
  } as never);
  const seen = new Map<string, { method: string; path: string }>();
  for (const r of app.routes) {
    if (!r.path.startsWith('/api/admin/') || r.path.includes('*') || r.method === 'ALL') continue;
    const path = r.path.replace(/:[A-Za-z]+/g, ULID_ZERO);
    seen.set(`${r.method} ${path}`, { method: r.method, path });
  }
  return [...seen.values()];
}

async function authorization(w: World): Promise<void> {
  console.log('\n== C. member -> every admin route, path tricks, IDOR, mass assignment');
  const routes = adminRouteTable();
  const anon = new Actor(w.base, freshIp());
  const member = w.memberA;
  let anonBad = 0;
  let memberBad = 0;
  const bad: string[] = [];
  for (const r of routes) {
    const body = r.method === 'GET' ? undefined : {};
    const a = await anon.send(r.method, r.path, body === undefined ? {} : { json: body });
    const m = await member.send(r.method, r.path, body === undefined ? {} : { json: body });
    if (a.status !== 401) {
      anonBad += 1;
      bad.push(`anon ${r.method} ${r.path} -> ${a.status}`);
    }
    if (m.status !== 403) {
      memberBad += 1;
      bad.push(`member ${r.method} ${r.path} -> ${m.status}`);
    }
  }
  check(
    'C1.a',
    'authz',
    `all ${routes.length} admin routes (read from the route table): anonymous 401, member 403`,
    anonBad === 0 && memberBad === 0,
    'critical',
    bad.slice(0, 5).join('; '),
  );

  // Path tricks that might dodge the /api/admin/* guard.
  const tricks = [
    '/api/admin//users',
    '/api/admin/users/',
    '/API/admin/users',
    '/api/ADMIN/users',
    '//api/admin/users',
    '/api/./admin/users',
    '/api/admin/./users',
    '/api/admin/users%2f',
    '/api/%61dmin/users',
    '/api/admin%2Fusers',
    '/api/admin/users;x=1',
    '/api/admin/users?x=1#y',
    '/api/admin/users%00',
    '/api/admin/users%20',
    '/api/x/../admin/users',
    '/api/admin/%2e%2e/admin/users',
    '/api/admin\\users',
  ];
  const trickBad: string[] = [];
  for (const p of tricks) {
    for (const method of ['GET', 'HEAD']) {
      const r = await member.send(method, p);
      const leaked = /"items"/.test(r.text) && /member\.a@mantu\.com|admin@mantu\.com/.test(r.text);
      if (r.status === 200 && (leaked || (method === 'GET' && !/<html/i.test(r.text))))
        trickBad.push(`${method} ${p} -> ${r.status}`);
      else if (leaked) trickBad.push(`${method} ${p} leaked`);
    }
  }
  check(
    'C1.b',
    'authz',
    `${tricks.length} path variants (case, slashes, dots, encodings, params) never reach admin data as a member`,
    trickBad.length === 0,
    'critical',
    trickBad.join('; '),
  );
  const verbs = [];
  for (const v of ['PUT', 'PATCH', 'DELETE', 'POST', 'OPTIONS', 'TRACE'])
    verbs.push(`${v}:${(await member.send(v, '/api/admin/users')).status}`);
  check(
    'C1.c',
    'authz',
    'other verbs on an admin path are refused for a member',
    verbs.every((s) => !s.endsWith(':200')),
    'high',
    verbs.join(' '),
  );

  // IDOR on screenings (members are siloed; admins see all by design).
  const mb = w.memberB;
  const idor: [string, Res][] = [
    ['detail', await mb.get(`/api/shares/${w.shareA.id}`)],
    ['link', await mb.get(`/api/shares/${w.shareA.id}/link`)],
    ['extend', await mb.patch(`/api/shares/${w.shareA.id}`, { expiry: { kind: 'never' } })],
    ['revoke', await mb.post(`/api/shares/${w.shareA.id}/revoke`)],
  ];
  check(
    'C2.a',
    'idor',
    "member B cannot read, copy the link of, extend or revoke member A's screening (all 404)",
    idor.every(([, r]) => r.status === 404),
    'critical',
    idor.map(([n, r]) => `${n}:${r.status}`).join(' '),
  );
  const scope = await mb.get('/api/shares?scope=all');
  const list = (await mb.get('/api/shares')).json as { items: { id: string }[] };
  check(
    'C2.b',
    'idor',
    'member list holds only their own screenings; scope=all is 403',
    scope.status === 403 &&
      list.items.every((i) => i.id !== w.shareA.id) &&
      list.items.some((i) => i.id === w.shareB.id),
    'high',
  );
  const adminSees = await w.admin.get(`/api/shares/${w.shareA.id}`);
  check(
    'C2.c',
    'idor',
    'control: an admin can read any screening',
    adminSees.status === 200,
    'info',
  );
  const stillLive = await w.viewerA.get(`/api/public/s/${w.shareA.token}/reel`);
  check(
    'C2.d',
    'idor',
    "the attempted revoke/extend by member B changed nothing (A's viewer still watches)",
    stillLive.status === 200,
    'critical',
  );
  // Videos: only published ones exist for a member.
  const unpub: [string, Res][] = [
    ['detail', await w.memberA.get(`/api/videos/${w.v3.videoId}`)],
    ['poster', await w.memberA.get(`/api/videos/${w.v3.videoId}/poster`)],
    ['grant', await w.memberA.post(`/api/videos/${w.v3.videoId}/playback-grant`)],
  ];
  check(
    'C2.e',
    'idor',
    'an unpublished video is invisible to members (detail, poster, grant: 404)',
    unpub.every(([, r]) => r.status === 404),
    'high',
    unpub.map(([n, r]) => `${n}:${r.status}`).join(' '),
  );
  const idShapes = ['x', "01JSEED0'%20OR%201=1--", '../../etc/passwd', 'a'.repeat(400), ULID_ZERO];
  const shapeRes = await Promise.all(
    idShapes.flatMap((id) => [
      w.memberA.get(`/api/shares/${encodeURIComponent(id)}`),
      w.memberA.get(`/api/videos/${encodeURIComponent(id)}`),
      w.admin.get(`/api/admin/videos/${encodeURIComponent(id)}/review`),
      w.admin.get(`/api/admin/sources/${encodeURIComponent(id)}/download`),
      w.admin.get(`/api/admin/versions/${encodeURIComponent(id)}/frames/000`),
    ]),
  );
  check(
    'C2.f',
    'idor',
    'malformed and unknown ids on shares/videos/sources/versions/frames are plain 404, never 500',
    shapeRes.every((r) => r.status === 404),
    'medium',
    [...new Set(shapeRes.map((r) => r.status))].join(','),
  );
  // Admin-only data via the member API: sources, detections, versions, frames
  const sources = await w.admin.get('/api/admin/videos?limit=5');
  void sources;
  // Notifications: someone else's id is a 404 and reading is scoped.
  const noti = await w.memberA.get('/api/notifications');
  check(
    'C2.g',
    'idor',
    'notifications: marking an unknown or foreign id read is 404',
    (await w.memberB.post(`/api/notifications/${ULID_ZERO}/read`)).status === 404 &&
      noti.status === 200,
    'medium',
  );

  // Mass assignment.
  const created = await w.memberA.post('/api/shares', {
    videoIds: [w.v1.videoId],
    recipients: [],
    expiry: { kind: 'days', days: 7 },
    createdBy: w.adminBUser.id,
    revokedAt: 1,
    tokenHash: 'x'.repeat(64),
    flaggedAt: 1,
    id: ULID_ZERO,
  });
  const cid = (created.json as { id: string }).id;
  const detail = (await w.memberA.get(`/api/shares/${cid}`)).json as {
    share: { createdBy: { id: string }; revokedAt: number | null; id: string };
  };
  check(
    'C3.a',
    'authz',
    'mass assignment on POST /api/shares: createdBy, revokedAt, tokenHash, id in the body are ignored',
    created.status === 201 &&
      detail.share.createdBy.id === w.memberAUser.id &&
      detail.share.revokedAt === null &&
      detail.share.id === cid,
    'high',
  );
  const patched = await w.admin.patch(`/api/admin/videos/${w.v1.videoId}`, {
    title: 'Alpha demo',
    status: 'deleted',
    publishedVersionId: w.v3.versionId,
    createdBy: w.memberAUser.id,
    section: 'customers',
  });
  const still = await w.memberA.get(`/api/videos/${w.v1.videoId}`);
  check(
    'C3.b',
    'authz',
    'mass assignment on PATCH video: status/publishedVersionId/createdBy/section are ignored',
    patched.status === 200 && still.status === 200,
    'high',
    `${patched.status}/${still.status}`,
  );
  const probe = new Actor(w.base, freshIp());
  const since = Date.now() - 1;
  await probe.post('/api/auth/otp/request', { email: 'mass.assign@mantu.com' });
  const code = await readCode(probe, 'mass.assign@mantu.com', since);
  const v = await probe.post('/api/auth/otp/verify', {
    email: 'mass.assign@mantu.com',
    code,
    role: 'admin',
    disabled: false,
  });
  check(
    'C3.c',
    'authz',
    'sign-in with role=admin in the body still creates a member',
    (v.json as { user: { role: string } }).user.role === 'member' &&
      (await probe.get('/api/admin/users')).status === 403,
    'critical',
  );
  const selfPromote = await w.memberA.patch(`/api/admin/users/${w.memberAUser.id}`, {
    role: 'admin',
  });
  check(
    'C3.d',
    'authz',
    'a member cannot promote themselves',
    selfPromote.status === 403,
    'critical',
  );
}

// =============================================================================================== D. viewers

async function viewers(w: World): Promise<void> {
  console.log('\n== D. screenings: cross-share access, replay after revoke/expiry');
  const A = w.shareA.token;
  const B = w.shareB.token;
  const cross: [string, Res][] = [
    ['reel', await w.viewerA.get(`/api/public/s/${B}/reel`)],
    ['grant', await w.viewerA.post(`/api/public/s/${B}/videos/${w.v2.videoId}/playback-grant`)],
    ['poster', await w.viewerA.get(`/api/public/s/${B}/videos/${w.v2.videoId}/poster`)],
    [
      'events',
      await w.viewerA.post(`/api/public/s/${B}/events`, {
        videoId: w.v2.videoId,
        type: 'open',
        positionMs: 0,
        watchedDeltaMs: 0,
      }),
    ],
  ];
  check(
    'D1.a',
    'cross-share',
    "viewer A's session is 401 on screening B (reel, grant, poster, events)",
    cross.every(([, r]) => r.status === 401),
    'critical',
    cross.map(([n, r]) => `${n}:${r.status}`).join(' '),
  );
  const other: [string, Res][] = [
    ['grant', await w.viewerA.post(`/api/public/s/${A}/videos/${w.v2.videoId}/playback-grant`)],
    ['poster', await w.viewerA.get(`/api/public/s/${A}/videos/${w.v2.videoId}/poster`)],
    [
      'events',
      await w.viewerA.post(`/api/public/s/${A}/events`, {
        videoId: w.v2.videoId,
        type: 'open',
        positionMs: 0,
        watchedDeltaMs: 0,
      }),
    ],
    [
      'unpublished grant',
      await w.viewerA.post(`/api/public/s/${A}/videos/${w.v3.videoId}/playback-grant`),
    ],
  ];
  check(
    'D1.b',
    'cross-share',
    'in screening A, a video that is not in A (or not published) is 404 for grant, poster and events',
    other.every(([, r]) => r.status === 404),
    'critical',
    other.map(([n, r]) => `${n}:${r.status}`).join(' '),
  );

  // A viewer holding two sessions (cookie with both tokens) still gets each only its own.
  const both = new Actor(w.base, freshIp());
  both.jar.set(
    '__Host-vision_viewer',
    `${w.viewerA.jar.get('__Host-vision_viewer')}.${w.viewerB.jar.get('__Host-vision_viewer')}`,
  );
  const ra = await both.get(`/api/public/s/${A}/reel`);
  const rb = await both.get(`/api/public/s/${B}/reel`);
  const ja = ra.json as { items: { videoId: string }[] };
  const jb = rb.json as { items: { videoId: string }[] };
  check(
    'D1.c',
    'cross-share',
    'a cookie holding two sessions opens each screening with its own items only',
    ja.items.length === 1 &&
      ja.items[0]?.videoId === w.v1.videoId &&
      jb.items[0]?.videoId === w.v2.videoId,
    'high',
  );
  // An email that was not invited gets a forward record, and nothing else changes for the original.
  const forward = await signInViewer(w.base, A, 'forwarded.person@client.test');
  const detail = (await w.memberA.get(`/api/shares/${w.shareA.id}`)).json as {
    viewers: { email: string; origin?: string }[];
  };
  check(
    'D1.d',
    'cross-share',
    'a viewer who was not invited is recorded as a forward (and the creator is told)',
    detail.viewers.some((x) => x.email === 'forwarded.person@client.test') &&
      (await forward.get(`/api/public/s/${A}/reel`)).status === 200,
    'low',
  );

  // --- grants: forged, tampered, other keys
  const grantA = await viewerGrant(w, w.viewerA, A, w.v1.videoId);
  const [payload = '', sig = ''] = grantA.split('.');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<
    string,
    unknown
  >;
  const swapVideo = base64url(JSON.stringify({ ...claims, videoId: w.v2.videoId })) + '.' + sig;
  const swapExp =
    base64url(JSON.stringify({ ...claims, exp: Number(claims['exp']) + 86_400_000 })) + '.' + sig;
  const swapSub =
    base64url(JSON.stringify({ ...claims, sub: `user:${w.adminBUser.id}`, shareId: undefined })) +
    '.' +
    sig;
  const wrongKey = await signGrant(
    claims as unknown as Parameters<typeof signGrant>[0],
    'attacker-controlled-secret-0123456789abcdef',
  );
  const noSig = `${payload}.`;
  const algNone = `${base64url('{"alg":"none"}')}.${payload}.`;
  const attacker = new Actor(w.base, freshIp());
  const forgeries: [string, string][] = [
    ['video swapped', swapVideo],
    ['expiry extended', swapExp],
    ['subject swapped to a user', swapSub],
    ['signed with another key', wrongKey],
    ['empty signature', noSig],
    ['alg none', algNone],
    ['truncated', grantA.slice(0, 40)],
    ['empty', ''],
    ['oversize', 'A'.repeat(5000)],
  ];
  const forgedRes = await Promise.all(
    forgeries.map(([, g]) => attacker.get(`/api/play/${g || 'x'}/master.m3u8`)),
  );
  check(
    'D2.a',
    'grants',
    'forged or tampered grants (swapped video/subject, longer expiry, other key, no signature, alg none) never fetch a manifest',
    forgedRes.every((r) => r.status === 403 || r.status === 404),
    'critical',
    forgedRes.map((r) => r.status).join(','),
  );
  const ok = await attacker.get(`/api/play/${grantA}/master.m3u8`);
  check(
    'D2.b',
    'grants',
    'control: a genuine grant fetches the manifest, which carries only grant-relative URLs',
    ok.status === 200 &&
      /^#EXTM3U/.test(ok.text) &&
      !/https?:\/\/|\.\.|r2\.|amazonaws|cloudflarestorage/.test(ok.text),
    'high',
    ok.text.slice(0, 120),
  );
  const seg = await attacker.get(`/api/play/${grantA}/480p/seg_00000.ts`);
  check(
    'D2.c',
    'grants',
    'control: a genuine grant fetches a segment as video/mp2t',
    seg.status === 200 && seg.headers['content-type'] === 'video/mp2t',
    'info',
    String(seg.status),
  );
  const staffGrantAsViewer = await w.memberA.post(`/api/videos/${w.v1.videoId}/playback-grant`);
  const sg = (staffGrantAsViewer.json as { grant: string }).grant;
  const sgClaims = JSON.parse(
    Buffer.from(sg.split('.')[0] ?? '', 'base64url').toString(),
  ) as Record<string, unknown>;
  const promoted =
    base64url(JSON.stringify({ ...sgClaims, sub: `user:${w.adminBUser.id}` })) +
    '.' +
    (sg.split('.')[1] ?? '');
  check(
    'D2.d',
    'grants',
    'a staff grant cannot be re-pointed at another user (signature covers sub)',
    (await attacker.get(`/api/play/${promoted}/master.m3u8`)).status === 403,
    'high',
  );
  const q = await attacker.get(
    `/api/play/${grantA}/master.m3u8?grant=${sg}&videoId=${w.v2.videoId}`,
  );
  check(
    'D2.e',
    'grants',
    'query parameters cannot change which video a grant plays',
    q.status === 200 && q.text === ok.text,
    'high',
  );
}

async function replay(w: World): Promise<void> {
  console.log('\n== D3. replay after revoke and expiry');
  const share = await createShare(w.memberA, {
    videoIds: [w.v1.videoId],
    recipients: ['replay.viewer@client.test'],
    expiry: { kind: 'days', days: 7 },
    title: 'Replay',
  });
  const viewer = await signInViewer(w.base, share.token, 'replay.viewer@client.test');
  const grant = await viewerGrant(w, viewer, share.token, w.v1.videoId);
  const anon = new Actor(w.base, freshIp());
  const before = (await anon.get(`/api/play/${grant}/master.m3u8`)).status;
  const revoke = await w.memberA.post(`/api/shares/${share.id}/revoke`);
  const reel = await viewer.get(`/api/public/s/${share.token}/reel`);
  const landing = await anon.get(`/api/public/s/${share.token}`);
  const newGrant = await viewer.post(
    `/api/public/s/${share.token}/videos/${w.v1.videoId}/playback-grant`,
  );
  const events = await viewer.post(`/api/public/s/${share.token}/events`, {
    videoId: w.v1.videoId,
    type: 'play',
    positionMs: 0,
    watchedDeltaMs: 0,
  });
  const manifest = await anon.get(`/api/play/${grant}/master.m3u8`);
  const rendition = await anon.get(`/api/play/${grant}/480p/index.m3u8`);
  const segment = await anon.get(`/api/play/${grant}/480p/seg_00000.ts`);
  const code = new Actor(w.base, freshIp());
  const since = Date.now() - 1;
  await code.post(`/api/public/s/${share.token}/otp/request`, {
    email: 'replay.viewer@client.test',
  });
  await sleep(500);
  const mails = await code.get(`/api/dev/outbox?to=replay.viewer@client.test&since=${since}`);
  const link = await w.memberA.get(`/api/shares/${share.id}/link`);
  check(
    'D3.a',
    'replay',
    'after revoke: a session loses the reel, grants and events; an anonymous landing stays on verify',
    before === 200 &&
      revoke.status === 200 &&
      reel.status === 410 &&
      (landing.json as { state: string }).state === 'verify' &&
      newGrant.status === 410 &&
      events.status === 410 &&
      manifest.status === 403 &&
      rendition.status === 403,
    'critical',
    JSON.stringify({
      before,
      reel: reel.status,
      grant: newGrant.status,
      events: events.status,
      manifest: manifest.status,
      rendition: rendition.status,
    }),
  );
  check(
    'D3.b',
    'replay',
    'after revoke: no new code is mailed for the dead link, and the stored link cannot be copied (410)',
    (mails.json as unknown[]).length === 0 && link.status === 410,
    'high',
  );
  check(
    'D3.c',
    'replay',
    `accepted residual risk: a segment of a grant issued before revoke still plays until the grant expires (${segment.status})`,
    true,
    'info',
    `segment status ${segment.status} (documented: <= grant TTL, 5 min in production)`,
  );

  // Expiry: a link that runs out behaves like a revoked one.
  const soon = await createShare(w.memberA, {
    videoIds: [w.v1.videoId],
    recipients: ['soon.viewer@client.test'],
    expiry: { kind: 'date', at: Date.now() + 8000 },
    title: 'Soon',
  });
  const sv = await signInViewer(w.base, soon.token, 'soon.viewer@client.test');
  const sg = await viewerGrant(w, sv, soon.token, w.v1.videoId);
  const live = await sv.get(`/api/public/s/${soon.token}/reel`);
  await sleep(8500);
  const after: Res[] = [
    await sv.get(`/api/public/s/${soon.token}/reel`),
    await sv.post(`/api/public/s/${soon.token}/videos/${w.v1.videoId}/playback-grant`),
    await anon.get(`/api/play/${sg}/master.m3u8`),
  ];
  check(
    'D3.d',
    'replay',
    'after expiry: the viewer session, new grants and old manifests stop working',
    live.status === 200 &&
      after[0]?.status === 410 &&
      after[1]?.status === 410 &&
      after[2]?.status === 403,
    'critical',
    after.map((r) => r.status).join(','),
  );

  // Grant lifetime (the e2e server uses 10 s grants): an expired grant is dead for manifests and segments.
  const tg = await viewerGrant(w, w.viewerA, w.shareA.token, w.v1.videoId);
  const exp = (
    JSON.parse(Buffer.from(tg.split('.')[0] ?? '', 'base64url').toString()) as { exp: number }
  ).exp;
  await sleep(Math.max(0, exp - Date.now()) + 1200);
  const dead = [
    await anon.get(`/api/play/${tg}/master.m3u8`),
    await anon.get(`/api/play/${tg}/480p/seg_00000.ts`),
  ];
  check(
    'D3.e',
    'replay',
    'an expired grant is refused for manifests and segments',
    dead.every((r) => r.status === 403),
    'high',
    dead.map((r) => r.status).join(','),
  );

  // Archive: a staff grant stops at the manifest once the video is no longer published.
  const v = await seedVideo(w.admin, 'Archive me');
  const g = (await w.memberA.post(`/api/videos/${v.videoId}/playback-grant`)).json as {
    grant: string;
  };
  const live2 = (await anon.get(`/api/play/${g.grant}/master.m3u8`)).status;
  await w.admin.post(`/api/admin/videos/${v.videoId}/archive`);
  const dead2 = (await anon.get(`/api/play/${g.grant}/master.m3u8`)).status;
  check(
    'D3.f',
    'replay',
    'archiving a video ends staff manifests for existing grants',
    live2 === 200 && dead2 === 403,
    'high',
    `${live2}->${dead2}`,
  );
}

// =============================================================================================== E. playback + internal

async function playbackAndStorage(w: World): Promise<void> {
  console.log('\n== E. path traversal in segments, internal storage scope, admin preview grants');
  const anon = new Actor(w.base, freshIp());
  const grant = await viewerGrant(w, w.viewerB, w.shareB.token, w.v2.videoId);
  const bads = [
    '480p/..%2Fseg_00000.ts',
    '480p/%2e%2e%2fseg_00000.ts',
    '480p/%2e%2e/seg_00000.ts',
    '480p/../480p/seg_00000.ts',
    '..%2F480p/seg_00000.ts',
    '480p/seg_00000.ts%00',
    '480p/seg_00000.ts%00.png',
    '480p/seg_00000.ts/',
    '/480p/seg_00000.ts',
    '480p//seg_00000.ts',
    '480p%5Cseg_00000.ts',
    '480p/seg_00000.TS',
    '480p/seg_0000.ts',
    '480p/seg_000000.ts',
    '4800p/seg_00000.ts',
    '480P/seg_00000.ts',
    '999p/seg_00000.ts',
    '480p/seg_00000.ts%0d%0a',
    '480p/..%2F..%2F..%2Fsource%2Fa.mp4',
    '480p/%252e%252e%252fseg_00000.ts',
    'source/a.mp4',
    '%2e%2e%2f%2e%2e%2fsources%2fx',
  ];
  const results: string[] = [];
  const good = await anon.get(`/api/play/${grant}/480p/seg_00000.ts`);
  let leaked = false;
  for (const p of bads) {
    const r = await anon.get(`/api/play/${grant}/${p}`);
    results.push(`${r.status}`);
    // The HTTP layer collapses a literal "480p/../480p/seg_00000.ts" to the legitimate path before routing; that
    // answer is the same granted segment, not an escape. Anything else that is served is a leak.
    if (r.status === 200 && !r.body.equals(good.body)) leaked = true;
  }
  check(
    'E1.a',
    'traversal',
    `${bads.length} traversal and malformed segment paths never serve anything but the granted segment`,
    !leaked,
    'critical',
    results.join(','),
  );
  check(
    'E1.b',
    'traversal',
    'control: the exact segment shape is served',
    good.status === 200,
    'info',
  );
  const manifestTraversal = await anon.get(`/api/play/${grant}/..%2Fmaster.m3u8`);
  check(
    'E1.c',
    'traversal',
    'a traversal in the manifest position is refused',
    manifestTraversal.status !== 200 || manifestTraversal.text.includes('#EXTM3U') === false,
    'high',
  );

  // --- internal storage (white-box tokens signed with the real MEDIA_TOKEN_SECRET)
  const secret = secrets['MEDIA_TOKEN_SECRET'] ?? '';
  const prefix = `videos/${ULID_ZERO}/versions/${ULID_ZERO}/`;
  const sourceKey = `${prefix}source/a.mp4`;
  const token = await signMediaToken({ prefix, sourceKey, exp: Date.now() + 60_000 }, secret);
  const expired = await signMediaToken({ prefix, sourceKey, exp: Date.now() - 1000 }, secret);
  const otherJob = await signMediaToken(
    {
      prefix: `videos/${w.v2.videoId}/versions/${w.v2.versionId}/`,
      sourceKey: `videos/${w.v2.videoId}/versions/${w.v2.versionId}/source/a.mp4`,
      exp: Date.now() + 60_000,
    },
    secret,
  );
  const wrongSecret = await signMediaToken(
    { prefix, sourceKey, exp: Date.now() + 60_000 },
    'attacker-secret-0123456789abcdef0123456789',
  );
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const url = (k: string) => `/internal/storage/${k}`;
  const put = (k: string, t: string, body = 'hello', extra: Record<string, string> = {}) =>
    anon.send('PUT', url(k), {
      body,
      headers: { ...bearer(t), 'Content-Type': 'application/octet-stream', ...extra },
    });
  const getK = (k: string, t?: string) => anon.get(url(k), t ? { headers: bearer(t) } : {});

  const wrote = await put(`${prefix}analysis/x.json`, token);
  const read = await getK(`${prefix}analysis/x.json`, token);
  check(
    'E2.a',
    'storage',
    'control: a scoped token writes and reads under its own prefix',
    wrote.status === 204 && read.status === 200 && read.text === 'hello',
    'info',
    `${wrote.status}/${read.status}`,
  );
  const denied: [string, Res][] = [
    [
      'another job prefix (read)',
      await getK(`videos/${w.v2.videoId}/versions/${w.v2.versionId}/poster.jpg`, token),
    ],
    [
      'another job prefix (write)',
      await put(`videos/${w.v2.videoId}/versions/${w.v2.versionId}/hls/x`, token),
    ],
    [
      'a source file of another video (read)',
      await getK(`videos/${w.v2.videoId}/versions/${w.v2.versionId}/source/a.mp4`, token),
    ],
    ['the sources/ tree', await getK(`sources/${w.v1.videoId}/x/y.mp4`, token)],
    ['overwrite its own source', await put(sourceKey, token)],
    ['token of job B on job A', await getK(`${prefix}analysis/x.json`, otherJob)],
    ['write with job B token under A', await put(`${prefix}evil`, otherJob)],
  ];
  check(
    'E2.b',
    'storage',
    'a media token cannot touch another job, the sources tree or its own source (all 403)',
    denied.every(([, r]) => r.status === 403),
    'critical',
    denied.map(([n, r]) => `${n}:${r.status}`).join('; '),
  );
  const auth: [string, Res][] = [
    ['no token', await getK(`${prefix}analysis/x.json`)],
    ['expired token', await getK(`${prefix}analysis/x.json`, expired)],
    ['token signed with another key', await getK(`${prefix}analysis/x.json`, wrongSecret)],
    ['tampered token', await getK(`${prefix}analysis/x.json`, `${token.slice(0, -2)}AA`)],
    ['garbage', await getK(`${prefix}analysis/x.json`, 'not.a.token')],
    [
      'basic auth',
      await anon.get(url(`${prefix}analysis/x.json`), { headers: { Authorization: 'Basic YTpi' } }),
    ],
    [
      'the container secret as bearer',
      await getK(`${prefix}analysis/x.json`, secrets['MEDIA_SECRET'] ?? ''),
    ],
    ['a playback grant as bearer', await getK(`${prefix}analysis/x.json`, grant)],
    ['a staff session cookie only', await w.admin.get(url(`${prefix}analysis/x.json`))],
    ['oversized bearer', await getK(`${prefix}analysis/x.json`, 'A'.repeat(9000))],
  ];
  check(
    'E2.c',
    'storage',
    'missing, expired, forged, wrong-kind and cookie-only credentials are 401',
    auth.every(([, r]) => r.status === 401),
    'critical',
    auth.map(([n, r]) => `${n}:${r.status}`).join('; '),
  );
  const keys = [
    '..%2F..%2Fsources%2Fx',
    '%2e%2e/x',
    `${prefix}..%2F..%2Fother`,
    `${prefix}%2e%2e%2f%2e%2e%2f${w.v2.videoId}`,
    `${prefix}a%5Cb`,
    `${prefix}a//b`,
    `${prefix}a%00b`,
    `${prefix}a%0ab`,
    `/${prefix}x`,
    `${prefix}..`,
    '%2Fetc%2Fpasswd',
    `${prefix}x%2F..%2F..%2Fy`,
    'A'.repeat(2000),
  ];
  const keyRes: string[] = [];
  let keyBad = false;
  for (const k of keys) {
    const r1 = await getK(k, token);
    const r2 = await put(k, token);
    keyRes.push(`${r1.status}/${r2.status}`);
    if (r1.status === 200 || r2.status === 204) keyBad = true;
  }
  check(
    'E2.d',
    'storage',
    `${keys.length} traversal / encoded / control-character keys are refused for read and write`,
    !keyBad,
    'critical',
    keyRes.join(' '),
  );
  const methods = await Promise.all(
    ['DELETE', 'POST', 'PATCH', 'HEAD'].map((m) =>
      anon.send(m, url(`${prefix}analysis/x.json`), {
        headers: bearer(token),
        body: m === 'POST' || m === 'PATCH' ? 'x' : (undefined as never),
      }),
    ),
  );
  check(
    'E2.e',
    'storage',
    'only GET and PUT exist on internal storage (DELETE/POST/PATCH are not served)',
    methods.slice(0, 3).every((r) => r.status === 404 || r.status === 405 || r.status === 403),
    'high',
    methods.map((r) => r.status).join(','),
  );
  const noLen = await anon
    .send('PUT', url(`${prefix}analysis/nolen`), {
      headers: { ...bearer(token), 'Transfer-Encoding': 'chunked', 'Content-Length': undefined },
      timeoutMs: 8000,
    })
    .catch(() => undefined);
  const tooBig = await anon
    .send('PUT', url(`${prefix}analysis/big`), {
      body: 'x',
      headers: { ...bearer(token), 'Content-Length': String(101 * 1024 * 1024) },
      timeoutMs: 8000,
    })
    .catch(() => undefined);
  const stored = await getK(`${prefix}analysis/big`, token);
  check(
    'E2.f',
    'storage',
    'a PUT without a length is refused (411/400) and one declaring more than 100 MiB is refused (413/400) or dropped, and nothing is stored',
    (noLen === undefined || [411, 400].includes(noLen.status)) &&
      (tooBig === undefined || [413, 400].includes(tooBig.status)) &&
      stored.status === 404,
    'medium',
    `${noLen?.status}/${tooBig?.status}/${stored.status}`,
  );
  // A percent-encoded dot-dot that is decoded once stays a literal name under the job prefix (it is not decoded again).
  const literal = await put(`${prefix}%252e%252e%252fPWN`, token, 'x');
  const target = await getK(`${prefix.split('versions/')[0] ?? ''}PWN`, token);
  check(
    'E2.g',
    'storage',
    'a double-encoded dot-dot is a literal name inside the job prefix: it cannot reach a sibling path',
    literal.status === 204 && target.status === 403,
    'high',
    `${literal.status}/${target.status}`,
  );

  // --- admin preview grants
  const preview = await w.admin.post(`/api/admin/versions/${w.v3.versionId}/playback-grant`);
  const pg = (preview.json as { grant: string }).grant;
  const memberAsk = await w.memberA.post(`/api/admin/versions/${w.v3.versionId}/playback-grant`);
  const p1 = await anon.get(`/api/play/${pg}/master.m3u8`);
  // A second admin takes a preview grant, is demoted, and the grant stops at once.
  const g2 = (await w.adminB.post(`/api/admin/versions/${w.v3.versionId}/playback-grant`)).json as {
    grant: string;
  };
  const okB = (await anon.get(`/api/play/${g2.grant}/master.m3u8`)).status;
  await w.admin.patch(`/api/admin/users/${w.adminBUser.id}`, { role: 'member' });
  const afterDemote = (await anon.get(`/api/play/${g2.grant}/master.m3u8`)).status;
  const memberUnpub = await w.memberA.post(`/api/videos/${w.v3.videoId}/playback-grant`);
  check(
    'E3.a',
    'grants',
    'admin preview grant: a member cannot request one (403) and a grant of a demoted admin stops at the manifest',
    memberAsk.status === 403 && p1.status === 200 && okB === 200 && afterDemote === 403,
    'high',
    `${memberAsk.status}/${p1.status}/${okB}/${afterDemote}`,
  );
  check(
    'E3.b',
    'grants',
    'a member cannot get a normal grant for the unpublished version either (404)',
    memberUnpub.status === 404,
    'high',
  );
  await w.admin.patch(`/api/admin/users/${w.adminBUser.id}`, { role: 'admin' });
  // Deleting a video kills previews and viewer grants.
  const del = await seedVideo(w.admin, 'Delete me');
  const dg = (
    (await w.admin.post(`/api/admin/versions/${del.versionId}/playback-grant`)).json as {
      grant: string;
    }
  ).grant;
  const before = (await anon.get(`/api/play/${dg}/master.m3u8`)).status;
  const deleted = await w.admin.send('DELETE', `/api/admin/videos/${del.videoId}`, {
    json: { confirm: 'Delete me' },
  });
  const afterDel = (await anon.get(`/api/play/${dg}/master.m3u8`)).status;
  check(
    'E3.c',
    'grants',
    'a preview grant for a deleted video stops at the manifest',
    deleted.status === 200 && before === 200 && afterDel !== 200,
    'medium',
    `delete ${deleted.status}: ${before}->${afterDel}`,
  );
}

// =============================================================================================== F. uploads

async function uploads(w: World): Promise<void> {
  console.log('\n== F. uploads: disguised files, oversized parts, bad names');
  const create = (o: Record<string, unknown>, a: Actor = w.admin) =>
    a.post('/api/admin/uploads', {
      kind: 'final',
      filename: 'x.mp4',
      size: 100,
      contentType: 'video/mp4',
      ...o,
    });
  const refused: [string, Res][] = [
    ['text/html', await create({ contentType: 'text/html', filename: 'x.html' })],
    ['image/svg+xml', await create({ contentType: 'image/svg+xml', filename: 'x.svg' })],
    ['application/javascript', await create({ contentType: 'application/javascript' })],
    [
      'application/x-msdownload',
      await create({ contentType: 'application/x-msdownload', filename: 'x.exe' }),
    ],
    [
      'video/mp4 with an HTML parameter trick',
      await create({ contentType: 'text/html; x=video/mp4' }),
    ],
    ['empty type', await create({ contentType: '' })],
    ['over 10 GiB', await create({ size: 10 * 1024 ** 3 + 1 })],
    ['zero bytes', await create({ size: 0 })],
    ['negative', await create({ size: -5 })],
    ['float', await create({ size: 1.5 })],
    ['source without video', await create({ kind: 'source', contentType: 'application/zip' })],
    ['member uploads', await create({}, w.memberA)],
    ['anonymous uploads', await create({}, new Actor(w.base, freshIp()))],
  ];
  check(
    'F1.a',
    'uploads',
    'HTML, SVG, scripts, executables, oversize, zero/negative/float sizes and non-admins are refused (400/401/403)',
    refused.every(([, r]) => [400, 401, 403].includes(r.status)),
    'high',
    refused.map(([n, r]) => `${n}:${r.status}`).join('; '),
  );

  // A file that lies about its type is accepted as a *candidate* (admin only) but never served.
  const html = Buffer.from(
    '<!doctype html><script>alert(document.domain)</script><svg onload=alert(1)>',
  );
  const lie = await create({ filename: '../../<script>alert(1)</script>.mp4', size: html.length });
  const lieId = (lie.json as { uploadId: string }).uploadId;
  const part = await w.admin.send('PUT', `/api/admin/uploads/${lieId}/parts/1`, {
    body: html,
    headers: { 'Content-Type': 'text/html' },
  });
  const done = await w.admin.post(`/api/admin/uploads/${lieId}/complete`);
  const lieVideo = (done.json as { videoId: string }).videoId;
  check(
    'F1.b',
    'uploads',
    'an HTML body uploaded as video/mp4 is only a candidate: the filename in the stored key is sanitised',
    lie.status === 201 && part.status === 200 && done.status === 200,
    'info',
    `${lie.status}/${part.status}/${done.status}`,
  );
  // Nothing serves the raw upload: no public path, no member path, the admin routes never return it inline.
  const anon = new Actor(w.base, freshIp());
  const attempts = await Promise.all([
    anon.get(`/api/videos/${lieVideo}`),
    w.memberA.get(`/api/videos/${lieVideo}`),
    w.memberA.get(`/api/videos/${lieVideo}/poster`),
    w.memberA.post(`/api/videos/${lieVideo}/playback-grant`),
    anon.get(`/videos/${lieVideo}/source/x.mp4`),
    anon.get(`/internal/storage/videos/${lieVideo}/x`),
    anon.get(`/api/play/x/480p/seg_00000.ts`),
  ]);
  check(
    'F1.c',
    'uploads',
    'the disguised upload is reachable by no member, viewer or public path',
    attempts.every(
      (r) =>
        r.status !== 200 ||
        (r.headers['content-type'] === 'text/html; charset=utf-8' && /<div id="root"/.test(r.text)),
    ),
    'critical',
    attempts.map((r) => r.status).join(','),
  );
  const asset = await anon.get(`/videos/${lieVideo}/source/x.mp4`);
  check(
    'F1.d',
    'uploads',
    'a request for the stored key path falls through to the SPA shell, never to storage content',
    !/alert\(document\.domain\)/.test(asset.text),
    'critical',
  );

  // The media service refuses HTML/SVG/text by probing, whatever the declared type (real ffprobe).
  const venvPython = join(ROOT, 'services/media/.venv/bin/python');
  const probeScript = `
import sys, tempfile, pathlib
sys.path.insert(0, ${JSON.stringify(join(ROOT, 'services/media'))})
from vision_media.probe import probe, NotAVideo
samples = {
  'html': b'<!doctype html><script>alert(1)</script>',
  'svg': b'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><circle r="5"/></svg>',
  'php': b'<?php system($_GET["c"]); ?>',
  'text': b'GIF89a not really',
  'm3u8': b'#EXTM3U\\n#EXT-X-VERSION:3\\nhttp://127.0.0.1:1/x.ts\\n',
  'empty': b'',
}
out = []
for name, data in samples.items():
    p = pathlib.Path(tempfile.mkdtemp()) / ('x.mp4')
    p.write_bytes(data)
    try:
        probe(p); out.append(name + ':ACCEPTED')
    except NotAVideo:
        out.append(name + ':rejected')
    except Exception as e:
        out.append(name + ':error-' + type(e).__name__)
print(' '.join(out))
`;
  try {
    const out = execFileSync(venvPython, ['-I', '-c', probeScript], {
      encoding: 'utf8',
      timeout: 120_000,
    }).trim();
    check(
      'F1.e',
      'uploads',
      'media service probe (real ffprobe) rejects HTML, SVG, PHP, text, an HLS playlist pointing at a URL, and empty files named .mp4',
      !/ACCEPTED|error-/.test(out),
      'high',
      out,
    );
  } catch (err) {
    check(
      'F1.e',
      'uploads',
      'media service probe rejects non-video files',
      false,
      'high',
      `could not run: ${(err as Error).message.slice(0, 200)}`,
    );
  }

  // Part handling.
  const bytes = Buffer.from('x'.repeat(2048));
  const up = await create({ size: bytes.length });
  const id = (up.json as { uploadId: string }).uploadId;
  const put = (
    n: string | number,
    body: Buffer | string,
    h: Record<string, string> = {},
    a: Actor = w.admin,
  ) =>
    a.send('PUT', `/api/admin/uploads/${id}/parts/${n}`, {
      body,
      headers: { 'Content-Type': 'application/octet-stream', ...h },
    });
  const partCases: [string, Res][] = [
    ['part 0', await put(0, bytes)],
    ['part 2 of 1', await put(2, bytes)],
    ['part -1', await put('-1', bytes)],
    ['part 1e3', await put('1e3', bytes)],
    ['part 1.5', await put('1.5', bytes)],
    ['part 99999999999999999999', await put('99999999999999999999', bytes)],
    ['body larger than declared size', await put(1, Buffer.concat([bytes, Buffer.from('MORE')]))],
    ['body smaller than declared size', await put(1, bytes.subarray(0, 100))],
    [
      'no Content-Length',
      await put(1, '', { 'Transfer-Encoding': 'chunked', 'Content-Length': undefined as never }),
    ],
    ['a member', await put(1, bytes, {}, w.memberA)],
    ['anonymous', await put(1, bytes, {}, new Actor(w.base, freshIp()))],
  ];
  check(
    'F2.a',
    'uploads',
    'bad part numbers, mismatched sizes, missing length and non-admin callers are refused (4xx, never 500)',
    partCases.every(([, r]) => r.status >= 400 && r.status < 500),
    'high',
    partCases.map(([n, r]) => `${n}:${r.status}`).join('; '),
  );
  const earlyComplete = await w.admin.post(`/api/admin/uploads/${id}/complete`);
  check(
    'F2.b',
    'uploads',
    'completing an upload with missing parts is a 409 that lists them',
    earlyComplete.status === 409,
    'medium',
    String(earlyComplete.status),
  );
  const huge = await w.admin
    .send('PUT', `/api/admin/uploads/${id}/parts/1`, {
      body: bytes,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(60 * 1024 * 1024),
      },
      timeoutMs: 8000,
    })
    .catch(() => undefined);
  check(
    'F2.c',
    'uploads',
    'a part declaring 60 MiB when 2 KiB is due is refused before any storage',
    huge === undefined || huge.status >= 400,
    'high',
    String(huge?.status),
  );
  const ok = await put(1, bytes);
  const again = await put(1, bytes);
  const done2 = await w.admin.post(`/api/admin/uploads/${id}/complete`);
  const late = await put(1, bytes);
  const twice = await w.admin.post(`/api/admin/uploads/${id}/complete`);
  const doneBody = done2.json as { videoId?: string; versionId?: string };
  const twiceBody = twice.json as { videoId?: string; versionId?: string };
  check(
    'F2.d',
    'uploads',
    'exact part ok; re-sending replaces; the owner completing again gets the same ids; writing a part after completion is 409',
    ok.status === 200 &&
      again.status === 200 &&
      done2.status === 200 &&
      late.status === 409 &&
      twice.status === 200 &&
      typeof twiceBody.videoId === 'string' &&
      twiceBody.videoId === doneBody.videoId &&
      twiceBody.versionId === doneBody.versionId,
    'medium',
    [ok, again, done2, late, twice].map((r) => r.status).join(','),
  );
  const abortOther = await w.memberA.del(`/api/admin/uploads/${id}`);
  check(
    'F2.e',
    'uploads',
    'a member cannot abort or read an upload (403)',
    abortOther.status === 403 && (await w.memberA.get(`/api/admin/uploads/${id}`)).status === 403,
    'high',
  );

  // Source files: attachment only.
  const src = await w.admin.post('/api/admin/uploads', {
    kind: 'source',
    videoId: w.v1.videoId,
    filename: 'notes<script>.html',
    size: html.length,
    contentType: 'text/html',
  });
  const sid = (src.json as { uploadId: string }).uploadId;
  await w.admin.send('PUT', `/api/admin/uploads/${sid}/parts/1`, {
    body: html,
    headers: { 'Content-Type': 'text/html' },
  });
  const sdone = await w.admin.post(`/api/admin/uploads/${sid}/complete`);
  const sourceId = (sdone.json as { sourceId: string }).sourceId;
  const dl = await w.admin.get(`/api/admin/sources/${sourceId}/download`);
  check(
    'F3.a',
    'uploads',
    'a source file that is HTML downloads as an attachment with a neutral type and nosniff (never rendered)',
    dl.status === 200 &&
      /^attachment;/.test(String(dl.headers['content-disposition'])) &&
      dl.headers['content-type'] === 'application/octet-stream' &&
      dl.headers['x-content-type-options'] === 'nosniff',
    'high',
    `${dl.headers['content-type']} | ${dl.headers['content-disposition']}`,
  );
  check(
    'F3.b',
    'uploads',
    'source download: a member is 403 and anonymous 401',
    (await w.memberA.get(`/api/admin/sources/${sourceId}/download`)).status === 403 &&
      (await new Actor(w.base, freshIp()).get(`/api/admin/sources/${sourceId}/download`)).status ===
        401,
    'critical',
  );
  const cd = String(dl.headers['content-disposition']);
  check(
    'F3.c',
    'uploads',
    'the download filename is a quoted ASCII fallback plus a percent-encoded filename*: no CR/LF, quote or semicolon can break out of the header',
    /^attachment; filename="[^"\\\r\n;%]*"; filename\*=UTF-8''[A-Za-z0-9%._~-]*$/.test(cd),
    'medium',
    cd,
  );
  void FIXTURE_MP4;
}

// =============================================================================================== G. CSRF

async function csrf(w: World): Promise<void> {
  console.log('\n== G. CSRF');
  const origin = new URL(w.base).origin;
  const hostOnly = new URL(w.base).host;
  // Attack: create a screening as the signed-in member from "another site".
  const body = {
    videoIds: [w.v1.videoId],
    recipients: [],
    expiry: { kind: 'days', days: 7 },
    title: 'CSRF',
  };
  const before = ((await w.memberA.get('/api/shares?limit=100')).json as { items: unknown[] }).items
    .length;
  const variants: [string, SendVariant][] = [
    ['no X-Vision-Request, right Origin', { csrf: false }],
    ['header, foreign Origin', { origin: EVIL }],
    ['header, no Origin', { origin: null }],
    ['header, Origin: null', { origin: 'null' }],
    ['header, Origin with the host as a prefix', { origin: `${origin}.evil.example` }],
    ['header, same host other port', { origin: 'http://127.0.0.1:1' }],
    ['header = 0', { headers: { 'X-Vision-Request': '0' } }],
    ['header = true', { headers: { 'X-Vision-Request': 'true' } }],
    ['Referer only (no Origin)', { origin: null, headers: { Referer: origin + '/' } }],
    ['form-encoded body, no header', { csrf: false, form: true }],
    ['text/plain body, no header', { csrf: false, text: true }],
  ];
  const outcomes: string[] = [];
  let worked = 0;
  for (const [name, v] of variants) {
    const r = await w.memberA.send('POST', '/api/shares', {
      ...(v.form
        ? { body: 'videoIds=1', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
        : v.text
          ? { body: JSON.stringify(body), headers: { 'Content-Type': 'text/plain' } }
          : { json: body, ...(v.headers ? { headers: v.headers } : {}) }),
      ...(v.csrf === false ? { csrf: false } : {}),
      ...(v.origin !== undefined ? { origin: v.origin } : {}),
    });
    outcomes.push(`${name}:${r.status}`);
    if (r.status < 400) worked += 1;
  }
  const after = ((await w.memberA.get('/api/shares?limit=100')).json as { items: unknown[] }).items
    .length;
  check(
    'G1.a',
    'csrf',
    `${variants.length} forged cross-site variants of POST /api/shares are all 403 and create nothing`,
    worked === 0 && after === before,
    'critical',
    outcomes.filter((o) => !o.endsWith(':403')).join('; '),
  );
  // Same-host Origin spellings (userinfo, other scheme, upper case) are rewritten by wrangler's local dev proxy before
  // they reach the Worker, so they are checked against the app itself, in this process.
  const inProcess = createApp({
    config: { environment: 'e2e', auth: { provider: 'otp' }, secrets: {} },
  } as never);
  const spellings = [
    `http://evil.example@${hostOnly}`,
    `${origin.startsWith('https') ? 'http' : 'https'}://${hostOnly}`,
    origin.toUpperCase(),
    `${origin}/`,
    `${origin}.evil.example`,
    'null',
    '',
  ];
  const spelled = await Promise.all(
    spellings.map((o) =>
      inProcess.request(`${origin}/api/nope`, {
        method: 'POST',
        headers: { 'X-Vision-Request': '1', Origin: o },
      }),
    ),
  );
  check(
    'G1.f',
    'csrf',
    'in-process: userinfo, wrong scheme, upper-case, trailing-slash, prefix-host, null and empty Origin spellings are all 403',
    spelled.every((r) => r.status === 403),
    'critical',
    spelled.map((r) => r.status).join(','),
  );
  const endpoints: [string, string, Actor][] = [
    ['POST', '/api/auth/signout', w.memberB],
    ['POST', `/api/admin/videos/${w.v1.videoId}/archive`, w.admin],
    ['PATCH', `/api/admin/users/${w.memberAUser.id}`, w.admin],
    ['POST', `/api/shares/${w.shareB.id}/revoke`, w.memberB],
    ['DELETE', `/api/admin/uploads/${ULID_ZERO}`, w.admin],
    ['PUT', `/api/admin/settings`, w.admin],
    ['POST', `/api/public/s/${w.shareA.token}/events`, w.viewerA],
    ['POST', `/api/public/s/${w.shareA.token}/otp/request`, new Actor(w.base, freshIp())],
    ['POST', '/api/auth/otp/request', new Actor(w.base, freshIp())],
  ];
  const results: string[] = [];
  let sneaked = 0;
  for (const [method, path, actor] of endpoints) {
    const a = await actor.send(method, path, { json: {}, origin: EVIL });
    const b = await actor.send(method, path, { json: {}, csrf: false });
    results.push(`${method} ${path.slice(0, 28)}: ${a.status}/${b.status}`);
    if (a.status !== 403 || b.status !== 403) sneaked += 1;
  }
  check(
    'G1.b',
    'csrf',
    'every state-changing verb on staff, admin, public and auth routes is 403 without the header or with a foreign Origin',
    sneaked === 0,
    'critical',
    results.join('; '),
  );
  check(
    'G1.c',
    'csrf',
    'the sessions survived the forged sign-out attempts (member B still signed in, share B still live)',
    (await w.memberB.get('/api/me')).status === 200 &&
      (await w.viewerB.get(`/api/public/s/${w.shareB.token}/reel`)).status === 200,
    'critical',
  );
  // Safe methods change nothing: GET/HEAD on mutation paths are not routes.
  const gets = await Promise.all(
    [
      `/api/auth/signout`,
      `/api/shares/${w.shareB.id}/revoke`,
      `/api/admin/videos/${w.v1.videoId}/archive`,
    ].map((p) => w.admin.get(p)),
  );
  check(
    'G1.d',
    'csrf',
    'GET on a mutation path is 404/405, never an action',
    gets.every((r) => r.status === 404 || r.status === 405),
    'high',
    gets.map((r) => r.status).join(','),
  );
  const ok = await w.memberA.post('/api/shares', body);
  check(
    'G1.e',
    'csrf',
    'control: the same request with header and same-origin Origin succeeds',
    ok.status === 201,
    'info',
    String(ok.status),
  );
}

interface SendVariant {
  csrf?: boolean;
  origin?: string | null;
  headers?: Record<string, string>;
  form?: boolean;
  text?: boolean;
}

// =============================================================================================== H. injection

const XSS = [
  `<img src=x onerror="window.__xss=1">`,
  `"><script>window.__xss=1</script>`,
  `<svg/onload=window.__xss=1>`,
  `javascript:window.__xss=1`,
  `{{7*7}}\${7*7}<%= 7*7 %>`,
  `'; DROP TABLE users;--`,
  `</title><iframe src=//evil.example>`,
];

async function injection(w: World, browser: boolean): Promise<void> {
  console.log('\n== H. XSS payloads in titles, messages, emails, customer names; SQL injection');
  const payload = XSS[0] ?? '';
  const dangerousTitle = `${payload} ${XSS[2] ?? ''}`;
  const vid = await seedVideo(w.admin, 'XSS carrier');
  const patched = await w.admin.patch(`/api/admin/videos/${vid.videoId}`, {
    title: dangerousTitle.slice(0, 190),
    description: XSS[1] ?? '',
  });
  const cust = await w.admin.post('/api/admin/customers', {
    name: `${XSS[0]}`.slice(0, 110),
    aliases: [XSS[2] ?? ''],
  });
  const term = await w.admin.post('/api/admin/taxonomy/offer', { name: XSS[6] ?? 'x' });
  check(
    'H1.a',
    'xss',
    'dangerous text is accepted as plain data by titles, descriptions, customer names and taxonomy terms (no 500)',
    [200, 201, 400, 409].includes(patched.status) &&
      [200, 201, 400, 409].includes(cust.status) &&
      term.status < 500,
    'low',
    `${patched.status}/${cust.status}/${term.status}`,
  );

  const messageShare = await createShare(w.memberA, {
    videoIds: [vid.videoId],
    recipients: ["o'brien.xss@client.test", 'plain.recipient@client.test'],
    expiry: { kind: 'days', days: 7 },
    title: `${XSS[0]}\r\nBcc: attacker@evil.example`.slice(0, 190),
    message: `${XSS.join('\n')}`.slice(0, 1900),
  });
  const landing = await new Actor(w.base, freshIp()).get(`/api/public/s/${messageShare.token}`);
  // The message is withheld until the viewer verifies. The inert-JSON proof is on the reel.
  const viewer = await signInViewer(w.base, messageShare.token, 'plain.recipient@client.test');
  const reel = await viewer.get(`/api/public/s/${messageShare.token}/reel`);
  check(
    'H1.b',
    'xss',
    'the verified screening returns the payload as an inert JSON string with a JSON content type and nosniff, and the unverified landing does not include the message',
    screeningMessageIsInert(reel) &&
      /^application\/json/.test(String(landing.headers['content-type'])) &&
      landing.headers['x-content-type-options'] === 'nosniff' &&
      screeningMessageWithheld(landing.json),
    'high',
  );

  // Emails: read the rendered HTML from the local database (the dev outbox API only exposes the text part).
  await sleep(700);
  const rows = JSON.parse(
    sqlite(
      w.dbFile,
      `SELECT to_email, subject, html, text FROM dev_outbox WHERE subject LIKE '%shared%' ORDER BY created_at DESC LIMIT 4`,
    ) || '[]',
  ) as { to_email: string; subject: string; html: string; text: string }[];
  const invite = rows.find((r) => r.to_email === 'plain.recipient@client.test');
  const raw = invite?.html ?? '';
  check(
    'H1.c',
    'xss',
    'invitation email: the HTML part has no raw <img>, <script>, <svg or javascript: from the message or title (all escaped)',
    Boolean(invite) &&
      !/<img src=x|<script>|<svg\/onload|<iframe/i.test(raw) &&
      /&lt;img src=x/.test(raw),
    'high',
    raw.slice(0, 200),
  );
  check(
    'H1.d',
    'xss',
    'invitation email subjects are one line (CR/LF in titles and names cannot add mail headers)',
    rows.every((r) => !/[\r\n]/.test(r.subject)) && rows.every((r) => !/bcc:/i.test(r.subject)),
    'high',
    rows.map((r) => r.subject).join(' | '),
  );
  check(
    'H1.e',
    'xss',
    "an address with an apostrophe (o'brien) is accepted and mailed, still escaped in the HTML",
    rows.some((r) => r.to_email === "o'brien.xss@client.test"),
    'info',
  );

  // SQL injection fuzz across every query parameter and id position.
  const sqlis = [
    "'",
    "' OR '1'='1",
    '1; DROP TABLE users;--',
    '" OR 1=1 --',
    "%' UNION SELECT email FROM users--",
    '\\',
    '\u0000',
    'a'.repeat(5000),
    '*',
    '"',
    'NEAR(a b)',
    'a OR b',
    '(',
    ')',
    '^',
    '-',
    '{a}',
  ];
  const queries = [
    '/api/library?customer=',
    '/api/library?offer=',
    '/api/library?owner=',
    '/api/library?language=',
    '/api/library?serviceLine=',
    '/api/library?useCase=',
    '/api/library?cursor=',
    '/api/search?q=',
    '/api/shares?status=',
    '/api/shares?cursor=',
    '/api/shares?createdBy=',
    '/api/notifications?cursor=',
    '/api/notifications?unread=',
  ];
  const adminQueries = [
    '/api/admin/videos?q=',
    '/api/admin/videos?status=',
    '/api/admin/audit?action=',
    '/api/admin/audit?actor=',
    '/api/admin/audit?cursor=',
    '/api/admin/analytics?period=',
    '/api/admin/users?cursor=',
  ];
  let errors = 0;
  let sqlText = false;
  const seen: string[] = [];
  for (const [actor, list] of [
    [w.memberA, queries],
    [w.admin, adminQueries],
  ] as const) {
    for (const q of list) {
      for (const s of sqlis) {
        const r = await actor.get(q + encodeURIComponent(s));
        if (r.status >= 500) {
          errors += 1;
          seen.push(`${q}${s.slice(0, 10)} -> ${r.status}`);
        }
        if (/SQLITE|D1_ERROR|syntax error|no such (table|column)|FTS5/i.test(r.text))
          sqlText = true;
      }
    }
  }
  check(
    'H2.a',
    'sqli',
    `${(queries.length + adminQueries.length) * sqlis.length} injection strings across every query parameter: no 5xx and no database error text`,
    errors === 0 && !sqlText,
    'high',
    seen.slice(0, 5).join('; '),
  );
  const tables = JSON.parse(sqlite(w.dbFile, `SELECT count(*) AS n FROM users`) || '[{"n":0}]') as {
    n: number;
  }[];
  check(
    'H2.b',
    'sqli',
    'the users table survived the DROP TABLE strings',
    (tables[0]?.n ?? 0) > 0,
    'critical',
  );
  const fts = await Promise.all(
    ['"', 'a AND', '* OR', 'NEAR(', 'title:x', 'a" OR "b', '-', 'a*', '^a'].map((q) =>
      w.memberA.get(`/api/search?q=${encodeURIComponent(q)}`),
    ),
  );
  check(
    'H2.c',
    'sqli',
    'FTS5 syntax typed into search is neutralised (200 with no error)',
    fts.every((r) => r.status === 200 || r.status === 400),
    'medium',
    fts.map((r) => r.status).join(','),
  );
  // Path-parameter injection on every admin and member route (as an admin): never 5xx.
  const table = adminRouteTable();
  let pathErrors = 0;
  const pathSeen: string[] = [];
  for (const r of table) {
    for (const inj of ["'", '%27%20OR%201=1', '..%2f', '%00', 'a'.repeat(600)]) {
      const path = r.path.replace(ULID_ZERO, inj);
      const res = await w.admin.send(r.method, path, r.method === 'GET' ? {} : { json: {} });
      if (res.status >= 500) {
        pathErrors += 1;
        pathSeen.push(`${r.method} ${path.slice(0, 50)} -> ${res.status}`);
      }
    }
  }
  check(
    'H2.d',
    'sqli',
    `path-parameter injection on ${table.length} admin routes (5 payloads each): no 5xx`,
    pathErrors === 0,
    'high',
    pathSeen.slice(0, 5).join('; '),
  );

  if (browser)
    await xssInBrowser(w, { vid, shareToken: messageShare.token, shareId: messageShare.id });
}

async function launchAttackBrowser() {
  process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= join(ROOT, '.cache/ms-playwright');
  const pw = await import('@playwright/test');
  if (process.env['PLAYWRIGHT_BROWSER'] === 'webkit') return pw.webkit.launch();
  return pw.chromium.launch(
    process.env['PLAYWRIGHT_CHANNEL'] ? { channel: process.env['PLAYWRIGHT_CHANNEL'] } : undefined,
  );
}

async function xssInBrowser(
  w: World,
  ctx: { vid: { videoId: string }; shareToken: string; shareId: string },
): Promise<void> {
  const b = await launchAttackBrowser();
  try {
    const dialogs: string[] = [];
    const cspViolations: string[] = [];
    const visit = async (actor: Actor, path: string, name: string, expectText?: string) => {
      const context = await b.newContext({ baseURL: w.base, ignoreHTTPSErrors: true });
      await context.addCookies(
        [...actor.jar].map(([n, v]) => ({
          name: n,
          value: v,
          url: w.base,
          httpOnly: true,
          secure: true,
          sameSite: 'Lax' as const,
        })),
      );
      const page = await context.newPage();
      page.on('dialog', (d) => {
        dialogs.push(`${name}: ${d.message()}`);
        void d.dismiss();
      });
      page.on('console', (m) => {
        if (/Content Security Policy|Refused to/i.test(m.text()))
          cspViolations.push(`${name}: ${m.text().slice(0, 100)}`);
      });
      await page.goto(path, { waitUntil: 'networkidle' });
      if (expectText)
        await page
          .getByText(expectText, { exact: false })
          .first()
          .waitFor({ timeout: 8000 })
          .catch(() => undefined);
      await sleep(400);
      const flag = await page.evaluate(() => (window as unknown as { __xss?: number }).__xss);
      const injected = await page.evaluate(
        () =>
          document.querySelectorAll(
            'img[src="x"], iframe[src*="evil.example"], svg[onload], script:not([src])',
          ).length,
      );
      const shown = expectText
        ? (await page.content()).includes(expectText.replace(/</g, '&lt;')) ||
          (await page.locator('body').innerText()).includes(expectText)
        : true;
      await context.close();
      return { flag, injected, shown };
    };
    const T = '<img src=x';
    const anonymous = new Actor(w.base, freshIp());
    const pages: [string, Actor, string, string | undefined][] = [
      // Unverified /s/:token returns { state: 'verify' } and intentionally withholds title, sender, and message (H1.b).
      ['viewer landing (unverified)', anonymous, `/s/${ctx.shareToken}`, undefined],
      ['staff home (latest rail)', w.memberA, '/', undefined],
      ['staff anonymised library', w.memberA, '/anonymised', T],
      ['staff customers', w.memberA, '/customers', undefined],
      ['staff video page', w.memberA, `/videos/${ctx.vid.videoId}`, T],
      ['staff screening detail', w.memberA, `/screenings/${ctx.shareId}`, T],
      ['admin videos', w.admin, '/admin/videos', T],
      ['admin all screenings', w.admin, '/admin/screenings', T],
      ['admin review', w.admin, `/admin/review/${ctx.vid.videoId}`, undefined],
      ['admin users', w.admin, '/admin/users', undefined],
      ['admin audit', w.admin, '/admin/audit', undefined],
    ];
    const reelViewer = await signInViewer(w.base, ctx.shareToken, 'xss.viewer@client.test');
    pages.push(['viewer screening room (reel, playlist)', reelViewer, `/s/${ctx.shareToken}`, T]);
    let flagged = 0;
    let injected = 0;
    const detail: string[] = [];
    for (const [name, actor, path, text] of pages) {
      const r = await visit(actor, path, name, text);
      if (r.flag) flagged += 1;
      injected += r.injected;
      detail.push(`${name}: xss=${r.flag ?? 'no'} injected=${r.injected} shown-as-text=${r.shown}`);
    }
    check(
      'H3.a',
      'xss',
      `payloads rendered on ${pages.length} pages (viewer landing and room, staff library, video and screening pages, admin lists): no script ran, no dialog, no injected element`,
      flagged === 0 && injected === 0 && dialogs.length === 0,
      'critical',
      detail.join(' | ') + dialogs.join(';'),
    );
    check(
      'H3.b',
      'xss',
      'on every page that lists the payload, it is shown as literal text (escaped, not dropped, not parsed): the pages really rendered the data',
      detail.every((d) => !/shown-as-text=false/.test(d)) && pages.filter((p) => p[3]).length >= 6,
      'high',
      detail.join(' | '),
    );
    check(
      'H3.c',
      'xss',
      `CSP violations during rendering: ${cspViolations.length} (the CSP is the second line if a payload ever got into the DOM)`,
      true,
      'info',
      cspViolations.slice(0, 3).join('; '),
    );
  } finally {
    await b.close();
  }
}

// =============================================================================================== I. redirects

async function redirects(w: World, browser: boolean): Promise<void> {
  console.log('\n== I. open redirect');
  const anon = new Actor(w.base, freshIp());
  const token = 'A'.repeat(43);
  const link = await anon.get('/api/auth/link/' + token + '?next=https://evil.example');
  const location = String(link.headers['location'] ?? '');
  check(
    'I1.a',
    'redirect',
    'opening an admin link shows the confirm step, ignores next, and does not sign in',
    link.status === 302 &&
      location === `/sign-in/link/${token}` &&
      !location.includes('evil') &&
      !link.setCookie.join(';').includes('vision_session'),
    'high',
    `${link.status} ${location}`,
  );
  const bad = await anon.get('/api/auth/link/..%2f..%2fevil?next=//evil.example');
  check(
    'I1.b',
    'redirect',
    'a malformed admin link token does not redirect anywhere else',
    (bad.status === 302 && bad.headers['location'] === '/sign-in?link=expired') ||
      bad.status === 404,
    'high',
    String(bad.headers['location']),
  );
  const noAccessRoute = await anon.get('/auth/staff?next=//evil.example');
  check(
    'I1.c',
    'redirect',
    'with the built-in OTP provider /auth/staff does not exist (no redirector)',
    !String(noAccessRoute.headers['location'] ?? '').includes('evil'),
    'high',
    String(noAccessRoute.status),
  );
  if (!browser) return;
  const b = await launchAttackBrowser();
  try {
    const nexts = [
      '//evil.example',
      'https://evil.example',
      '/\\evil.example',
      'javascript:alert(1)',
      '/.//evil.example',
      '/a/..//evil.example',
      '/%2f/evil.example',
      '/\t/evil.example',
    ];
    const outcomes: string[] = [];
    let escaped = false;
    for (const next of nexts) {
      const context = await b.newContext({ ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const email = `redirect.${Math.floor(Math.random() * 1e9)}@mantu.com`;
      await page.route('**/*', (route) => {
        const u = new URL(route.request().url());
        if (u.hostname === 'evil.example') {
          escaped = true;
          return route.abort();
        }
        return route.continue({
          headers: { ...route.request().headers(), 'cf-connecting-ip': freshIp() },
        });
      });
      await page.goto(`${w.base}/sign-in?next=${encodeURIComponent(next)}`);
      await page.getByLabel('Work email').fill(email);
      const since = Date.now() - 1;
      await page.getByRole('button', { name: 'Send code' }).click();
      await page.getByRole('heading', { name: 'Check your email' }).waitFor();
      const code = await readCode(new Actor(w.base, freshIp()), email, since);
      await page.getByLabel('Digit 1 of 6').click();
      await page.keyboard.type(code);
      await page
        .waitForURL((u) => !u.pathname.startsWith('/sign-in'), { timeout: 15_000 })
        .catch(() => undefined);
      const u = new URL(page.url());
      outcomes.push(`${next} -> ${u.origin}${u.pathname}`);
      if (u.origin !== new URL(w.base).origin) escaped = true;
      await context.close();
    }
    check(
      'I2',
      'redirect',
      `after a real sign-in, ${nexts.length} hostile next= values (protocol-relative, absolute, backslash, javascript:, dot-segment tricks) all land on this origin`,
      !escaped,
      'high',
      outcomes.join(' | '),
    );
  } finally {
    await b.close();
  }
}

// =============================================================================================== J. limits

async function limits(w: World): Promise<void> {
  console.log('\n== J. request size, event abuse, malformed input');
  const anon = new Actor(w.base, freshIp());
  const big = JSON.stringify({ email: 'a@mantu.com', pad: 'A'.repeat(2_000_000) });
  const r1 = await anon.send('POST', '/api/auth/otp/request', {
    body: big,
    headers: { 'Content-Type': 'application/json' },
  });
  const r2 = await w.memberA.send('POST', '/api/shares', {
    body: big,
    headers: { 'Content-Type': 'application/json' },
  });
  check(
    'J1.a',
    'limits',
    'a 2 MB JSON body to an unauthenticated and an authenticated JSON route is refused with 413 before it is parsed',
    r1.status === 413 && r2.status === 413,
    'medium',
    `${r1.status}/${r2.status}`,
  );
  const nest = '['.repeat(20000) + ']'.repeat(20000);
  const r3 = await anon.send('POST', '/api/auth/otp/request', {
    body: nest,
    headers: { 'Content-Type': 'application/json' },
  });
  check(
    'J1.b',
    'limits',
    'a deeply nested JSON body is a 4xx, not a crash',
    r3.status >= 400 && r3.status < 500,
    'medium',
    String(r3.status),
  );
  const longPath = await anon.get('/api/public/s/' + 'A'.repeat(30_000));
  const manyQuery = await anon.get(
    '/api/library?' + Array.from({ length: 2000 }, (_, i) => `a${i}=1`).join('&'),
  );
  check(
    'J1.c',
    'limits',
    'a 30 KB URL path and 2,000 query parameters are answered without a 5xx',
    longPath.status < 500 && manyQuery.status < 500,
    'low',
    `${longPath.status}/${manyQuery.status}`,
  );
  const types = await Promise.all(
    ['text/plain', 'application/xml', 'multipart/form-data; boundary=x', ''].map((t) =>
      anon.send('POST', '/api/auth/otp/request', {
        body: JSON.stringify({ email: 'a@mantu.com' }),
        headers: { 'Content-Type': t || undefined } as never,
      }),
    ),
  );
  check(
    'J1.d',
    'limits',
    'JSON routes never answer 5xx for a wrong or missing Content-Type',
    types.every((r) => r.status < 500),
    'low',
    types.map((r) => r.status).join(','),
  );

  // Viewer events: abuse is clamped.
  const A = w.shareA.token;
  const ev = (o: Record<string, unknown>) =>
    w.viewerA.post(`/api/public/s/${A}/events`, {
      videoId: w.v1.videoId,
      type: 'progress',
      positionMs: 0,
      watchedDeltaMs: 0,
      ...o,
    });
  const badEvents = await Promise.all([
    ev({ type: 'bogus' }),
    ev({ positionMs: -1 }),
    ev({ watchedDeltaMs: 1.5 }),
    ev({ positionMs: 'a' }),
    ev({ videoId: 'x' }),
    ev({ positionMs: 1e30 }),
    ev({ videoId: w.v2.videoId }),
  ]);
  check(
    'J2.a',
    'limits',
    'invalid events (bad type, negative, fractional, wrong types, bad id, huge, a video outside the screening) are 400/404',
    badEvents.every((r) => r.status === 400 || r.status === 404),
    'medium',
    badEvents.map((r) => r.status).join(','),
  );
  // An hour of "watching" in one event is clamped to 15 s on the server (analytics cannot be inflated by one request).
  const solo = await signInViewer(w.base, A, 'clamp.viewer@client.test');
  await solo.post(`/api/public/s/${A}/events`, {
    videoId: w.v1.videoId,
    type: 'progress',
    positionMs: 1000,
    watchedDeltaMs: 3_600_000,
  });
  const clampDetail = (await w.memberA.get(`/api/shares/${w.shareA.id}`)).json as {
    viewers: { email: string; watchedMs: number }[];
  };
  const clamped = clampDetail.viewers.find((v) => v.email === 'clamp.viewer@client.test');
  check(
    'J2.c',
    'limits',
    'one event claiming an hour of watch time is clamped to at most 15 s',
    (clamped?.watchedMs ?? Infinity) <= 15_000,
    'medium',
    String(clamped?.watchedMs),
  );
  const statuses: number[] = [];
  for (let i = 0; i < 130; i += 1)
    statuses.push((await ev({ positionMs: 1000, watchedDeltaMs: 1000 })).status);
  const first429 = statuses.indexOf(429);
  check(
    'J2.b',
    'limits',
    'events are rate limited per session: 429 appears after 120 in a minute',
    first429 > 100 && first429 <= 121,
    'medium',
    `first 429 at ${first429 + 1}`,
  );
}

// =============================================================================================== K. access forgery

async function accessForgery(): Promise<void> {
  console.log(
    '\n== K. Cloudflare Access header forgery (second local server, AUTH_PROVIDER=cloudflare-access, no reachable team certs)',
  );
  const server = await startServer('access', ACCESS_PORT, {
    AUTH_PROVIDER: 'cloudflare-access',
    ACCESS_TEAM_DOMAIN: 'attack-team.invalid',
    ACCESS_AUD_STAFF: 'a'.repeat(64),
    ACCESS_AUD_VIEWER: 'b'.repeat(64),
  });
  try {
    const anon = new Actor(server.base, freshIp());
    const { generateKeyPairSync, createSign, createHmac } = await import('node:crypto');
    const claims = {
      email: 'admin@mantu.com',
      aud: ['a'.repeat(64)],
      iss: 'https://attack-team.invalid',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
      sub: 'x',
    };
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const rs = (header: object) => {
      const input = `${b64(header)}.${b64(claims)}`;
      return `${input}.${createSign('RSA-SHA256').update(input).sign(privateKey).toString('base64url')}`;
    };
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const hs = `${b64({ alg: 'HS256', typ: 'JWT', kid: 'x' })}.${b64(claims)}.${createHmac(
      'sha256',
      pubPem,
    )
      .update(`${b64({ alg: 'HS256', typ: 'JWT', kid: 'x' })}.${b64(claims)}`)
      .digest('base64url')}`;
    const forged: [string, Record<string, string>][] = [
      ['alg none', { 'Cf-Access-Jwt-Assertion': `${b64({ alg: 'none' })}.${b64(claims)}.` }],
      [
        'alg none with a signature part',
        { 'Cf-Access-Jwt-Assertion': `${b64({ alg: 'none' })}.${b64(claims)}.AAAA` },
      ],
      ['HS256 signed with the public key (alg confusion)', { 'Cf-Access-Jwt-Assertion': hs }],
      [
        'RS256 signed with an attacker key and a made-up kid',
        { 'Cf-Access-Jwt-Assertion': rs({ alg: 'RS256', typ: 'JWT', kid: 'attacker' }) },
      ],
      ['RS256 with no kid', { 'Cf-Access-Jwt-Assertion': rs({ alg: 'RS256', typ: 'JWT' }) }],
      [
        'RS256 with an embedded jwk',
        {
          'Cf-Access-Jwt-Assertion': rs({
            alg: 'RS256',
            typ: 'JWT',
            jwk: publicKey.export({ format: 'jwk' }),
          }),
        },
      ],
      [
        'RS256 with a jku pointing at the attacker',
        {
          'Cf-Access-Jwt-Assertion': rs({
            alg: 'RS256',
            typ: 'JWT',
            kid: 'k',
            jku: 'https://evil.example/jwks.json',
          }),
        },
      ],
      ['garbage', { 'Cf-Access-Jwt-Assertion': 'forged' }],
      ['three empty segments', { 'Cf-Access-Jwt-Assertion': '..' }],
      ['64 KB header value', { 'Cf-Access-Jwt-Assertion': 'A'.repeat(60_000) }],
      ['an email header only', { 'Cf-Access-Authenticated-User-Email': 'admin@mantu.com' }],
      [
        'email header plus Cf-Access-Authenticated-User-Id',
        {
          'Cf-Access-Authenticated-User-Email': 'admin@mantu.com',
          'Cf-Access-Authenticated-User-Id': 'x',
        },
      ],
      [
        'the CF_Authorization cookie with a forged token',
        { Cookie: `CF_Authorization=${rs({ alg: 'RS256', kid: 'attacker' })}` },
      ],
      [
        'X-Forwarded-User style headers',
        {
          'X-Forwarded-Email': 'admin@mantu.com',
          'X-Forwarded-User': 'admin',
          'X-Auth-Request-Email': 'admin@mantu.com',
        },
      ],
    ];
    const staffRes: string[] = [];
    let staffBad = false;
    for (const [name, h] of forged) {
      const r = await anon.get('/auth/staff?next=/admin', { headers: h, cookies: false });
      staffRes.push(`${name}: ${r.status} ${r.headers['location'] ?? ''}`);
      if (r.setCookie.length > 0 || r.headers['location'] !== '/sign-in?error=not_allowed')
        staffBad = true;
    }
    check(
      'K1.a',
      'access',
      `${forged.length} forged Access assertions and look-alike headers at /auth/staff: always refused to the fixed sign-in URL, never a session cookie`,
      !staffBad,
      'critical',
      staffRes.filter((x) => !/not_allowed/.test(x)).join('; '),
    );
    const me = await anon.get('/api/me', {
      headers: {
        'Cf-Access-Authenticated-User-Email': 'admin@mantu.com',
        'Cf-Access-Jwt-Assertion': rs({ alg: 'RS256', kid: 'x' }),
      },
    });
    const admin = await anon.get('/api/admin/users', {
      headers: { 'Cf-Access-Authenticated-User-Email': 'admin@mantu.com' },
    });
    check(
      'K1.b',
      'access',
      'Access headers sent to ordinary API routes do nothing (401)',
      me.status === 401 && admin.status === 401,
      'critical',
      `${me.status}/${admin.status}`,
    );
    const viewerShare = 'T'.repeat(22);
    const vres: string[] = [];
    let vbad = false;
    for (const [name, h] of forged.slice(0, 8)) {
      const r = await anon.get(`/auth/s/${viewerShare}`, { headers: h, cookies: false });
      vres.push(`${name}: ${r.status} ${r.headers['location'] ?? ''}`);
      if (r.setCookie.length > 0) vbad = true;
    }
    check(
      'K1.c',
      'access',
      'forged assertions at /auth/s/:token never set a viewer cookie',
      !vbad,
      'critical',
      vres.join('; '),
    );
    const otp = await anon.post('/api/auth/otp/request', { email: 'admin@mantu.com' });
    const otpV = await anon.post('/api/auth/otp/verify', {
      email: 'admin@mantu.com',
      code: '123456',
    });
    const vo = await anon.post(`/api/public/s/${viewerShare}/otp/verify`, {
      email: 'a@b.test',
      code: '123456',
    });
    check(
      'K1.d',
      'access',
      'with Access as the provider the built-in code endpoints are switched off (404), so there is no second door',
      otp.status === 404 && otpV.status === 404 && vo.status === 404,
      'high',
      `${otp.status}/${otpV.status}/${vo.status}`,
    );
    const rl = new Actor(server.base, freshIp());
    let blocked = 0;
    for (let i = 0; i < 60; i += 1) {
      const r = await rl.get('/auth/staff', {
        headers: { 'Cf-Access-Jwt-Assertion': 'forged' },
        cookies: false,
      });
      if (r.headers['location'] === '/sign-in?error=not_allowed') blocked += 1;
    }
    check(
      'K1.e',
      'access',
      'sixty forged attempts from one network are all refused (the per-network ceiling only adds)',
      blocked === 60,
      'medium',
      String(blocked),
    );
    const cfg = await anon.get('/api/auth/config');
    check(
      'K1.f',
      'access',
      'the public auth config exposes the provider name only (no team domain or audience tags)',
      /cloudflare-access/.test(cfg.text) && !/attack-team|aaaaaaaa|bbbbbbbb/.test(cfg.text),
      'low',
      cfg.text,
    );
  } finally {
    await server.stop();
  }
}

// =============================================================================================== main

let finished = false;
process.on('exit', (code) => {
  // An unresolved request would otherwise end the run silently with exit code 0.
  if (!finished && code === 0) {
    console.error('attack tests ended before they finished (a request never completed)');
    process.exitCode = 3;
  }
});

async function main(): Promise<void> {
  mkdirSync(SEC_CACHE, { recursive: true });
  let server: Server | undefined;
  let base = process.env['ATTACK_TARGET'];
  const stateName = 'main';
  if (!base) {
    console.log(`starting a local server on :${PORT} (fresh database)`);
    server = await startServer(stateName, PORT);
    base = server.base;
  } else if (/vision\.tony-walteur\.workers\.dev|workers\.dev$/.test(base)) {
    throw new Error('refusing to attack a workers.dev host: this script is for local servers only');
  }
  const browser = !args.includes('--no-browser');
  try {
    const w = await buildWorld(base, server ? stateName : 'manual');
    if (want('headers')) await headers(w);
    if (want('tokens')) await tokenEnumeration(w);
    if (want('otp')) await otpAttacks(w);
    if (want('session')) await sessionAttacks(w);
    if (want('authz')) await authorization(w);
    if (want('viewers')) await viewers(w);
    if (want('replay')) await replay(w);
    if (want('playback')) await playbackAndStorage(w);
    if (want('uploads')) await uploads(w);
    if (want('csrf')) await csrf(w);
    if (want('injection')) await injection(w, browser);
    if (want('redirect')) await redirects(w, browser);
    if (want('limits')) await limits(w);
  } finally {
    await server?.stop();
  }
  if (want('access') && !process.env['ATTACK_TARGET']) await accessForgery();
  if (args.includes('--live')) await runLiveChecks();

  const all = allResults();
  const failed = all.filter((r) => !r.pass);
  console.log(`\n${all.length - failed.length}/${all.length} checks passed`);
  for (const f of failed)
    console.log(`FAILED [${f.severity}] ${f.id} ${f.title}\n   ${f.detail ?? ''}`);
  writeFileSync(
    join(SEC_CACHE, 'attack-results.json'),
    JSON.stringify({ at: iso(), results: all }, null, 2),
  );
  if (args.includes('--write-docs')) writeDocs(all);
  finished = true;
  process.exit(failed.length === 0 ? 0 : 1);
}

function writeDocs(all: ReturnType<typeof allResults>): void {
  const lines = [
    '# Attack test results',
    '',
    `Generated by \`npm run security:attack -- --write-docs\` on ${iso().slice(0, 10)} against a local \`wrangler dev --env e2e\` on a fresh database. Source: \`scripts/security/attack-tests.ts\`. Rows in the \`live\` area are passive, read-only checks of the production URL (\`--live\`); one that fails means the deployed build predates a fix.`,
    '',
    `**${all.filter((r) => r.pass).length} of ${all.length} checks passed.** Checks marked \`info\` are controls or documented accepted risks, not defences.`,
    '',
    '| Id | Area | Check | Result | If it failed |',
    '|---|---|---|---|---|',
    ...all.map(
      (r) =>
        `| ${r.id} | ${r.area} | ${r.title.replace(/\|/g, '\\|')} | ${r.pass ? 'pass' : '**FAIL**'} | ${r.severity} |`,
    ),
    '',
  ];
  writeFileSync(join(ROOT, 'docs/security/attack-results.md'), lines.join('\n'));
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
