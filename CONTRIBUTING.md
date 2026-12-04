# Contributing to Vision

Welcome. This page gets you from a fresh clone to a merged pull request. For what Vision is and how it fits together, read the [README](README.md) and [docs/architecture.md](docs/architecture.md) first.

## Set up

You need Node 22, npm, and (for the media service) [uv](https://docs.astral.sh/uv/) with Python 3.12 and ffmpeg.

```bash
git clone https://github.com/mysticalsin/vision.git
cd vision
npm install
```

Create the local secrets file (git-ignored) and the local database, build the web app, then start:

```bash
cd apps/api
{ for n in OTP_PEPPER SESSION_PEPPER PLAYBACK_SECRET MEDIA_SECRET MEDIA_TOKEN_SECRET SHARE_LINK_KEY MCP_CREDENTIAL_KEY; do echo "$n=$(openssl rand -base64 48)"; done; echo "BOOTSTRAP_ADMIN_EMAIL=you@mantu.com"; } > .dev.vars.dev
npx wrangler d1 migrations apply DB --local --env dev
cd ../..
npm run build
npm run dev
```

`npm run dev` runs `wrangler dev --env dev` on <http://localhost:8787> and serves the web app built into `apps/web/dist`, so run `npm run build` again after changing the web app. Use your own address instead of `you@mantu.com`.

Sign in: enter that address, then read the code from the dev outbox at <http://localhost:8787/api/dev/outbox?to=you@mantu.com>. The first sign-in with `BOOTSTRAP_ADMIN_EMAIL` creates the admin.

Use Chrome or Firefox for local development. The session cookie is `Secure`, and Safari refuses it from a plain `http` origin. The end-to-end suite runs over https for that reason.

`vite dev` in `apps/web` injects inline style elements for the dev server. Production responses stay on `style-src 'self'` and do not allow those elements. Do not add `'unsafe-inline'` to `style-src` so the dev server and production look the same. `style-src-attr` is a separate directive.

No Cloudflare account is needed: local development uses fake AI and media providers and an in-database email outbox. The npm cache is kept in `.cache/npm` inside the repository (see `.npmrc`). It is git-ignored.

Other commands: `npm run build` (production build of the web app), `npm run format` (prettier).

## Branches and pull requests

- **Never push to `main`.** Branch protection is not available on this GitHub plan, so this is a convention. Everything reaches `main` through a pull request.
- Name the branch after the kind of change: `feat/<short-name>`, `fix/<short-name>`, `docs/<short-name>`. Use `security/<short-name>` for hardening and `test/<short-name>` for tests only.
- Keep a pull request to one change. Fill in the [pull request template](.github/pull_request_template.md), with screenshots for any UI change (use fictional data).
- Ask for a review. Squash or rebase as you prefer, but keep `main` readable.

### Commit style

Short, plain English, in the form the history already uses: a type, an optional scope, a colon, then what changed.

```
feat(web): per-video views and plays on the admin video page
fix: purge abandoned uploads and their R2 parts after 7 days
docs: runbook for Access sign-out and native playback grants
security: fix round 1 (audit before session, PUT-only upload exemption)
test: B2.n2 comment lists all four measured runs
```

Types in use: `feat`, `fix`, `docs`, `security`, `test`, `chore`. Scopes in use: `web`, `api`, `auth`. Add a body when the reason is not obvious from the title.

## Checks before you open the pull request

Run these from the repository root. CI runs the first three on every pull request (`.github/workflows/ci.yml`), and `uv run pytest` for the media service.

```bash
npm run typecheck   # tsc in every workspace, plus the e2e, security and showcase projects
npm run lint        # eslint
npm test            # unit and integration tests in every workspace
npm run format:check   # prettier, for files you touched
```

If you changed the UI, or anything a browser test can see, also run the end-to-end suite:

```bash
npx playwright install chromium webkit   # once
# The preflight checks that system GStreamer can decode H.264/AAC (avc1.640016, mp4a.40.2)
# through any plugin. It does not skip tests. The install commands below are a known-good way to get that.
npx playwright install-deps webkit
sudo apt-get install -y gstreamer1.0-libav gstreamer1.0-plugins-good gstreamer1.0-plugins-bad
npm run e2e                              # Chromium and WebKit, each with its own local server and database
npm run e2e:ci                           # the same, with the codec preflight, no retries, two workers
```

The full-app headed pass is a separate suite (`e2e/full-app`). It signs in through the local outbox and drives admin, manager, and member. It expects 12 passes and 2 known failures (E2E-1 member `/screenings`, E2E-2 the bids page). Those two stay marked with `test.fail()` until the product matches the assertion; a fix that leaves the mark in place fails the run.

```bash
npm run e2e:full                         # headed Chromium, then headed WebKit, fresh database each
# Linux without a display: xvfb-run -a npm run e2e:full
```

About 8 minutes once the SPA is built. The first run also builds it. On a Mac, WebKit uses the system frameworks. On Linux, install the WebKit libraries and GStreamer plugins above or playback fails.

CI does not run the e2e suite: it needs wrangler and two browsers, which is too heavy for every push. That makes your local run the gate. Do not skip it for UI work.

If you changed `services/media` (needs uv, Python 3.12 and ffmpeg):

```bash
cd services/media
uv sync
uv run pytest
```

Building the image needs Docker: `docker build --platform linux/amd64 -t vision-media services/media`.

If you changed anything about sign-in, sessions, sharing, playback grants, storage keys or headers, also run the attack tests (about 10 minutes, against a throwaway local server):

```bash
npm run security:attack            # attack tests
npm run security:semgrep           # Semgrep registry packs and project rules (needs network)
scripts/security/zap-baseline.sh   # OWASP ZAP baseline scan (needs Docker)
```

Results and the penetration test report are in [docs/security](docs/security/pentest-report.md).

## Secrets

Never commit a secret, a token, a real customer name or real personal data. That includes test data, screenshots and logs.

- **Local development:** `apps/api/.dev.vars.dev`. Copy `apps/api/.dev.vars.example` to that path, then fill every secret with at least 32 characters (for example `openssl rand -base64 48` per line). Set `BOOTSTRAP_ADMIN_EMAIL` to the address you will sign in with. Every `.dev.vars*` file is git-ignored; the example lists the names only. PR #42 adds the same steps to the README Getting started section.
- **End-to-end tests:** `apps/api/.dev.vars.e2e`, written with random values the first time the e2e server starts. Also git-ignored.
- **Production:** Cloudflare Worker secrets, set with `wrangler secret put`. They never appear in `wrangler.jsonc`. See [docs/deploy-cloudflare.md](docs/deploy-cloudflare.md).

If you commit a secret by mistake, tell the owner straight away so it can be rotated. Removing it in a later commit does not remove it from history.

## Regenerating the pictures

Everything the README shows lives in `docs/readme/`.

- **Screenshots and the viewer GIF:** `npm run showcase` starts a throwaway local server (the same one the e2e suite uses), fills it with a fictional demo library, and writes `docs/readme/*.jpg` (each under 300 KB) and `viewer-room.gif`. It needs Chromium (`npx playwright install chromium`) and ffmpeg, builds the web app first, takes a few minutes, and never touches Cloudflare. `SHOWCASE_ONLY=library-light,search npm run showcase` captures only those shots. The seed data lives in `scripts/showcase/content.ts`; keep every company and person fictional.
- **Banner and diagrams:** `docs/readme/src/` holds the sources (`banner.html`, `architecture.svg`, `pipeline.svg`, `security-model.svg`). Run `node --import tsx scripts/showcase/render-art.ts` to render them to PNG next to the screenshots.
- **Explainer video:** `docs/readme/vision-by-mantu.mp4` with its `.srt`, and the 10-second teaser GIF cut from it.

Run `npm run showcase` when a UI change alters what a README picture shows, and commit the new images with the change.

## Deploys

Only Tony and the other admins deploy. Contributors do not run `npm run deploy`, `wrangler deploy` or remote migrations, and do not need a Cloudflare login. Merge to `main` through a pull request, and an admin deploys when it is ready. How a deploy works, how to roll back and what it costs are in [docs/deploy-cloudflare.md](docs/deploy-cloudflare.md); incidents and secret rotation are in [docs/runbook.md](docs/runbook.md).

## Reporting a security problem

Do not open an issue. Follow [SECURITY.md](SECURITY.md).
