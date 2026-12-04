---
title: Vision — Design
date: 2026-10-31
owner: Tony Walteur
status: draft (awaiting approval)
---

# Vision — Design

Vision is Mantu's private library for finished customer-facing videos (success stories, demos, offer showcases). Employees find the right video fast, admins keep the library clean, and anyone can send a Mantu-branded, secure, tracked screening link to a customer in under a minute.

## 1. Intent

**Why.** Mantu teams produce many polished customer videos and have nowhere to put them. They live in personal drives, get re-exported, get emailed as attachments, and nobody knows who saw what. Vision centralises the finished cuts (and, for admins, the raw footage), understands each video automatically, and makes external sharing secure and measurable.

**Success looks like.**
- An employee finds "the Data & AI success story about X" in seconds, by filter or by plain-language search.
- An employee sends one or several videos to a customer through one branded link, with expiry, and later sees exactly who opened it, who watched how much, and who it was forwarded to.
- No video that names a customer is ever shared by accident as if it were anonymised.
- The same codebase runs on Cloudflare today and on Azure later, without a rewrite.

**This phase.** A complete, polished, end-to-end MVP on Tony's Cloudflare account, used as the showcase. Enterprise-grade code, security and GDPR posture from day one. Not a throwaway prototype.

## 2. Goals, non-goals, anti-goals

**Goals**
1. Library of finished videos, organised by service line, offer, use case, language, owner and customer, with a **Customers** section (named, grouped by customer) and an **Anonymised** section.
2. Automatic video understanding on upload: transcript, on-screen text, summary, chapters, suggested metadata, and customer-name detection with evidence. Admins always have the last word.
3. Secure share links ("Screenings"): one or many videos per link, email verification for every viewer, no download, expiry 7 / 15 / 30 days / custom date / never, revocable, Mantu-branded page.
4. Full tracking: opens, plays, watch time and completion per viewer per video, forwards (new emails verifying on a link), shares per video.
5. Clear role split: Admin vs Member, enforced server-side.
6. Portable architecture (Cloudflare now, Azure later) and GDPR-compliant by design.
7. Security tested: automated scanning plus a manual penetration test with a written report.

**Non-goals (this phase)**
- Microsoft Entra ID sign-in (designed for and documented; switched on when Mantu IT registers the app).
- Azure deployment itself (adapters and runbook come in a later phase; see §10).
- A custom domain (documented; demo runs on `*.workers.dev`).
- Video editing, trimming, or generation inside Vision.
- Mobile apps. (The web app is fully responsive.)

**Anti-goals (failure even if it "works")**
- An anonymised video leaks a customer name because detection was trusted blindly.
- A share link can be guessed, replayed after expiry/revocation, or gives access to videos outside the share.
- A viewer can trivially download the original file from the player.
- Members can modify anything they shouldn't, even by calling the API directly.
- It looks like a generic SaaS template instead of Mantu.
- Personal data of customers (viewer emails, activity) is kept without purpose, notice or a way to delete it.

## 3. Users and roles (decided)

| Role | Who | Can |
|---|---|---|
| **Admin** | Tony and specific named people | Everything a Member can, plus: upload and replace videos, edit metadata, review AI suggestions, confirm named/anonymised, publish/archive/delete, manage raw footage (source files), manage taxonomy (service lines, offers, use cases, customers), manage users and roles, manage allowed sign-in domains, see and revoke **all** shares, see global analytics, audit log, privacy tools. |
| **Member** | Any Mantu employee who signs in (the "managers" presenting success stories) | Browse and watch published videos (both sections), search, create share links, see analytics for **their own** shares, revoke/extend their own shares. Cannot see raw footage, unpublished videos, or the admin portal. |
| **Viewer** (external) | Customers and anyone a link is forwarded to | Watch the videos in that one share after verifying their email. Nothing else. |

