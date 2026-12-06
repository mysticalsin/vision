# Architecture

Vision is a ports-and-adapters monorepo. Domain logic sits in `packages/core` and imports nothing from a platform. Adapters touch Cloudflare. Move platform, swap adapters.

Design authority: [`specs/2026-10-31-vision-design.md`](specs/2026-10-31-vision-design.md). Where this page and the code disagree, the code wins. Tell us.

## Overview

```mermaid
flowchart LR
  subgraph Clients
    Staff[Staff browser]
    Viewer[Customer browser]
  end

  subgraph CF[Cloudflare account, one Worker called vision]
    W["Worker (src/worker.ts)<br/>Hono API + SPA via ASSETS<br/>Cron 03:00 UTC"]
    WF["Workflow<br/>ProcessVideoWorkflow"]
    DO["Container DO<br/>VisionMedia"]
    MC["Media container<br/>Python, ffmpeg, OCR"]
  end

  D1[("D1 (eu)<br/>SQLite + FTS5")]
  R2[("R2 (eu)<br/>sources, HLS, frames")]
  VEC[("Vectorize<br/>vision-chunks, 1024-d cosine")]
  AI["Workers AI<br/>Whisper, Kimi, bge-m3"]
  MAIL["Cloudflare Email Service<br/>(needs a domain)"]

  Staff -->|HTTPS, session cookie| W
  Viewer -->|HTTPS, share token + email code| W
  W --> D1
  W --> R2
  W --> VEC
  W --> MAIL
  W -->|start| WF
  WF --> D1
  WF --> VEC
  WF --> AI
  WF -->|start, status| DO
  DO --> MC
  MC -->|"/internal/storage/* with scoped token"| W
```

One Worker does everything the browser sees: API routes under `/api/*`, the React SPA from static assets, and `/internal/storage/*` for the media container. The Worker runs first for every path, so static files get the same security headers as API responses.

| Piece | What it is | Where |
|---|---|---|
| Worker | Hono app, scheduled handler, exports the workflow and container classes | `apps/api/src/worker.ts`, `apps/api/src/app.ts` |
| SPA | React, Vite, Tailwind, Radix, hls.js | `apps/web` |
| Core | Pipeline, detection, OTP, sessions, grants, shares, retention, ports | `packages/core` |
| DB | Drizzle schema, repositories, migrations | `packages/db` |
| Cloudflare adapters | R2, Vectorize, Workers AI, Workflows, Containers, mailers | `packages/cf` |
| Media service | FastAPI app: probe, HLS transcode, audio chunks, keyframes, OCR | `services/media` |

## Ports and adapters

Ports live in `packages/core/src/ports.ts`. The Worker builds them in `apps/api/src/worker.ts`. `apps/api/src/deps.ts` lists everything the API needs (`AppDeps`).

| Port | Cloudflare adapter (today) | Azure counterpart (later) |
|---|---|---|
| `Db` (Drizzle, repositories in `packages/db`) | D1, `eu` jurisdiction, FTS5 for keywords | Azure Database for PostgreSQL, Postgres full-text |
| `Storage` | `R2Storage` over the `BUCKET` binding (`eu` jurisdiction) | Blob Storage (EU) |
| `SearchIndex` | `VectorizeSearchIndex` (`VECTORS`); `MemorySearchIndex` in dev and e2e | pgvector, or Azure AI Search |
| `MediaJobs` | `ContainerMediaJobs` over the `MEDIA` Durable Object; `FakeMediaJobs` in dev and e2e | Container Apps Jobs |
| `Workflow` | `CloudflareWorkflow` (`PROCESS_VIDEO`) running `ProcessVideoWorkflowBase` | Durable Functions or Service Bus |
| `Ai` | `WorkersAi` (`AI`); `FakeAi` in dev and e2e | Azure OpenAI, EU Data Zone |
| `Mailer` | `CloudflareEmailMailer` (not yet wired, see [custom-domain-and-email.md](custom-domain-and-email.md)); `DevOutboxMailer`; `DisabledMailer` | Azure Communication Services Email |
| `RateLimiter` | D1-backed fixed-window counters | Postgres-backed counters |
| `OtpStore`, `SessionStore`, `PipelineStore`, `RetentionStore` | D1 implementations in `packages/db` | Same interfaces over Postgres |
| `Clock` | `systemClock` | Same |
| Sign-in (`Identity`) | Email one-time code | Email code plus Entra ID OIDC (designed, see [entra-id.md](entra-id.md)) |

