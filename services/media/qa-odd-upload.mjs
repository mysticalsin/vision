/**
 * Hands-on QA for the ladder pad.
 * Makes a synthetic 854x480 clip (even, not a multiple of 16), runs this branch's
 * transcode, and checks the sequence header has no crop. Signs into the local
 * e2e stack and uploads that file through the admin UI. Then plays the transcoded
 * H.264 rendition in Chromium.
 *
 *   node services/media/qa-odd-upload.mjs
 *
 * Writes screenshots under QA_OUT (default /opt/cursor/artifacts).
 * Exit 0 only when the upload is accepted and the rendition's playhead moves.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import https from 'node:https';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, request } from '@playwright/test';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = process.env.QA_OUT ?? '/opt/cursor/artifacts';
const port = process.env.E2E_PORT ?? '8791';
const origin = `https://localhost:${port}`;
const hlsPort = Number(process.env.QA_HLS_PORT ?? '8792');
const work = join(outDir, 'pr13-qa-work');
mkdirSync(work, { recursive: true });
mkdirSync(outDir, { recursive: true });

const clip = join(work, 'odd-854x480.mp4');
const hls = join(work, 'hls');

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'inherit', ...opts });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exit ${code}`))));
  });
}

await run('ffmpeg', [
  '-hide_banner',
  '-loglevel',
  'error',
  '-y',
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=854x480:rate=30:duration=4',
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=440:sample_rate=48000:duration=4',
  '-c:v',
  'libx264',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  '-shortest',
  clip,
]);

const py = `
from pathlib import Path
from vision_media.probe import probe
from vision_media.transcode import transcode_hls
src = Path(${JSON.stringify(clip)})
out = Path(${JSON.stringify(hls)})
info = probe(src)
renditions = transcode_hls(src, info, out)
print(renditions[0].name, renditions[0].width, renditions[0].height)
`;
await run('uv', ['run', 'python', '-c', py], { cwd: join(root, 'services/media') });

const segment = join(hls, '480p', 'seg_00000.ts');
const trace = await new Promise((resolve, reject) => {
  const child = spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-i',
      segment,
      '-c',
      'copy',
      '-bsf:v',
      'trace_headers',
      '-frames:v',
      '1',
      '-f',
      'null',
      '-',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let err = '';
  child.stderr.on('data', (chunk) => {
    err += chunk;
  });
  child.on('exit', (code) =>
    code === 0 || err.includes('frame_cropping_flag')
      ? resolve(err)
      : reject(new Error(err.slice(-400))),
  );
});
const flag = Number(
  String(trace)
    .split('\n')
    .find((line) => line.includes('frame_cropping_flag'))
    ?.split('=')
    .pop()
    ?.trim(),
);
if (flag !== 0) throw new Error(`frame_cropping_flag ${flag}`);
console.log('crop flag', flag, 'segment', segment, 'bytes', statSync(segment).size);

const types = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.js': 'text/javascript',
  '.html': 'text/html',
};
const hlsJs = readFileSync(join(root, 'node_modules/hls.js/dist/hls.min.js'));
const pageHtml = `<!doctype html><meta charset="utf-8"><title>864x480 H.264</title>
<body style="margin:0;background:#111;color:#fff;font:16px sans-serif">
<p id="label" style="padding:12px">waiting</p>
<video id="v" controls autoplay muted playsinline style="width:864px;max-width:100%"></video>
<script src="/hls.min.js"></script>
<script>
const video = document.getElementById('v');
const hls = new Hls();
hls.loadSource('/480p/index.m3u8');
hls.attachMedia(video);
hls.on(Hls.Events.MANIFEST_PARSED, () => video.play());
video.addEventListener('timeupdate', () => {
  document.getElementById('label').textContent = 'playing ' + video.currentTime.toFixed(2) + 's';
});
</script></body>`;
const hlsServer = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/hls.min.js') {
    res.writeHead(200, { 'content-type': types['.js'] });
    res.end(hlsJs);
    return;
  }
  if (url.pathname === '/' || url.pathname === '/player.html') {
    res.writeHead(200, { 'content-type': types['.html'] });
    res.end(pageHtml);
    return;
  }
  const file = join(hls, decodeURIComponent(url.pathname).replace(/^\/+/, ''));
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('missing');
  }
});
await new Promise((resolve) => hlsServer.listen(hlsPort, '127.0.0.1', resolve));

const server = spawn('node', ['scripts/e2e-server.mjs'], {
  cwd: root,
  env: { ...process.env, E2E_PORT: port, E2E_HOST: 'localhost', E2E_SKIP_BUILD: '1' },
  stdio: 'inherit',
});
const deadline = Date.now() + 180_000;
let up = false;
while (Date.now() < deadline) {
  up = await new Promise((resolve) => {
    const req = https.get(origin + '/', { rejectUnauthorized: false }, (res) => {
      res.resume();
      resolve(res.statusCode !== undefined);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(3_000, () => {
      req.destroy();
      resolve(false);
    });
  });
  if (up) break;
  await new Promise((r) => setTimeout(r, 2_000));
}
if (!up) throw new Error('e2e server did not start');

const api = await request.newContext({
  baseURL: origin,
  ignoreHTTPSErrors: true,
  extraHTTPHeaders: {
    'X-Vision-Request': '1',
    Origin: origin,
    'CF-Connecting-IP': '10.251.251.9',
  },
});
const since = Date.now();
const asked = await api.post('/api/auth/otp/request', { data: { email: 'admin@mantu.com' } });
if (asked.status() !== 202) throw new Error('otp ' + asked.status() + ' ' + (await asked.text()));
let code = '';
for (let i = 0; i < 20 && !code; i++) {
  const mail = await api.get(
    `/api/dev/outbox?to=${encodeURIComponent('admin@mantu.com')}&since=${since}`,
  );
  const rows = await mail.json();
  const hit = rows.find((row) => /^(\d{6})$/m.test(row.text));
  code = hit ? /^(\d{6})$/m.exec(hit.text)[1] : '';
  if (!code) await new Promise((r) => setTimeout(r, 300));
}
if (!code) throw new Error('no sign-in code');
const verified = await api.post('/api/auth/otp/verify', {
  data: { email: 'admin@mantu.com', code },
});
if (!verified.ok()) throw new Error('verify ' + (await verified.text()));
const state = await api.storageState();

const browser = await chromium.launch();
const context = await browser.newContext({ ignoreHTTPSErrors: true, storageState: state });
const page = await context.newPage();
await page.goto(origin + '/admin/upload');
await page.locator('input[type=file]').setInputFiles(clip);
const card = page.getByRole('listitem').filter({ hasText: 'odd-854x480.mp4' });
await card.getByText('Uploaded', { exact: true }).waitFor({ timeout: 60_000 });
const uploadShot = join(outDir, 'pr13-upload.png');
await page.screenshot({ path: uploadShot, fullPage: true });

const player = await context.newPage();
await player.goto(`http://127.0.0.1:${hlsPort}/player.html`);
await player.waitForFunction(
  "() => { const video = document.querySelector('video'); return video instanceof HTMLVideoElement && video.currentTime > 0.4; }",
  null,
  { timeout: 20_000 },
);
const playShot = join(outDir, 'pr13-playback.png');
await player.screenshot({ path: playShot });
console.log('QA_SCREENSHOTS', uploadShot, playShot);
await browser.close();
await api.dispose();
hlsServer.close();
server.kill('SIGTERM');
console.log('QA: PASS');
