<p align="center"><img src="docs/readme/banner.png" alt="Vision, Mantu's secure library for customer videos" width="100%"></p>

<p align="center">
  <b>Mantu's private library for finished customer videos.</b><br>
  Staff find the right story in seconds. Anyone can send it to a customer as a branded screening link: email code for every viewer, no download, a moving watermark, and a record of who watched.
</p>

<p align="center">
  <img alt="status" src="https://img.shields.io/badge/status-live-2ea043">
  <img alt="sign-in" src="https://img.shields.io/badge/sign--in-Cloudflare%20Access-6600AE">
  <img alt="tests" src="https://img.shields.io/badge/tests-2064%20passing-2ea043">
  <img alt="security" src="https://img.shields.io/badge/security-pentested-6600AE">
  <img alt="data" src="https://img.shields.io/badge/data-EU-6600AE">
</p>

<p align="center">
  <a href="docs/readme/vision-by-mantu.mp4"><b>Watch the explainer (90 s)</b></a> &nbsp;·&nbsp;
  <a href="docs/readme/vision-teaser.gif">10-second teaser</a> &nbsp;·&nbsp;
  <a href="https://vision.tony-walteur.workers.dev"><b>Open Vision</b></a> (sign-in required)
</p>

---

## Vision in action

<p align="center"><img src="docs/readme/viewer-room.gif" alt="A customer opens a screening link, enters the code sent to their email, and watches with their address moving over the picture" width="760"></p>

One real flow. An admin uploads "How Northwind Freight cut invoice matching from days to minutes", reviews the one customer name Vision found in it, and publishes. A member searches for it, adds it and a cloud migration story to a reel, and creates a screening for two people at the customer, confirming that the stories may name Northwind. The customer opens the link, gets a six-digit code at their own address, and watches with that address floating over the picture. The sender then sees the opens, the watch time per video, and that one colleague received the link forwarded.

## How it works, in seven steps

|       | Step                 | What happens                                                                                                                                                                                                      |
| ----- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | **Upload**           | An admin drops a finished video (up to 10 GiB). It goes to storage in 50 MiB parts through the Worker.                                                                                                            |
| **2** | **AI understanding** | A media container makes HLS renditions, keyframes and audio chunks and reads on-screen text. Whisper transcribes, a language model writes the summary and chapters, and embeddings make it searchable by meaning. |
| **3** | **Review**           | Every organisation name found in the speech or on screen needs an admin decision: confirm it as a customer or dismiss it. Doubt blocks publishing to Anonymised.                                                  |
| **4** | **Publish**          | The reviewed version goes live in Customers or Anonymised. Only the published version plays.                                                                                                                      |
| **5** | **Share**            | A member picks videos, recipients and expiry. Vision gives one link. A video that names a customer asks the sender to confirm first.                                                                              |
| **6** | **Watch**            | Each viewer confirms their email with a code. Playback uses short-lived signed grants, there is no download, and the viewer's address moves over the picture.                                                     |
| **7** | **Track and expire** | Opens, plays, watch time, completion and forwards appear on the screening. It expires on its date or when the sender revokes it. A daily job purges old data.                                                     |

<table>
  <tr>
    <td width="50%"><img src="docs/readme/admin-videos.jpg" alt="Admin video list with states"><br><sub><b>1 · Upload</b>: every video and its state, from processing to published</sub></td>
    <td width="50%"><img src="docs/readme/video-page.jpg" alt="Video page with transcript, summary and chapters"><br><sub><b>2 · AI understanding</b>: transcript, summary and chapters written for the video</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/review-detections.jpg" alt="Review screen with a detected customer name"><br><sub><b>3 · Review</b>: a detected name waits for a decision before publishing</sub></td>
    <td><img src="docs/readme/library-light.jpg" alt="The library with a featured video and rails by service line"><br><sub><b>4 · Publish</b>: the video joins the library, with its own poster</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/share-builder.jpg" alt="Share builder with videos, recipients, message and expiry"><br><sub><b>5 · Share</b>: videos, recipients, expiry and watermark, one link</sub></td>
    <td><img src="docs/readme/viewer-room.jpg" alt="Screening room with the viewer's email as a watermark"><br><sub><b>6 · Watch</b>: the room, with the viewer's address over the picture</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/screening-detail.jpg" alt="Screening detail with opens, plays, watch time and viewers"><br><sub><b>7 · Track</b>: opens, plays, watch time and forwards per viewer</sub></td>
    <td align="center"><img src="docs/readme/mobile-viewer-room.jpg" alt="Screening room on a phone" width="230"><br><sub>Works on a phone too</sub></td>
  </tr>
