# Deploy to Cloudflare

How to take Vision from a clean checkout to a running deployment on your own Cloudflare account. Every command runs from the repository root unless a `cd` says otherwise.

Status: written before the first real deployment. Commands were checked against `wrangler` 4.156 (`--help`) and the repo, not against a live account. The first deployment fills in [Verification](#verification-filled-during-first-deployment).

## Prerequisites

- A Cloudflare account on the **Workers Paid** plan (Containers, Workflows and Vectorize need it).
- Node 22 and npm. Run `npm install` once at the repo root.
- **Docker running locally.** `wrangler deploy` builds `services/media/Dockerfile` and pushes the image. Build for `linux/amd64` (Docker Desktop on Apple silicon: the Dockerfile header shows the flag).
- `openssl` for generating secrets.
- Logged in: `cd apps/api && npx wrangler login`, then `npx wrangler whoami` to confirm the account.

Pick the names now and keep them. The repo expects these, set in `apps/api/wrangler.jsonc`:

| Resource | Name | Binding |
|---|---|---|
| Worker | `vision` | n/a |
| D1 database | `vision` | `DB` |
| R2 bucket | `vision-media` (`eu` jurisdiction) | `BUCKET` |
| Vectorize index | `vision-chunks` | `VECTORS` |
| Workflow | `vision-process-video` | `PROCESS_VIDEO` |
| Container class and Durable Object | `VisionMedia` | `MEDIA` |
| Workers AI | n/a | `AI` |

## One-time provisioning

Run from `apps/api` so wrangler finds `wrangler.jsonc`:

```bash
cd apps/api
```

### 1. D1, EU jurisdiction

```bash
npx wrangler d1 create vision --jurisdiction eu
```

The output includes a `database_id` for **your** account. The committed `database_id` in the top-level `d1_databases` block of `apps/api/wrangler.jsonc` is the live Mantu database (recorded in [deployment-record.md](deployment-record.md)). **Do not commit a different id over it.**

For your own account, point wrangler at your database without changing what is on `main`:

- **Local-only edit:** on your machine, set `database_id` in that block to your id and never push the change, or
- **Private config:** copy `apps/api/wrangler.jsonc` to `apps/api/wrangler.local.jsonc` (keep it out of git), replace only `database_id`, then deploy with `npx wrangler deploy --config wrangler.local.jsonc` from `apps/api`.

Leave the `env.dev` and `env.e2e` ids alone: they are local simulations.

A jurisdiction is fixed at creation. You cannot add it later.

### 2. R2, EU bucket

```bash
npx wrangler r2 bucket create vision-media --jurisdiction eu
```

The binding in `wrangler.jsonc` already says `"jurisdiction": "eu"`.

To enable **direct browser-to-R2 multipart uploads** (8 MiB parts × 6 parallel straight to R2 EU with zero Worker byte-proxying), apply the tracked CORS policy (`apps/api/r2-cors.json`) — done automatically by `scripts/provision.sh` and `.github/workflows/deploy.yml` — and set the two optional R2 S3 key secrets below (`R2_ACCOUNT_ID`, `R2_BUCKET_NAME`, and `R2_JURISDICTION` are already configured in `apps/api/wrangler.jsonc`). Without those secrets, uploads automatically fall back to streaming 8 MiB parts through the Worker.

```bash
npx wrangler r2 bucket cors set vision-media --jurisdiction eu --file r2-cors.json --force
```

### 3. Vectorize, 1024 dimensions, cosine

```bash
npx wrangler vectorize create vision-chunks --dimensions 1024 --metric cosine
npx wrangler vectorize create-metadata-index vision-chunks --propertyName videoId --type string
```

1024 matches `bge-m3`. Create the metadata index **before** the first video is processed: Vectorize only indexes metadata on vectors written after the index exists. Today's queries do not filter on `videoId`, so this is future-proofing, not a requirement.

### 4. Secrets

Seven Worker secrets are required at boot, each at least 32 characters. Three more are optional. `apps/api/src/config.ts` enforces this.

| Secret | Required | Effect when missing or invalid |
|---|---|---|
| `OTP_PEPPER` | Yes | The Worker refuses to start (needed to hash sign-in codes when `AUTH_PROVIDER=otp`). |
| `SESSION_PEPPER` | Yes | The Worker refuses to start (session ids cannot be verified). |
| `PLAYBACK_SECRET` | Yes | The Worker refuses to start (playback grants cannot be signed). |
| `MEDIA_SECRET` | Yes | The Worker refuses to start (the media container cannot authenticate). |
| `MEDIA_TOKEN_SECRET` | Yes | The Worker refuses to start (storage tokens for the container cannot be signed). |
| `SHARE_LINK_KEY` | Yes | The Worker refuses to start (share tokens cannot be sealed; old links become unrecoverable if you rotate and lose it). |
| `MCP_CREDENTIAL_KEY` | No | The Worker still starts. MCP connection routes fail closed until a valid key is set. Losing it after tokens were stored means each token must be replaced. |
| `R2_ACCESS_KEY_ID` | No | R2 S3 API token access key (scoped to `vision-media` Object Read & Write). Paired with `R2_SECRET_ACCESS_KEY` to enable direct browser-to-R2 multipart uploads. |
| `R2_SECRET_ACCESS_KEY` | No | R2 S3 API token secret key (never sent to browsers; used only to sign short-lived UploadPart URLs). |
| `BOOTSTRAP_ADMIN_EMAIL` | Yes | The Worker refuses to start (no first admin; not random: your work address). |

Generate and store each required one. Wrangler cannot show a secret again, so keep a copy of at least `SHARE_LINK_KEY` in the Mantu password manager. Losing it makes every stored screening link unrecoverable.

```bash
for name in OTP_PEPPER SESSION_PEPPER PLAYBACK_SECRET MEDIA_SECRET MEDIA_TOKEN_SECRET SHARE_LINK_KEY; do
  openssl rand -base64 48 | npx wrangler secret put "$name"
done
openssl rand -base64 48 | npx wrangler secret put MCP_CREDENTIAL_KEY   # optional for MCP
echo "you@mantu.com" | npx wrangler secret put BOOTSTRAP_ADMIN_EMAIL
# Optional: enable direct browser-to-R2 uploads (create an R2 API token scoped to vision-media)
npx wrangler secret put R2_ACCESS_KEY_ID
npx wrangler secret put R2_SECRET_ACCESS_KEY
```

Replace `you@mantu.com` with your address. Use different values for every secret. To see what is set: `npx wrangler secret list`.

If wrangler says the Worker `vision` does not exist yet, it offers to create it: accept. If your wrangler version refuses, do step 5 first and set the secrets afterwards. Until every required secret exists, every request answers 500.

Under Cloudflare Access sign-in `OTP_PEPPER` is still required to start. Sign-in itself does not read it (Cloudflare issues the codes). The viewer-erase job key does. The address is lowercased and normalised before the HMAC. The HMAC key is an HKDF-SHA-256 subkey of `OTP_PEPPER` (salt `vision.privacy.erase.salt.v1`, info `vision.privacy.erase.v1`), not the pepper itself. The message is `privacy.erase:` plus the tenant plus that address. The stored value is not a plain SHA-256 of the address. See [Email-code sign-in with Cloudflare Access](#email-code-sign-in-with-cloudflare-access).

### Variables (not secrets)

Set in `vars` in `apps/api/wrangler.jsonc`:

| Variable | Value |
|---|---|
| `ENVIRONMENT` | `production` |
| `APP_ORIGIN` | The public origin, no trailing slash |
| `AI_PROVIDER` | `workers-ai` |
| `MAILER` | `disabled` until a domain and the mailer exist ([custom-domain-and-email.md](custom-domain-and-email.md)) |
| `MEDIA_PROVIDER` | `container` |
| `PLAYBACK_GRANT_TTL_SECONDS` | `300` |
| `AUTH_PROVIDER` | `cloudflare-access` (email codes sent by Cloudflare, no domain needed) or `otp` (Vision's own mailer, default) |
| `ACCESS_TEAM_DOMAIN` | Required with `cloudflare-access`: `<team>.cloudflareaccess.com` |
| `ACCESS_AUD_STAFF` | Required with `cloudflare-access`: AUD tag of the staff Access application |
| `ACCESS_AUD_VIEWER` | Required with `cloudflare-access`: AUD tag of the screening Access application |
| `PRIVACY_CONTACT_EMAIL` | Optional. Shown on the viewer privacy page, default `privacy@mantu.com` |

With `AUTH_PROVIDER=cloudflare-access` the three `ACCESS_*` values must all be present or Vision refuses to start. AUD tags are identifiers, not secrets.

### 5. Origin

`APP_ORIGIN` ships as `https://vision.invalid`. It must be the real public origin: it goes into emailed links, and the media container calls back to it for storage, so processing fails while it is wrong.

You learn the `workers.dev` address on the first deploy. Deploy, read the URL in the output (`https://vision.<your-subdomain>.workers.dev`), put it in `vars.APP_ORIGIN`, deploy again. With a custom domain, see [custom-domain-and-email.md](custom-domain-and-email.md).

## Migrations

Remote database, from `apps/api`:

```bash
npx wrangler d1 migrations list vision --remote
npx wrangler d1 migrations apply vision --remote
```

Wrangler lists the unapplied files, asks you to confirm, and captures a backup first. The files live in `packages/db/migrations` (`0001_init`, `0002_fts`, `0003_seed_defaults`, `0004_share_link`, `0005_screening_rooms`, `0006_mcp_connections`, `0007_problem_room`, `0008_synthetic_origin`, `0010_access`, `0011_knowledge`, `0015_company_facts`, `0016_bids`, `0017_bid_answers`, `0018_landing_opens`, `0019_landing_doc_shares`, `0020_mantu_page`, `0021_personalized_landings`, `0022_query_indexes`, `0023_scope_decisions_computed_at`, `0024_privacy_erase_jobs`, `0025_upload_claim`, `0026_pending_upload_abort`, `0027_user_job_title`, `0028_api_query_indexes`, `0029_share_access`, `0030_document_shares`, `0031_document_share_items`). There is no `0009`. `0003` seeds the allowed sign-in domains (`mantu.com`, `amaris.com`, the list in `packages/core/src/group-domains.ts`) and the `Data & AI` service line. `0029` adds `shares.access_mode` (`email` or `public`) and leaves existing screenings email-gated. `0030` adds document shares in the same R2 bucket (`documents/<id>/original/`). `0031` adds `document_share_items` and `document_shares.title` so a single document link can bundle multiple files. No new Worker binding. Apply it before the Worker that serves `/api/documents` and `/files/:token`.

Run migrations **before** deploying code that needs them.

## Deploy

From the repo root:

```bash
npm ci
npm run deploy
```

`npm run deploy` builds the web app (`apps/web/dist`) and runs `wrangler deploy` from `apps/api`. The first deploy builds and pushes the media image, which takes a while, and needs Docker running. Later deploys reuse unchanged layers. `scripts/provision.sh` creates the D1 database, R2 bucket and Vectorize index in one go on a fresh account (it skips anything that exists).

Then do step 5 above (origin) if you have not.

## First admin sign-in

Normal sign-in is an email code. With `AUTH_PROVIDER=cloudflare-access` Cloudflare sends it: set that up in the next section. With `AUTH_PROVIDER=otp` Vision sends it, which needs a domain and the mailer.

Before either works, or whenever sign-in is broken, use the **admin sign-in link**. It always works and it is the fallback. From the repo root:

```bash
npm run admin:signin-link -w @vision/api -- you@mantu.com --origin https://vision.<your-subdomain>.workers.dev
```

Who the link works for:

- **`BOOTSTRAP_ADMIN_EMAIL`, no account yet:** the link creates the admin account and signs it in. This is the first-deployment case.
- **An existing user:** the user must be an active admin. A member or a disabled account is sent to `/sign-in?link=expired`.
- **Any other address with no account:** refused the same way. The link never creates anyone but the bootstrap admin.

Minting a link needs Cloudflare account access: the script writes a hashed token into the remote `vision` database with `wrangler d1 execute`, so you must be logged in (`npx wrangler login`) with write access to that database. Then it prints a URL. Open it within 15 minutes. It works once.

Flags: `--env production|dev|e2e` (default `production`), `--origin <url>` (required for production), `--dry-run` (prints the SQL and URL, runs nothing).

## Email-code sign-in with Cloudflare Access

Cloudflare Email Service cannot send until a domain is onboarded. Cloudflare Access can: its **One-time PIN** login method emails a code from Cloudflare. Vision uses Access only to prove that someone controls an email address. Vision still enforces everything else itself: allowed domains, the bootstrap admin, disabled users, invited and forwarded viewers, and its own sessions.

How it fits together:

- Two small Access applications cover only the sign-in paths: `auth/staff` (staff) and `auth/s/*` (screening viewers). The rest of the site is not behind Access.
- After the PIN, Access sends the browser back to `GET /auth/staff` or `GET /auth/s/:token` with a signed token (`Cf-Access-Jwt-Assertion`). Vision verifies it: RS256 signature against `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`, the application's AUD tag, expiry. Then it applies the same rules as the email-code route and starts its own session.
- While `AUTH_PROVIDER=cloudflare-access`, Vision's own code endpoints (`/api/auth/otp/*` for staff, `/api/public/s/:token/otp/*` for viewers) answer 404, and the sign-in pages follow the provider reported in `authProvider` by `GET /api/public/meta`.
- It fails closed. If an application, AUD tag or team domain is wrong, the sign-in routes refuse and redirect to `/sign-in?error=not_allowed` (or `?error=verify` on a screening). The admin sign-in link keeps working.

### Dashboard steps

1. Open Zero Trust: <https://one.dash.cloudflare.com>. Create a team (the Free plan is enough). Note the team domain, `<team>.cloudflareaccess.com`.
2. **Settings** > **Authentication** > **Login methods** > add **One-time PIN**.
3. **Access controls** > **Applications** > **Create new application** > **Self-hosted and private**.
   - Name: `Vision staff sign-in`.
   - Public hostname: your Worker's hostname (for example `vision.<your-subdomain>.workers.dev`, or your custom domain). Path: `auth/staff`.
   - Session duration: 30 minutes.
   - Policy: action **Allow**, include **Everyone**, login method **One-time PIN** only. A reusable policy named `Vision: anyone with email PIN` works for both applications.
   - Save. Copy the **Application Audience (AUD) tag**.
4. Repeat for `Vision screening sign-in`: same hostname, path `auth/s/*`, same policy. Copy its AUD tag.
5. Edit `apps/api/wrangler.jsonc` `vars`:

   ```jsonc
   "AUTH_PROVIDER": "cloudflare-access",
   "ACCESS_TEAM_DOMAIN": "<team>.cloudflareaccess.com",
   "ACCESS_AUD_STAFF": "<AUD tag of the staff application>",
   "ACCESS_AUD_VIEWER": "<AUD tag of the screening application>",
   ```

6. Deploy: `npm run deploy`.
7. Test: open `/sign-in` in a private window, enter your address, read the PIN from the Cloudflare email, sign in. If anything fails, use the admin sign-in link above and check the AUD tags and path.

Why "Everyone": the policy only lets Access email a PIN to any address. It is not Vision's access control. Who may actually sign in is decided by Vision (allowed sign-in domains, bootstrap admin, disabled accounts) after Access vouches for the address. Viewers of an email-gated screening are never restricted by the staff domain list. A fully public screening never sends the browser to `auth/s/*`, so it needs no Access application and no email.

If the live policy is no longer **Everyone**, an address on a newly added Mantu Group domain will not receive a PIN until that domain is included in the Access policy. The screening application does not need a change for public links.

Access sends its own emails, so the sender and wording are Cloudflare's, not Vision's.

### Switching back to Vision's own email codes

Once a domain is onboarded and the mailer is wired and tested ([custom-domain-and-email.md](custom-domain-and-email.md)):

1. Set `"MAILER": "cloudflare"` and `"AUTH_PROVIDER": "otp"` in `vars`. You may leave the `ACCESS_*` vars in place; they are ignored under `otp`.
2. Deploy: `npm run deploy`. Vision's own code endpoints come back and the Access routes disappear.
3. Test staff sign-in and a viewer verification. Keep the admin sign-in link at hand in case mail fails.
4. Delete the two Access applications when you are happy, so nothing stale remains.

Note: `OTP_PEPPER` is only used by Vision's own codes. Rotating it matters again after the switch.

## Smoke checks

Replace `$ORIGIN` with your origin.

```bash
ORIGIN=https://vision.<your-subdomain>.workers.dev

# SPA is served, with the security headers
curl -sI "$ORIGIN/" | grep -i -E "^HTTP|content-security-policy|strict-transport"

# Not signed in: 401 JSON
curl -s -o /dev/null -w "%{http_code}\n" "$ORIGIN/api/me"            # expect 401

# CSRF gate: a state-changing call without the header is refused
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$ORIGIN/api/auth/signout"   # expect 403

# Same call done properly is accepted
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$ORIGIN/api/auth/signout" \
  -H "Origin: $ORIGIN" -H "X-Vision-Request: 1"                       # expect 200

# Before a session, an unknown token answers the same as every other token
curl -s "$ORIGIN/api/public/s/not-a-real-token"                       # expect {"state":"verify"}

# D1 is reachable (no sign-in)
curl -s "$ORIGIN/api/health"                                            # expect {"ok":true,"db":"ok"}
```

`GET /api/health` is **unauthenticated** and carries **no rate limit** in the application (see pre-existing note below). Each call costs **one D1 query** (`SELECT 1`). The JSON carries only `{ ok, db }`; a failure answers `503` with `{"ok":false,"db":"error"}` and `Cache-Control: no-store`, and logs `health.db_failed` with the error class only. An optional **WAF or cache rule** in front of the origin to throttle or block abusive polling is an owner decision. This guide does not add one.

Then in the browser, signed in as admin:

1. Upload a short, non-confidential clip at `/admin/upload`. Watch the status reach `needs_review`.
2. Review, publish, find it in the library, play it.
3. Create a screening to a second address you control. Without a mailer (`MAILER=disabled`) no invitation is sent, so copy the link from the screening page and open it in a private window. With Cloudflare Access sign-in, viewer verification works without a domain: enter the address, read the PIN Cloudflare emails, and the screening room opens. Check the forward alert too: verify a third address on the same link and confirm the creator is notified in Vision.
4. Check `/admin/audit` shows the actions.

Tail logs while you test:

```bash
npx wrangler tail vision --format pretty
```

## Updating

Same sequence: migrations (if any), build the SPA, `npx wrangler deploy`. Secrets persist across deploys.

## Rollback

Code only, from `apps/api` so wrangler finds `wrangler.jsonc`:

```bash
cd apps/api
npx wrangler deployments list
npx wrangler rollback <version-id> --message "reason"
```

Rollback does not touch D1. A migration that already ran stays. Write forward-only, backwards-compatible migrations, or restore the database as well.

Database, within the last 30 days:

```bash
# the timestamp is an example: use the moment just before the damage (UTC)
npx wrangler d1 time-travel info vision --timestamp 2026-11-04T09:00:00Z
npx wrangler d1 time-travel restore vision --timestamp 2026-11-04T09:00:00Z
```

Restoring replaces the whole database with its state at that moment. Everything after it is lost, including sign-ins and tracking events. Take the bookmark from `info` first, so you can undo the restore. See [runbook.md](runbook.md#backups).

R2 has no point-in-time restore. Deleting a video deletes its R2 prefix for good.

## Cost notes

Directional. Check the Cloudflare pricing pages before you commit; numbers change.

- Fixed: the Workers Paid plan, $5 a month.
- Usage: Workers requests and CPU (every asset request runs the Worker), D1 rows read and written, R2 storage and operations (no egress fee), Vectorize stored and queried dimensions, Workers AI usage, Workflows steps, Container run time while a job is processing.
- The design target at demo scale is under about $20 a month on top of the plan.
- The big levers: video volume (R2 storage, transcode time), how many videos you re-process, and the Workers AI model used for analysis.
- A domain costs about $10 a year at Cloudflare Registrar.
- Containers: `max_instances` is 3 and the instance type is `standard-3` (`wrangler.jsonc`). An instance sleeps 15 minutes after its last request, so idle cost is low.

## Verification (filled during first deployment)

Task 28 completes this section with real results. Leave the placeholders until then.

- [ ] Account, region and plan confirmed.
- [ ] D1, R2, Vectorize created; ids recorded.
- [ ] Workers AI model ids re-verified (`packages/cf/src/ai/models.ts` lists the ones to check: `whisper-large-v3-turbo`, `bge-m3`, `gemma-4-26b-a4b-it`, with fallbacks `llama-4-scout-17b-16e-instruct` and `llama-3.3-70b-instruct-fp8-fast`).
- [ ] Media image built and the container started.
- [ ] End-to-end upload to publish on a real clip.
- [ ] Vector relevance floor calibrated with real `bge-m3` scores.
- [ ] Container jurisdiction confirmed (`constraints.jurisdiction: "eu"` in `wrangler.jsonc`, see [deployment-record.md](deployment-record.md) and [gdpr/processors.md](gdpr/processors.md)).
- [ ] Smoke checks above all pass.


## First deployment record

The live record of the first deployment (resource ids, what was verified, Cloudflare Access setup) is in [deployment-record.md](deployment-record.md).