Two things to know:

- `Identity` is a design boundary, not a TypeScript interface yet. Email OTP is implemented in `apps/api/src/routes/auth.ts`. The OIDC adapter is not implemented.
- The Node entry (`apps/api/src/node.ts`) compiles and validates config, then stops with a clear error until the Node adapters exist.

### Environments

`MAILER`, `AI_PROVIDER` and `MEDIA_PROVIDER` choose adapters at start-up (`apps/api/src/config.ts`).

| Environment (`ENVIRONMENT`) | AI | Media | Mailer | Notes |
|---|---|---|---|---|
| `production` | `workers-ai` | `container` | `disabled` or `cloudflare` | `fake` providers and `dev-outbox` are refused at start-up. `APP_ORIGIN` must be https. |
| `development` (`wrangler dev --env dev`) | `fake` | `fake` | `dev-outbox` | Local simulations. Codes are read at `/api/dev/outbox`. |
| `e2e` (`--env e2e`) | `fake` | `fake` | `dev-outbox` | Playback grants last 10 s so refresh is exercised constantly. |

The dev routes are only mounted outside production.

## Request flows

### 1. Upload, pipeline, review, publish

```mermaid
sequenceDiagram
  autonumber
  participant A as Admin browser
  participant W as Worker
  participant R as R2
  participant F as Workflow
  participant M as Media container
  participant AI as Workers AI
  participant D as D1 and Vectorize

  A->>W: POST /api/admin/uploads (size, type)
  loop each part, 50 MiB
    A->>W: PUT /api/admin/uploads/:id/parts/:n
    W->>R: multipart part
  end
  A->>W: POST /api/admin/uploads/:id/complete
  W->>R: complete multipart
  W->>F: start(versionId)
  F->>M: media-start (job id = version id, scoped token)
  M->>W: GET source, PUT outputs (/internal/storage/*)
  W->>R: read and write
  M-->>F: status: running, then done (analysis/media.json last)
  F->>AI: transcribe 16 kHz audio chunks
  F->>AI: analyse transcript, screen text, keyframes
  F->>D: store analysis, detections, chunks, vectors
  F->>D: version needs_review, notify admins
  A->>W: review detections, edit metadata
  A->>W: POST /api/admin/videos/:id/publish
  W->>D: published version becomes the live one
```

Facts behind the diagram:

- Uploads go through the Worker's R2 binding in 50 MiB parts, up to 10 GiB per file. No S3 credentials exist. Re-sending a part replaces it; a part needs a `Content-Length`.
- Workflow steps (`packages/core/src/pipeline.ts`): `mark-processing`, `media-start`, optional `media-restart`, `load-media`, `analyze`, `detect`, `index`, `ready`. Every step is idempotent. Cloudflare retries a step 3 times (10 s, 20 s, 40 s) and fails a step after 15 minutes. A failure marks the version `failed` and notifies admins.
- The container holds no R2 credentials. It reads and writes through `/internal/storage/*` with a token scoped to one job (see Security).
- Container phases checkpoint into storage, so a restarted container skips finished phases. Each job runs in its own container instance. An instance sleeps after 15 minutes idle.
- OCR models are baked into the image. Nothing downloads at runtime.
- Customer detection fails closed. Any hit, or any uncertainty, blocks publishing into Anonymised until an admin resolves each detection. Detections on the published version are locked; correct a mistake by uploading a new version.
- Only the published version plays. A replacement goes through processing and review first.