- First admin is bootstrapped from configuration (Tony's email). Admins promote/demote other users in the admin portal.
- The admin portal is a separate area (`/admin`) that Members never see in navigation; every admin API route checks the role server-side.

## 4. Sign-in (decided for this phase)

- **Staff:** email one-time code. The email domain must be in the admin-managed **allowed sign-in domains** list (seeded: `mantu.com`, `amaris.com`; editable). Same response whether or not the account exists (no enumeration).
- **Entra ID:** the auth layer is a port. An OIDC adapter for Microsoft Entra ID is specified and documented (`docs/entra-id.md`) so IT can register the app later and staff switch to Microsoft sign-in without data changes (users matched by email).
- **Viewers:** email one-time code per share. Verified viewer sessions last until the share expires or 7 days, whichever comes first, then they re-verify.
- **Email (Cloudflare only):** Cloudflare Email Sending, which requires a domain on Tony's Cloudflare account (Cloudflare Registrar, ~$10/year, bought by Tony). Until the domain exists, the deployed demo cannot send email; in local development emails go to a dev-only outbox page. Setup documented in `docs/custom-domain-and-email.md`.

## 5. Library and organisation (decided)

**Video record:** title, description, status, section (Customers vs Anonymised), customers named (zero, one or several; a video naming several appears under each customer), service line, offer, use cases (multi), language, owner (employee), duration, poster, chapters, summary, transcript, source files (admin-only), version history.

**Statuses:** `uploading → processing → needs_review → published → archived` (plus `failed`). Only `published` videos are visible to Members and shareable.

**Taxonomy (admin-managed in Settings):**
- Service lines: seeded with **Data & AI** only. Admins create, rename, reorder and deactivate service lines.
- Offers, use cases: start empty, admin-managed, AI may propose new terms that an admin accepts.
- Languages: fixed list (EN, FR, plus others the AI detects).
- Customers: start empty (no CRM list available). The list grows as admins confirm customers detected in videos. Each customer has a name and aliases (abbreviations, spellings).
- **Not-a-customer list:** organisations that never count as a customer (technology vendors such as Microsoft, AWS, Snowflake; partners; Mantu Group entities such as Mantu, Amaris). Seeded with common vendors and Mantu entities, admin-managed. Dismissing a detection offers "never flag this name again", so admins are not asked twice and review stays meaningful.

**Sections in the UI:**
- **Customers**: published videos that name a customer, grouped by customer.
- **Anonymised**: published videos cleared as not naming any customer.
- Filters across both: service line, offer, use case, language, owner, customer.

**Raw footage:** admins attach source files (raw takes, project files, exports) to a video. Stored as-is, admin-only, downloadable by admins. Never visible to Members or Viewers.

## 6. Video understanding pipeline (decided)

Runs automatically after each upload or replacement, as a durable multi-step job. Every step is idempotent and resumable (containers can be stopped at any time).

1. **Probe**: ffprobe validates it is a real video (reject anything else), reads duration, resolution, codecs.
2. **Transcode**: ffmpeg produces an HLS ladder (1080p / 720p / 480p, H.264 + AAC, ~6 s segments), a poster frame and a thumbnail strip. The original is kept for admins only.
3. **Audio**: extract 16 kHz mono audio.
4. **Transcript**: speech-to-text with timestamps (EN, FR, auto-detect).
5. **Keyframes**: scene-cut detection plus a fixed interval fallback, deduplicated by perceptual hash, capped (≈60 frames).
6. **On-screen text**: OCR on each keyframe; low-confidence frames go to a vision model.
7. **Analysis**: one structured AI call over transcript + on-screen text + a few keyframes → summary, chapters, suggested service line / offer / use cases / language, and a list of **organisation names found, each with source (speech/screen), timestamp and frame**.
8. **Customer detection** (safety-critical, fails closed):
   - fuzzy match (case, accent, alias tolerant) of transcript and on-screen text against the customer list;
   - plus the organisation names from step 7;
   - any hit, or any uncertainty, marks the video **"may name a customer"**. It cannot be published into Anonymised until an admin reviews each detection (confirm → becomes a named video for that customer, adds alias if needed; or dismiss with a reason, recorded in the audit log).
9. **Search index**: chunk transcript, on-screen text and summary; store text embeddings and full-text index for hybrid search (meaning + exact names).
10. **Ready for review**: status `needs_review`; admin sees every suggestion next to the evidence and publishes.

**Components (open source, permissive licences only):** ffmpeg, PySceneDetect (BSD-3), RapidOCR (Apache-2.0), rapidfuzz (MIT), imagehash (BSD). AGPL projects (immich, PhotoPrism) are design references only, never copied.

**AI provider for the demo (decided):** Cloudflare Workers AI — `whisper-large-v3-turbo` (transcript), a Workers AI vision/LLM model (analysis, OCR fallback), `bge-m3` (embeddings, 1024 dims). Workers AI has no EU-only processing guarantee, so **only non-confidential demo videos are used until the AI port is switched to Azure OpenAI EU Data Zone**. This is shown as a banner in admin settings while the demo provider is active.

## 7. Sharing — "Screenings" (decided)

**Create (any Member):** pick one or several published videos (a "reel"), add recipient emails, optional personal message, expiry (7 / 15 / 30 days, custom date, never), optional title. Vision emails each recipient a branded invitation and also gives a copyable link.

**Named-customer alert:** if any selected video names one or more customers, the share builder lists them in a clear warning ("This video names <Customer A>, <Customer B>. Make sure you're allowed to show it to this recipient.") and requires an explicit acknowledgement, which is recorded.

**Viewer experience:** Mantu-branded page at `/s/<token>`: who shared it and their message → enter email → enter 6-digit code → player with the reel (playlist, chapters), sender's contact, expiry date, short privacy notice. No download button, no right-click save, original file never exposed.

**Forwarding (decided):** anyone who receives a forwarded link can watch after verifying their email, whatever their domain. Their first verification is recorded as a **forward** (email not in the original recipient list), and the share's creator gets an email notification.

**Tracking (per share, per viewer, per video):**
- opens (verified page loads), plays, watch time (heartbeat every 10 s), furthest point and completion %, last seen;
- forwards (new viewers not invited directly), with domain;
- per video: total views and how many times it has been shared;
- timeline of events. Members see this for their shares; admins see everything plus a global dashboard.

**Video changes after sharing:**
- *Replaced:* the new version goes through processing and review; existing screenings keep playing the currently published version and switch to the new one only when an admin publishes it. Old versions are kept for admins (version history).
- *Archived or deleted:* removed from the screening on the next view; viewers see "this video is no longer available" for that item. A segment of a grant already issued is not stopped by the archive itself (see Lifecycle).
- *Reclassified from Anonymised to named:* every live screening containing it is flagged, and its creator and all admins are notified to decide whether to revoke. It is not cut off automatically, because the viewer has already seen the same content.

**Lifecycle:** creator or admin can revoke a screening or change its expiry. An expired or revoked link shows a branded "this screening has ended" page and reveals nothing else. A story whose rights no longer allow the link is left out on the next view. Each buyer segment is checked against current access on that request, with no grant window for the rights row. The rights gate setting can lag by one grant lifetime (300 seconds by default). A segment already received may stay in the browser for 60 seconds. The player keeps what it has already buffered, apart from that 60 second cache: hls.js is left on its own defaults and may fill up to 600 seconds ahead (a 5 Mbps level stops at 96 seconds), and a part already watched can be replayed, so a revoked story can keep playing from memory for minutes. A revoked screening, a disabled staff member, or an archived video stops new manifests at once. A segment of a grant already issued in those cases continues until the grant expires (5 minutes by default, or the video length plus 30 minutes and never more than 4 hours when the player asks for a native grant).

**Download protection (honest limit):** video streams as short-lived, per-viewer signed HLS segments through the app; no file URL is ever exposed. A faint moving watermark with the viewer's email overlays the player (on by default, can be switched off per share). Screen recording cannot be technically prevented; the watermark makes leaks traceable.

## 8. Architecture (decided)

Ports-and-adapters monorepo in TypeScript (app) plus one Python container (media).

| Concern | Port | Cloudflare adapter (this phase) | Azure adapter (later phase) |
|---|---|---|---|
| HTTP API + SPA hosting | — | Hono on Workers + static assets | Hono on Node (Container Apps) |
| Database | `Db` (Drizzle, repository layer) | D1 with `eu` jurisdiction (SQLite, FTS5 for keyword search) | Azure Database for PostgreSQL (one-time dialect migration, see §10) |
| Semantic search | `SearchIndex` | Vectorize (demo content only, no EU guarantee — same rule as AI) | Azure AI Search or pgvector |
| Object storage | `Storage` | R2 bucket with `eu` jurisdiction (S3 API) | Blob Storage (EU) |
| Media processing | `MediaJobs` | Cloudflare Containers (`jurisdiction: eu`), Python + ffmpeg | Container Apps Jobs |
| Orchestration | `Workflow` | Cloudflare Workflows | Durable Functions or Service Bus |
| AI | `Ai` (transcribe, analyse, embed, vision) | Workers AI (demo-only content) | Azure OpenAI EU Data Zone |
| Email | `Mailer` | Cloudflare Email Sending (needs a domain on Cloudflare) | Azure Communication Services Email |
| Auth | `Identity` | Email OTP | Email OTP + Entra ID OIDC |
| Rate limiting | `RateLimiter` | D1-backed counters | Postgres-backed counters |

Rules:
- Domain logic lives in a core package with no platform imports. Only adapters touch platform APIs.
- Uploads go browser → storage directly (presigned multipart, up to 10 GB per file), never through the Worker.
- Playback goes through the app: manifests are rewritten with short-lived signed segment URLs bound to the viewer or staff session; segments are streamed from storage by the app after checking the signature.
- **Cloudflare only for this phase (Tony's decision).** No third-party services.
- All SQL lives behind the repository layer in Drizzle; no D1-only features outside it, so the Azure Postgres migration is contained.
- All personal data and videos stay in the EU (R2, D1, Containers with `eu` jurisdiction). Exceptions while in demo phase: Workers AI calls and Vectorize embeddings (see §6).

**Frontend:** React + Vite SPA, Tailwind CSS, Radix primitives (accessible), hls.js player with custom Mantu-branded controls, fully responsive, WCAG 2.2 AA.

## 9. Brand and UX (decided)

Mantu Figma brand guidelines (as encoded in the official Mantu PPTX skill):
- **Type:** Space Grotesk (Bold for titles and figures, Medium for headings/labels, Regular for text), self-hosted.
- **Palette:** Purple `#6600AE` (primary), Dark Purple `#2B0058` (titles, premium dark), Yellow `#F8F060` (accents on dark only, never yellow text on light), Mantu Black `#17121A` (text), Purple `#7F00DA`, Deep Gray `#3D3C3E`, Gray `#D6D6D6`, light background `#F4F1F6`.
- **Gradients:** `#2B0058 → #6600AE` for impact areas, `#17121A → #2B0058` for dark hero and the viewer page.
- **Motifs:** capsule shapes, the fine-line wave artwork, Mantu logo (white on dark, purple on light, never recoloured).
- **No stock photography.** Video posters, pictograms and brand artwork only.
- Light and dark themes for staff; the external viewer page is a dark, cinematic, Mantu-branded screening room.

**Screens:**
- Staff: sign-in; library home (featured, Customers, Anonymised, filters); search results; video page (player, summary, chapters, transcript search, metadata, Share); share builder; My screenings (list + analytics).
- Admin portal: upload + processing status; review queue (suggestions vs evidence, named/anonymised decision, publish); video management (edit, replace, versions, source files, archive/delete); Settings (service lines, offers, use cases, customers and aliases, allowed sign-in domains, AI provider banner, retention); users and roles; all screenings + global analytics; audit log; privacy tools.
- Viewer: invitation email; verify page; screening room (reel player); ended/expired page.

Clickable mockups of the key screens are reviewed with Tony before UI build starts.

## 10. Portability to Azure (decided)

This phase delivers: ports for every platform concern, Cloudflare adapters, a Node entry point for the API that compiles, and `docs/deploy-azure.md` mapping each adapter to its Azure service with setup steps. The Azure move includes a one-time D1 → Postgres migration (schema re-declared for the Postgres dialect in Drizzle, data export/import script). Azure adapters (Postgres, Blob, Azure OpenAI, ACS Email, Container Apps Jobs, Entra ID) are implemented in a later phase when an Azure subscription and Entra app registration are available, so they can be tested for real rather than shipped untested.

## 11. GDPR (decided)

- **Data held:** staff email/name/role; viewer email, verification and viewing activity; truncated IP (/24) and user agent for security; videos may contain personal data (faces, names).
- **Lawful basis:** legitimate interest for B2B sharing and analytics; a legitimate-interest assessment template ships in `docs/gdpr/`.
- **Transparency:** short privacy notice on the verify page and in invitation emails (what is collected, why, retention, contact).
- **Minimisation and retention (admin-configurable defaults):** OTP records deleted after 24 h; viewer sessions after expiry; view events kept 24 months then deleted; audit log 24 months.
- **Rights:** admin privacy tools to export or erase all data for an email address.
- **No tracking cookies.** Only strictly necessary session cookies, so no consent banner.
- **Residency:** data at rest (R2, D1) and media processing containers in the EU. Requests are handled at the nearest Cloudflare edge location (possibly outside the EU) under Cloudflare's DPA and Standard Contractual Clauses; this is documented in `docs/gdpr/`. Workers AI calls and Vectorize in the demo phase are the documented exception.
- **Processors register:** Cloudflare only (later: Microsoft Azure), in `docs/gdpr/processors.md`, with DPA links.

## 12. Security (decided)

- OTP: 6 digits, 10-minute expiry, 5 attempts max, hashed at rest, constant-time comparison, rate-limited per email and per IP.
- Sessions: server-side, revocable, `__Host-` cookies, `HttpOnly`, `Secure`, `SameSite=Lax`, rotation on sign-in, idle and absolute timeouts.
- Share tokens: 128-bit random, stored hashed. Signed segment URLs expire in minutes and are bound to the session.
- Authorisation: deny-by-default middleware, role checks on every admin route, every query scoped to what the caller may see (no IDOR).
- CSRF: SameSite plus Origin check plus a required custom header on state-changing requests.
- Headers: strict CSP (no inline script), HSTS, `frame-ancestors 'none'`, `Referrer-Policy: no-referrer` on share pages (prevents token leakage), Permissions-Policy.
- Input validation with zod on every endpoint; uploads validated by ffprobe and size caps; presigned upload URLs scoped to one key and short-lived.
- Secrets only in platform secret stores. Audit log for every admin and sharing action.
- **Who tests:** the builder runs the full penetration test as part of the build (Tony's request). An independent test by Mantu security can follow before company-wide rollout.
- **Testing:** unit and integration tests, Playwright end-to-end for every critical flow, dependency audit, static analysis (Semgrep), OWASP ZAP baseline scan, and a manual penetration test against OWASP ASVS Level 2 (auth, sessions, access control, share-link attacks: enumeration, replay after expiry/revocation, cross-share access, segment URL reuse, OTP brute force, email enumeration, upload abuse, XSS/CSRF/SSRF). Findings fixed and documented in `docs/security/pentest-report.md`.

## 13. Setup Tony does (cannot be done for him)

1. `wrangler login` to his Cloudflare account (Workers Paid plan: confirmed).
2. Buy a domain in Cloudflare Registrar (~$10/year) **before showing the deployed demo to anyone** (Tony's decision: build first, buy later). Without it the deployed app cannot email sign-in codes or invitations, so nobody can sign in; local development uses a dev outbox and is fully testable.
Everything else (D1, R2, Vectorize, containers, workflows, email sending setup, migrations, deploy) is scripted.

## 14. Demo content (decided)

Tony's own finished videos from his Downloads folder (Mantu/Amaris success stories and explainers in EN and FR, e.g. Talk to Data, Rule Mining, Observability RCA, Expense Control, Second Brain, Mantu on Dust) are the seed library, plus a few raw captures as source files to demonstrate admin-only raw footage. Tony confirms which ones are acceptable to process with the demo AI. Synthetic test clips (generated with ffmpeg, naming fake customers on screen and in speech) are added for automated tests of customer detection.

## 15. Left to the builder

Folder layout, library choices within the stack above, exact HLS ladder settings, chunking and embedding strategy, keyframe cap, wording of UI copy (Mantu voice), exact retention job mechanics, test structure.

## 16. Builder's calls made in this design (for Tony to check)

- Two staff roles (Admin, Member); every signed-in employee can share. (Confirmed by Tony.)
- Email OTP sign-in limited to allowed domains `mantu.com`, `amaris.com` at first, editable by admins.
- Expiry choices 7 / 15 / 30 days, custom date, never.
- Viewer watermark on by default, switchable per share.
- Cloudflare only: D1 + Vectorize + Cloudflare Email Sending (Tony's decision); Postgres arrives with the Azure move.
- Azure adapters deferred until there is an Azure environment to test against.
- Retention defaults: OTP 24 h, view events and audit log 24 months.
- Several customers per video; a not-a-customer list for vendors, partners and Mantu entities.
- Live screenings follow the published version; archived/deleted videos disappear from screenings; reclassification to named flags screenings and notifies their creators instead of cutting them off.
- Data at rest and processing in the EU; edge request handling under Cloudflare's DPA and SCCs.
- Builder runs the penetration test; independent test optional later.
- Running cost target at demo scale: under ~$20/month on top of the $5 Workers plan.
