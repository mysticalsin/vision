# Deploying Vision on Cloudflare

Live: https://vision.tony-walteur.workers.dev (workers.dev, no custom domain yet).

## Resources (account 294885a27b3cc0a1cbe5d0ccbe38de4f)

| Resource  | Name / id                                                                                   | Location                                             |
| --------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| D1        | `vision`, `3d63f841-6a23-4849-8c9f-48fcc2309902`                                            | `--jurisdiction eu` (accepted)                       |
| R2        | `vision-media`                                                                              | `--jurisdiction eu`                                  |
| Vectorize | `vision-chunks`, 1024 dimensions, cosine, metadata index `videoId` (string)                 | Cloudflare-managed (no jurisdiction option exists)   |
| Container | `vision-visionmedia` (`standard-3`, max 3)                                                  | `constraints.jurisdiction: "eu"` (confirmed by info) |
| Worker    | `vision` + Workflow `vision-process-video`, cron `0 3 * * *`                                | Global (Workers run near the visitor)                |

`scripts/provision.sh` recreates the first three on a fresh account. Deploy with `npm run deploy` (builds the web app,
then `wrangler deploy`, which builds and pushes the media image; Docker must be running). Migrations:
`cd apps/api && npx wrangler d1 migrations apply vision --remote`.

## Secrets and variables

Secrets (set with `wrangler secret put`, never in files): `OTP_PEPPER`, `SESSION_PEPPER`, `PLAYBACK_SECRET`,
`MEDIA_SECRET`, `MEDIA_TOKEN_SECRET`, `SHARE_LINK_KEY`, `MCP_CREDENTIAL_KEY` (each `openssl rand -base64 48`), `BOOTSTRAP_ADMIN_EMAIL`.
Losing `SHARE_LINK_KEY` makes existing screening links unrecoverable. Losing `MCP_CREDENTIAL_KEY` means each stored MCP token must be replaced.

Variables live in `apps/api/wrangler.jsonc`: `ENVIRONMENT=production`, `APP_ORIGIN`, `AI_PROVIDER=workers-ai`,
`MAILER=disabled`, `MEDIA_PROVIDER=container`, `PLAYBACK_GRANT_TTL_SECONDS=300`, `AUTH_PROVIDER=cloudflare-access`,
`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD_STAFF`, `ACCESS_AUD_VIEWER` (see [deploy-cloudflare.md](deploy-cloudflare.md#email-code-sign-in-with-cloudflare-access)).
Under Access sign-in `OTP_PEPPER` is required to start. Sign-in does not read it. The viewer-erase job key does: the address is lowercased and normalised before the HMAC, under an HKDF-SHA-256 subkey of `OTP_PEPPER` (salt `vision.privacy.erase.salt.v1`, info `vision.privacy.erase.v1`).

## Emergency sign-in link (always available)

```
cd apps/api
npm run admin:signin-link -w @vision/api -- tony.walteur@gmail.com --origin https://vision.tony-walteur.workers.dev
```

The URL is single use and expires after 15 minutes. For the bootstrap admin email the user is created on first use.

## Email-code sign-in without a domain: Cloudflare Access One-time PIN

Cloudflare Email Service cannot send without an onboarded domain, so Access emails the code. Vision keeps its own rules
(allowed domains, disabled users, invited and forwarded viewers) and its own sessions; Access only proves the email.

1. Zero Trust: https://one.dash.cloudflare.com, create a team (Free plan). Note the team domain `<team>.cloudflareaccess.com`.
2. Zero Trust, Settings, Authentication, Login methods: add **One-time PIN**.
3. Access controls, Applications, Create new application, **Self-hosted and private**.
   Name `Vision staff sign-in`. Public hostname `vision.tony-walteur.workers.dev`, path `auth/staff`. Session duration 30 minutes.
   Policy: Allow, include **Everyone**, login method **One-time PIN** only. Save, then copy the **Application Audience (AUD) tag**.
4. Repeat for `Vision screening sign-in`: same hostname, path `auth/s/*`. Copy its AUD tag.
5. Edit `apps/api/wrangler.jsonc` `vars`: set `"AUTH_PROVIDER": "cloudflare-access"` and add `"ACCESS_TEAM_DOMAIN"`,
   `"ACCESS_AUD_STAFF"`, `"ACCESS_AUD_VIEWER"` (AUD tags are identifiers, not secrets). Run `npm run deploy`.

If the app is misconfigured it fails closed: `/auth/*` refuses and the emergency link above still works.

## Verification (2026-11-04)

See the task report for command output. Summary: security headers present, SPA served, `/api/me` returns 401, the
fixture video went upload, container processing (ffmpeg, OCR), Workers AI (Whisper transcript, kimi-k2.6 summary and
chapters, bge-m3 embeddings), Vectorize, `needs_review` in about 70 seconds, and its HLS ladder (1080p, 720p, 480p)
plays through a grant.