### 2. Screening, viewer verification, signed HLS playback, tracking

```mermaid
sequenceDiagram
  autonumber
  participant S as Staff member
  participant W as Worker
  participant V as Viewer browser
  participant R as R2

  S->>W: POST /api/shares (videos, recipients, expiry)
  W->>W: 128-bit token, SHA-256 stored, AES-GCM copy sealed
  W-->>V: invitation email with /s/<token>
  V->>W: GET /api/public/s/:token (landing, no session)
  V->>W: POST .../otp/request (email)
  W-->>V: 6-digit code by email
  V->>W: POST .../otp/verify (email, code)
  W-->>V: viewer session cookie, scoped to that share
  V->>W: POST .../videos/:id/playback-grant
  W-->>V: signed grant (default 5 min)
  V->>W: GET /api/play/:grant/master.m3u8
  W->>R: read manifest
  W-->>V: manifest rewritten, segment URLs carry the grant
  V->>W: GET /api/play/:grant/720p/seg_00001.ts
  W->>R: stream segment (same subject check as the manifest, plus story rights)
  loop every 10 s while playing
    V->>W: POST .../events (open, play, progress, complete)
  end
```

Facts behind the diagram:

- The landing call and code requests need only the token. A link that is unknown, revoked or expired answers the same way, so a token reveals nothing about its screening.
- A new email that verifies on a link and was not on the invite list is recorded as a **forward**. The creator gets an email notification.
- Manifests and segments re-check the database on every fetch through `decideAccess`: share still live, video still in it, published version unchanged, viewer or user still valid. A revoked share, a disabled account or a lost admin role stops the next request, including a byte range of a segment. Buyer manifests and buyer segments also re-check `buyerShareStillOpen` (the same verdict as the screening page, returning 404 when revoked, expired, stale, internal, named-client-only, or not permitted on a link), caching only the rights gate setting for one grant lifetime. Staff/landing segments also re-check revoked/expired story rights.
- Safari's native HLS cannot refresh a grant. Those players get a grant lasting the video's length plus 30 minutes, and never more than 4 hours. That longer lifetime does not skip either check.
- A screening poster is private and not stored (`private, no-store`). After a rights block the image is not returned, and a cache cannot keep serving the earlier image. The staff library poster is a different response and stays privately cached for five minutes.
- Tracking is client-reported. The server clamps each event (at most 15 s of watch time per event, 120 events per minute per session, completion only past 90%), but cannot prove playback. Numbers are indicative, not evidence.
- The moving watermark with the viewer's email is on by default and can be switched off per screening.

### Staff and viewer sign-in

Two providers, chosen by `AUTH_PROVIDER` (`apps/api/src/config.ts`):

- `otp` (default): Vision emails a 6-digit code. `POST /api/auth/otp/request` always answers 202. If the address is allowed (an allowed domain, or `BOOTSTRAP_ADMIN_EMAIL`) and not disabled, a code is emailed. `POST /api/auth/otp/verify` creates the user on first sign-in (role `member`, or `admin` for the bootstrap address) and starts a session. Needs a working mailer, so a domain.
- `cloudflare-access` (production today, no domain needed): Cloudflare Access One-time PIN emails and checks the code on two small Access applications (`auth/staff`, `auth/s/*`). Access then returns the browser to `GET /auth/staff` or `GET /auth/s/:token` with a signed token. Vision verifies it (RS256 against the team's `/cdn-cgi/access/certs`, the application's AUD tag, expiry), then applies its own rules (allowed domains, bootstrap admin, disabled users, invited or forwarded viewer) and starts its own session. Vision's own OTP endpoints answer 404. Config: `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD_STAFF`, `ACCESS_AUD_VIEWER`. Setup: [deploy-cloudflare.md](deploy-cloudflare.md#email-code-sign-in-with-cloudflare-access).