</table>

All screenshots are from the app with fictional demo data (Northwind Freight, Helios Energy, Atlas Retail Bank, Verdant Foods).

<details>
<summary><b>More screens</b>: dark theme, search, customers, named-customer alert, admin pages</summary>
<br>
<table>
  <tr>
    <td width="50%"><img src="docs/readme/library-dark.jpg" alt="The library in dark theme"><br><sub>The library in dark theme</sub></td>
    <td width="50%"><img src="docs/readme/search.jpg" alt="Search results with highlighted words"><br><sub>Search by what is said, shown or written</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/named-customer-alert.jpg" alt="Dialog asking the sender to confirm customers may be shown"><br><sub>Named-customer alert before a screening is created</sub></td>
    <td><img src="docs/readme/customer-page.jpg" alt="A customer page with its videos"><br><sub>One customer, all their videos</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/viewer-landing.jpg" alt="Viewer landing page"><br><sub>Viewer landing: who shared what, and until when</sub></td>
    <td><img src="docs/readme/viewer-verify-code.jpg" alt="Viewer entering the email code"><br><sub>Viewer email code</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/admin-dashboard.jpg" alt="Admin dashboard"><br><sub>Admin dashboard</sub></td>
    <td><img src="docs/readme/analytics.jpg" alt="Analytics"><br><sub>Analytics across all screenings</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/audit-log.jpg" alt="Audit log"><br><sub>Audit log</sub></td>
    <td><img src="docs/readme/admin-settings.jpg" alt="Settings with customers and aliases"><br><sub>Settings: customers and their aliases</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/admin-users.jpg" alt="Users and roles"><br><sub>Users and roles</sub></td>
    <td><img src="docs/readme/admin-all-screenings.jpg" alt="All screenings with revoke"><br><sub>All screenings, with revoke</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/screenings-list.jpg" alt="My screenings"><br><sub>My screenings</sub></td>
    <td align="center"><img src="docs/readme/mobile-library.jpg" alt="The library on a phone" width="230"><br><sub>The library on a phone</sub></td>
  </tr>
</table>
</details>

## One screening, end to end

```mermaid
sequenceDiagram
    autonumber
    participant S as Sender (staff)
    participant W as Worker
    participant A as Cloudflare Access
    participant V as Viewer (browser)
    participant R as R2 storage

    S->>W: create screening (videos, recipients, expiry)
    W-->>S: link /s/token
    Note over W: 128-bit token, only its hash is stored.<br/>A sealed copy lets the sender copy the link again.
    S-->>V: invitation (email when a mailer is on, otherwise the sender copies the link)
    V->>W: open /s/token (landing page, no session)
    V->>A: email code (one-time PIN)
    A-->>W: signed token back to /auth/s/token
    Note over W: verify the token, invited or forwarded address, start a viewer session.<br/>A new address that was not invited is recorded as a forward.
    V->>W: ask for a playback grant
    W-->>V: signed grant (5 minutes by default)
    V->>W: GET master.m3u8 with the grant
    W->>R: read manifest
    Note over W: share, video, published version and viewer are re-checked on every manifest
    W-->>V: manifest rewritten so segment URLs carry the grant
    V->>W: GET segments (signature and expiry only)
    Note over V: the viewer's email moves over the picture
    loop every 10 s while playing
        V->>W: events: open, play, progress, complete
    end
    S->>W: revoke, or the expiry passes
    W-->>V: next manifest refused, playback ends when its grant expires
    Note over W: daily 03:00 UTC: retention purge
```

Tracking is reported by the viewer's player, so the numbers are indicative, not evidence.

## Architecture

<p align="center"><img src="docs/readme/architecture.png" alt="Architecture: browsers, Cloudflare Access, one Worker, D1, R2, Vectorize, Workflows, a media container and Workers AI" width="100%"></p>