In both cases sessions are Vision's. The first admin, or anyone locked out, can use a one-off admin link: see [runbook.md](runbook.md#admin-sign-in-link).

### Document shares

A signed-in person with the shares section uploads any file up to 3 GiB. Known document, image, and archive extensions in `packages/core/src/documents.ts` are served as that canonical type. Every other extension, including disk images and executables, is served as `application/octet-stream`. The type always comes from the extension, not the browser. The bytes use the same multipart path as video: 8 MiB parts, direct to R2 when `R2_ACCESS_KEY_ID` is set, otherwise one part at a time through the Worker. The object key is `documents/<id>/original/<safe name>` in the existing `BUCKET`. No new binding.

The link is `/files/<token>`. `access_mode` is the screening pair from migration `0029`: `public` downloads with the token alone, `email` uses the same code check (`issueOtp` / `verifyOtp`, or Cloudflare Access on `/auth/s/d/:token`, which sits under the existing `auth/s/*` policy). The owner flips the mode with `PATCH /api/documents/:id`. Email confirmation is stored in `document_viewers`, not in the screening `viewers` table, so a document session cannot open a screening. Migration `0030_document_shares`.

### Daily retention

The cron trigger (`0 3 * * *`, UTC) runs `runRetention` from `packages/core/src/retention.ts`. Exact rules: [gdpr/retention.md](gdpr/retention.md).

## Security model

Summary only. The penetration test report is [security/pentest-report.md](security/pentest-report.md); the ASVS L2 walk-through is [security/asvs-checklist.md](security/asvs-checklist.md). Re-run the checks with `npm run security:attack`, `npm run security:semgrep` and `scripts/security/zap-baseline.sh`.