```mermaid
flowchart LR
    U([Staff or viewer<br/>browser]) -->|HTTPS| ACC[Cloudflare Access<br/>email one-time PIN]
    U -->|session cookie or share token| W
    ACC -->|signed token| W[Worker<br/>apps/api/src/worker.ts<br/>apps/api/src/app.ts]
    W --> RT[Routes<br/>apps/api/src/routes/*<br/>shares.ts · public-share.ts · playback.ts<br/>admin-review.ts · library.ts]
    RT --> MW[Middleware<br/>csrf.ts · session.ts · auth.ts<br/>security-headers.ts]
    RT --> CORE[Domain logic<br/>packages/core/src<br/>pipeline.ts · detection/ · shares.ts<br/>playback-grant.ts · retention.ts · audit.ts]
    CORE --> DB[(D1, eu<br/>packages/db<br/>migrations/*.sql)]
    CORE --> R2[(R2, eu<br/>packages/cf/src/storage/r2.ts)]
    CORE --> VEC[(Vectorize<br/>packages/cf/src/search)]
    CORE -->|start| WF[Workflow<br/>packages/cf/src/workflow<br/>process-video.ts]
    WF --> AI{{Workers AI<br/>packages/cf/src/ai<br/>Whisper · Kimi · bge-m3}}
    WF -->|start, status| MC[Media container<br/>services/media/vision_media<br/>ffmpeg · keyframes · OCR]
    MC -->|"/internal/storage/* with scoped token"| W
    W -.->|off today| MAIL[Email Service<br/>packages/cf/src/mailer]
```

**Rules that never bend:**

- Customer detection fails closed. Any hit, or any uncertainty, blocks publishing to Anonymised until an admin has decided each name. Detections on a live version are locked.
- Every viewer confirms their email with a code, on every screening. A link that is unknown, revoked or expired answers the same way.
- Playback uses signed grants that last 5 minutes by default. No storage URL is ever exposed, and manifests re-check the database each time.
- No download, and a moving watermark with the viewer's address (on by default; the sender can switch it off per screening).
- Roles are enforced on the server: `/api/admin/*` needs the admin role before any handler runs. Anything not allowed is denied.
- Data lives in the EU: D1 and R2 use the `eu` jurisdiction, and the media container is constrained to EU regions.
- A daily job at 03:00 UTC purges data past its retention period ([rules](docs/gdpr/retention.md)).
- Every admin and sharing action is written to the audit log. Privacy requests log a hash of the address, never the address.

<p align="center"><img src="docs/readme/security-model.png" alt="Nine security layers: sign-in, roles, viewer verification, signed playback grants, watermark, streaming only, CSP and CSRF, audit, retention" width="100%"></p>

The pipeline that turns an upload into a reviewed, searchable video:

<p align="center"><img src="docs/readme/pipeline.png" alt="AI pipeline: upload, media container, transcribe, analyse, detect names, index, admin review, publish" width="100%"></p>

## What's in this repository