| Control | How it works | Code |
|---|---|---|
| Staff OTP (`AUTH_PROVIDER=otp`) | 6 digits, uniform. Valid 10 minutes, 5 attempts. Stored as HMAC under `OTP_PEPPER`. Constant-time compare. A new code replaces the old one. | `core/src/otp.ts` |
| OTP rate limits | Requests: 5 per 15 min per email, 20 per 15 min per network (IPv4 /24, IPv6 /48). Verify: 50 per 15 min per network. Viewer invites also capped at 200 sends per screening per hour. Counters live in D1. | `core/src/rate-limit.ts` |
| Authenticated cost limits | Connection tests, knowledge uploads and playback-grant mints: 60 per minute per person (a viewer grant is per viewer). Privacy export and erase: 30 per hour per person. Same windows as search and screening creation, on separate keys. Over the limit: 429 `rate_limited` with `Retry-After`. | `core/src/rate-limit.ts` |
| No enumeration | Same 202 and same "Invalid or expired code" whatever the reason. Limits count every address. | `routes/auth.ts` |
| Staff sessions | Server-side rows. Cookie `__Host-vision_session`: `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`. Only an HMAC of the id is stored (`SESSION_PEPPER`). Rotated on sign-in. Idle timeout 8 hours, absolute 7 days. The user row is read on every request, so a role change or a disabled account takes effect at once. | `core/src/sessions.ts`, `middleware/session.ts` |
| Viewer sessions | Cookie `__Host-vision_viewer` holds up to 5 session tokens (one per screening). Each lasts until the screening expires or 7 days, whichever is first. A session only works for its own share. | `core/src/viewer.ts` |
| Authorisation | Deny by default. `/api/admin/*` requires the admin role before any handler runs. Queries are scoped to what the caller may see. | `middleware/auth.ts`, `core/src/authz.ts` |
| CSRF | Every non-safe `/api/*` request needs `X-Vision-Request: 1` and an `Origin` equal to the request's own origin, on top of `SameSite=Lax`. The check runs before routing. | `middleware/csrf.ts` |
| Request size and TLS | JSON bodies over 64 KiB are refused with 413 before parsing (`/api/*`; upload parts and internal storage have their own limits). In production the Worker redirects plain-http reads to https and refuses plain-http writes. API answers default to `Cache-Control: no-store`. | `app.ts`, `https.ts`, `middleware/security-headers.ts` |
| CSP and headers | `default-src 'self'`, `script-src 'self'` (no inline script, no JavaScript eval), `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'none'`. The knowledge page and the Tesseract worker add `'wasm-unsafe-eval'` so that core can compile. Public share pages do not. Also HSTS (2 years), `X-Content-Type-Options`, `X-Frame-Options: DENY`, COOP, Permissions-Policy. Two other relaxations the UI stack needs: `style-src-attr 'unsafe-inline'` and `worker-src 'self' blob:`. | `middleware/security-headers.ts` |
| Referrer | `no-referrer` on `/s/*`, `/files/*`, `/api/public/*` and `/assets/*`, so share tokens never leak. | `paths.ts` |
| Share tokens | 128-bit random. Only the SHA-256 is used for lookup. A second copy is sealed with AES-GCM under a key derived from `SHARE_LINK_KEY`, so the creator can copy the link again (`GET /api/shares/:id/link`, audited as `share.link_view`). | `core/src/shares.ts` |
| Playback grants | `base64url(claims).HMAC-SHA256`, key `PLAYBACK_SECRET`. Claims: subject, video, version, share, expiry. Default 300 s (`PLAYBACK_GRANT_TTL_SECONDS`, 30 to 3600 s outside e2e). No storage URL is ever exposed. | `core/src/playback-grant.ts` |
| Media tokens | Worker mints one per job, signed with `MEDIA_TOKEN_SECRET`, valid 6 hours. Scope: read the job's source, read and write under the job's output prefix. The container authenticates to the Worker with that token and never sees the signing key. The Worker authenticates to the container with `X-Media-Secret` (`MEDIA_SECRET`). Keys are checked for traversal (`..`, `//`, backslash, control characters). | `core/src/media-token.ts`, `routes/internal-storage.ts` |
| Admin sign-in link | 256-bit token, SHA-256 stored in `otp_challenges` (purpose `admin_link`), 15 minutes, single use, admin accounts only. | `core/src/admin-link.ts`, `apps/api/scripts` |
| Input | zod on every endpoint. Uploads verified by ffprobe in the container. Size caps: 10 GiB per upload, 50 MiB per part, 100 MiB per container write. | `validate.ts` |
| Audit | Every admin and sharing action writes `audit_log`. Privacy requests log a hash of the address, never the address. | `core/src/audit.ts` |
| Secrets | Cloudflare Worker secrets only. Never in the repo or `wrangler.jsonc`. | [deploy-cloudflare.md](deploy-cloudflare.md) |

Honest limits: screen recording cannot be prevented (the watermark makes leaks traceable), and playback revocation lags by up to one grant lifetime. See [runbook.md](runbook.md#known-limitations).

## Data model

Migrations are in `packages/db/migrations` (`0001_init.sql`, `0002_fts.sql`, `0003_seed_defaults.sql`, `0004_share_link.sql`). Main groups:

- People and sign-in: `users`, `allowed_domains`, `sessions`, `otp_challenges`, `rate_limits`.
- Library: `videos`, `video_versions`, `video_analysis`, `detections`, `taxonomy_terms`, `customers`, `ignored_orgs`, `video_customers`, `video_use_cases`, `source_files`, `uploads`.
- Search: `search_chunks` with the FTS5 table `search_fts`, plus vectors in Vectorize.
- Sharing and tracking: `shares`, `share_items`, `share_recipients`, `viewers`, `viewer_sessions`, `view_events`, `view_stats`.
- Documents: `documents`, `document_shares`, `document_viewers`, `document_viewer_sessions`, `document_otp_challenges` (migration `0030`).
- Platform: `notifications`, `audit_log`, `settings`, `dev_outbox`.

All SQL sits behind repositories in `packages/db`. That keeps the later Postgres move contained: see [deploy-azure.md](deploy-azure.md).