| Folder                                                              | What it holds                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`apps/api/`](apps/api)                                             | The Worker: Hono app (`src/app.ts`), entry and Workflow exports (`src/worker.ts`), configuration (`src/config.ts`), routes for library, shares, public screenings, playback, uploads, review and admin (`src/routes/`), CSRF, sessions and security headers (`src/middleware/`), `wrangler.jsonc`, the admin sign-in link script. |
| [`apps/web/`](apps/web)                                             | The React app: library, video page, search, share builder and screening detail (`src/routes/`), the viewer screening room (`src/routes/viewer/`), the admin portal (`src/routes/admin/`).                                                                                                                                         |
| [`packages/core/`](packages/core)                                   | Domain logic with no platform imports: the processing pipeline (`pipeline.ts`), customer detection (`detection/`), OTP, sessions, shares, playback grants, tracking, retention, audit, authorisation and the ports (`ports.ts`).                                                                                                  |
| [`packages/db/`](packages/db)                                       | Drizzle schema, repositories and the D1 migrations (`migrations/`).                                                                                                                                                                                                                                                               |
| [`packages/cf/`](packages/cf)                                       | Cloudflare adapters: R2, Vectorize, Workers AI, Workflows, the media container, the Access token verifier, mailers.                                                                                                                                                                                                               |
| [`services/media/`](services/media)                                 | The Python media container: probe, HLS transcode, audio chunks, keyframes, OCR (`vision_media/`), with its own tests.                                                                                                                                                                                                             |
| [`e2e/`](e2e)                                                       | Playwright tests for Chromium and WebKit, each browser with its own server and database.                                                                                                                                                                                                                                          |
| [`scripts/`](scripts)                                               | `e2e-server.mjs`, `provision.sh`, `security/` (attack tests, Semgrep, ZAP) and `showcase/` (the demo library and the pictures on this page).                                                                                                                                                                                      |
| [`docs/`](docs)                                                     | [Architecture](docs/architecture.md), [design spec](docs/specs/2026-10-31-vision-design.md), [deploy](docs/deploy-cloudflare.md), [runbook](docs/runbook.md), [security reports](docs/security/pentest-report.md), [GDPR documents](docs/gdpr/privacy-notice.md), and the images on this page (`readme/`).                        |
| [`.github/`](.github)                                               | CI workflow, pull request and issue templates.                                                                                                                                                                                                                                                                                    |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`SECURITY.md`](SECURITY.md) | How to set up and contribute, and how to report a vulnerability.                                                                                                                                                                                                                                                                  |

**Size:** about 33,000 lines of application code (TypeScript and Python) and 28,000 lines of tests. 1,602 unit and integration tests (api 651, web 252, core 450, cf 91, db 83, media 75) and 462 end-to-end tests.

## Status

|     | What                                                                                                                  | Evidence                                                                                              |
| --- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| ✅  | Live on Cloudflare behind Access email-code sign-in                                                                   | <https://vision.tony-walteur.workers.dev>, [deployment record](docs/deployment-record.md), 4 Nov 2026 |
| ✅  | Upload, container processing, Whisper transcript, summary, chapters, embeddings, review, HLS playback through a grant | [deployment record](docs/deployment-record.md), verification of 4 Nov 2026                            |
| ✅  | Full suite: 462 end-to-end tests (Chromium and WebKit) and 1,602 unit and integration tests pass                      | local runs, 4 Nov 2026                                                                                |
| ✅  | Penetration test: no critical or high finding; 14 findings fixed in code, each with a regression test                 | [pentest report](docs/security/pentest-report.md), 4 Nov 2026                                         |
| ⚠️  | Invitation emails are off until a custom domain exists (`MAILER=disabled`): the sender copies the link                | [custom domain and email](docs/custom-domain-and-email.md)                                            |
| ⚠️  | Residual R-25: code-request timing back to back differs by 1 to 2 ms. Accepted, bounded by a test                     | [pentest report, section 7](docs/security/pentest-report.md#7-residual-risks-and-accepted-risks)      |
| ✅  | Live security checks after the final deploy: 50 of 50 pass, plain HTTP redirected to HTTPS                            | `npm run security:attack -- --only=headers --live`, 4 Nov 2026                                        |
| ⏳  | Viewer sign-in smoke test on the live site, by Tony                                                                   | not done yet                                                                                          |
| ⏳  | Microsoft Entra ID sign-in and the Azure adapters: designed, not built                                                | [entra-id.md](docs/entra-id.md), [deploy-azure.md](docs/deploy-azure.md)                              |

## Run it

```bash
npm install
npm run build && npm run dev   # http://localhost:8787, fake AI and media, codes in the dev outbox
npm test                       # unit and integration tests, every workspace
npm run e2e                    # Chromium and WebKit. On Linux, install WebKit's codecs first (see CONTRIBUTING.md)
npm run deploy                 # admins only: builds the web app and deploys to Cloudflare
```

First-time setup (secrets file, local database, sign-in), security tests, the media service and how the pictures on this page are made: see [CONTRIBUTING.md](CONTRIBUTING.md). Deploying, rolling back and operating it: [docs/deploy-cloudflare.md](docs/deploy-cloudflare.md) and the [runbook](docs/runbook.md). Found a vulnerability? [SECURITY.md](SECURITY.md).

---

<sub>Private Mantu project, internal to Mantu Group. Proprietary. Screenshots use fictional demo data only; never put real customer names or personal data in this repository.</sub>
