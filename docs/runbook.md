# Runbook

Day-two operations for Vision on Cloudflare. For first-time setup, read [deploy-cloudflare.md](deploy-cloudflare.md). Commands run from `apps/api` unless stated:

```bash
cd apps/api
```

Every remote command needs `npx wrangler login` first. SQL below uses epoch milliseconds, like the database.

## Admin sign-in link

Use it for the first sign-in, and any time sign-in is broken: a PIN or code does not arrive, or Cloudflare Access is misconfigured (wrong AUD tag, team domain or path). Access sign-in fails closed, so a misconfiguration locks everyone out of the normal route and leaves this link as the way in. From the repo root:

```bash
npm run admin:signin-link -w @vision/api -- admin@mantu.com --origin https://vision.yourdomain.com
```

- Who it works for: `BOOTSTRAP_ADMIN_EMAIL` with no account yet (the link creates the admin and signs it in), or an existing **active admin**. Any other address, a member, or a disabled account is refused and redirected to `/sign-in?link=expired`.
- Minting needs Cloudflare account access: the script does a remote D1 write (`wrangler d1 execute vision --remote`), so run `npx wrangler login` first. It inserts a hashed token and prints the URL.
- The URL works once and expires after 15 minutes. Open it in the browser you want signed in.
- `--dry-run` prints the SQL and URL and changes nothing. `--env dev` and `--env e2e` target the local simulations.
- The URL is single use and valid 15 minutes. A used, expired or unknown link redirects to `/sign-in?link=expired`.
- Treat the URL like a password. Do not paste it in chat or tickets.

## Admins

**Add an admin.**

1. The person needs an account. They sign in once with an email code and become a `member`. In production today the code comes from Cloudflare Access (One-time PIN), see [deploy-cloudflare.md](deploy-cloudflare.md#email-code-sign-in-with-cloudflare-access). Their domain must be allowed.
2. Admin portal, **Users**, change their role to **admin**. The change is audited (`user.role_change`) and applies on their next request.

**A person outside the allowed domains.** Add their domain first: **Settings**, sign-in domains. The documented Mantu Group list is `amaris.com` and `mantu.com` (`packages/core/src/group-domains.ts`), seeded into `allowed_domains`. Another legal-entity domain is added in that Settings list. Sign-in still matches the domain exactly.

**Cloudflare Access.** Production sends the email code through Access One-time PIN. The intended policy on `auth/staff` and `auth/s/*` is **Allow → Everyone**, login method **One-time PIN** only. Vision's domain list, not Access, decides who gets an account. If the live Access policy was later narrowed to specific domains, add each new entity domain there too. A fully public screening does not use `auth/s/*`, so that application does not need a change for public links.

**Remove an admin.** **Users**, change the role back to member, or disable the account. You cannot disable yourself, and the last active admin cannot be demoted or disabled.

**Locked out.** `BOOTSTRAP_ADMIN_EMAIL` may always sign in, even if its domain is not allowed, and the admin sign-in link works for it even before it has an account. Use the link for that address.

**Change the bootstrap address.** `echo new@mantu.com | npx wrangler secret put BOOTSTRAP_ADMIN_EMAIL`. A new bootstrap address becomes admin only when its account is first created. For an existing user, promote them in **Users**.

## Rotating secrets

Set a new value with:

```bash
openssl rand -base64 48 | npx wrangler secret put <NAME>
```

Wrangler deploys a new Worker version with the new value. Values are at least 32 characters. Generate a fresh random value each time and keep a copy of `SHARE_LINK_KEY` in the password manager.

| Secret | Rotate when | Effect of rotating |
|---|---|---|
| `SESSION_PEPPER` | Suspected session theft, or a leaked database dump | **Everyone is signed out**: all staff sessions and all viewer sessions stop matching. Viewers verify their email again. Use it as the emergency "log everybody out". |
| `PLAYBACK_SECRET` | Suspected grant leak, or to cut live playback at once | **All live playback grants stop working.** The web player fetches a new grant on its own, so viewers who are still allowed carry on after a hiccup. Native HLS players (Safari fullscreen on iOS) must reload the page. Revoked viewers cannot get a new grant. |
| `OTP_PEPPER` | Leaked database dump | Under `AUTH_PROVIDER=otp`, codes issued but not yet used stop working and users ask for a new code. Under `AUTH_PROVIDER=cloudflare-access`, sign-in does not read it. Either way, an open viewer-erase job can no longer be found, so run that erase again (it is safe to repeat). A finished job within 24 hours is also not recognised, and the repeat starts a new one. Admin sign-in links are unaffected. |
| `SHARE_LINK_KEY` | Almost never | **Stored links become unrecoverable.** The "Copy link" button can no longer show the link of existing screenings. The links themselves still work for recipients (lookup is by hash). Creators must create a new screening to get a copyable link. Rotating is irreversible: only do it after a confirmed compromise of the key. |
| `MEDIA_TOKEN_SECRET` | Suspected token leak | Tokens for jobs in flight stop working, so those jobs fail. Rotate when no video is processing, then reprocess any failure. |
| `MEDIA_SECRET` | Suspected leak between Worker and container | The Worker and the container must agree. A running container keeps its old value until it restarts (it sleeps after 15 minutes idle). Rotate when nothing is processing, then wait 15 minutes or redeploy. A mismatch shows as a job status of `unknown`. |
| `MCP_CREDENTIAL_KEY` | Suspected leak of a stored MCP token | Stored connection tokens can no longer be opened. Replace each token in MCP Connections. The connections stay; the secret value is not recoverable from D1. |
| `BOOTSTRAP_ADMIN_EMAIL` | The bootstrap person leaves | See above. |

Check afterwards: `npx wrangler secret list`, sign in, play a video.

## Incident steps

Write down the time, who noticed, and what you did. Every action in the portal is audited. Direct SQL is not: record it in the incident log.

### A screening went to the wrong person

1. Admin portal, **All screenings**, find it, **Revoke**. It stops at once for new page loads and code requests.
2. Playback already under way ends when its grant expires: up to 5 minutes by default, up to the video's length plus 30 minutes on a native HLS player. To cut it now, rotate `PLAYBACK_SECRET`.
3. Check **Analytics** or the screening detail for who opened and played it. Export evidence if needed (see [gdpr/dsar-procedure.md](gdpr/dsar-procedure.md)).
4. Tell the DPO if personal data or a named customer was involved.

### Revoke everything a person created

```bash
npx wrangler d1 execute vision --remote --command "UPDATE shares SET revoked_at = CAST(strftime('%s','now') AS INTEGER) * 1000 WHERE created_by = '<user id>' AND revoked_at IS NULL"
```

Find the user id in **Users** or with `SELECT id, email FROM users`. Then disable the person (below).

### Revoke every screening (last resort)

```bash
npx wrangler d1 execute vision --remote --command "UPDATE shares SET revoked_at = CAST(strftime('%s','now') AS INTEGER) * 1000 WHERE revoked_at IS NULL"
```

Rotate `PLAYBACK_SECRET` as well.

### Disable a user

**Users**, disable. In one step Vision:

- ends the person's sessions (the next request fails; the user row is read every time),
- **revokes every live screening they created**, each with its own `share.revoke` audit row (reason `creator_disabled`), so a departed colleague's links stop working and nothing keeps showing their name to customers. Their playback grants stop at the next manifest fetch.

Enabling the account again does **not** bring the screenings back: create new ones, or ask an admin to extend them (revoked screenings cannot be extended, so new ones are needed). If a colleague is only away, do not disable them; there is no hand-over of screenings between users.

Nothing else is needed. To check: **All screenings**, filter on the creator, status Revoked.

### A video must go now

- **Archive** (admin, **Videos**): removed from every screening immediately, reversible.
- **Delete**: removes metadata and the R2 files for good. Screenings show "no longer available". There is no restore.
- Named by mistake as anonymous: resolve its detections, or upload a new version. Live screenings containing a video reclassified to named are flagged, and the creator and admins are notified.

### Purge personal data

Viewer export and erase: [gdpr/dsar-procedure.md](gdpr/dsar-procedure.md). Retention rules: [gdpr/retention.md](gdpr/retention.md). To run the retention job's effect sooner, lower the retention months in **Settings** and wait for 03:00 UTC.

### Stuck or failed processing

- Admins get a notification and the video shows `failed`. **Videos**, the version, **Reprocess**.
- Workflow state: `npx wrangler workflows instances list vision-process-video --status errored`.
- Containers: `npx wrangler containers list`.
- Logs for the failing step: `npx wrangler tail vision --format pretty` while you reprocess. Look for `pipeline.step_failed` (it names the step and the error class, not the message).

### Suspected compromise of the platform

1. Rotate `SESSION_PEPPER`, `PLAYBACK_SECRET`, `OTP_PEPPER`.
2. Revoke every screening (above) if viewer access is in doubt.
3. Review **Audit log** for unexpected admin actions.
4. Check Cloudflare account members and API tokens.
5. Tell the DPO. A personal data breach has a 72-hour notification clock to the authority, counted from when Mantu becomes aware.

## Monitoring and logs

```bash
npx wrangler tail vision --format pretty                    # live
npx wrangler tail vision --status error                     # only failures
npx wrangler tail vision --search "pipeline.step_failed"    # a log line
npx wrangler tail vision --search retention                 # the daily job
npx wrangler deployments list                               # recent deployments
```

Log hygiene is deliberate. Handlers log the route pattern, never the URL (share tokens live in URLs), and error class names, never addresses or codes.

Where to look in the product:

- Notifications: admins are notified when a version is ready for review or fails, and when a live screening is flagged.
- **Audit log**: every admin and sharing action.
- **Analytics**: global dashboard.

In the Cloudflare dashboard, Workers observability shows errors and CPU time, and the Workflows and Containers pages show instances. The Worker error-rate alert must be on so a failed retention run, including `retention.overdue`, shows up. This repository does not configure that alert: `apps/api/wrangler.jsonc` and the CI workflows do not define one. Set it on the Cloudflare account. Tail `retention` around 03:00 UTC as well.

Daily check, two minutes: Worker errors, failed videos, the retention run (`retention.done` in the tail around 03:00 UTC).

## Backups

D1 Time Travel keeps point-in-time history for 30 days, automatically.

```bash
# the timestamp is an example: use the moment just before the damage (UTC)
npx wrangler d1 time-travel info vision --timestamp 2026-11-04T09:00:00Z      # note the bookmark
npx wrangler d1 time-travel restore vision --timestamp 2026-11-04T09:00:00Z
```

A restore replaces the whole database with its state at that time. Everything newer is lost, including sign-ins, tracking events, and privacy erasures. D1 Time Travel keeps that history for 30 days, and a live delete does not remove the backup copy. Apply the buyer-content purge again, and apply every erasure completed since the bookmark again, before the restored database is served ([gdpr/dsar-procedure.md](gdpr/dsar-procedure.md)). The daily job also runs at 03:00 UTC, which deletes buyer questions, calculator entries, and champion-brief text older than 90 days.

Migrations also take a backup before they apply (`d1 migrations apply`).

Manual export, for an offline copy or the Azure move. The file holds personal data: store it encrypted and delete it when done.

```bash
npx wrangler d1 export vision --remote --output vision-export.sql
```

R2 has no point-in-time restore. A deleted video is gone. Source files and published HLS live only in R2. If the originals matter, keep copies elsewhere (for example `rclone` to Blob Storage or another bucket).

## Troubleshooting

- **Someone sees an old sign-in page** (a code form that no longer works, or the wrong sign-in flow). The browser cached the old web app. Ask them to hard-refresh (Cmd+Shift+R on Mac, Ctrl+Shift+R on Windows), or open the site in a private window.
- **Sign-in redirects back with `?error=not_allowed`.** The address is not on an allowed domain, the account is disabled, or the Access token did not verify. Check allowed domains in **Settings**, then the Access AUD tags and team domain in `vars`. Use the admin link meanwhile.
- **A screening shows `?error=verify`.** The Access assertion was missing or invalid, or the viewer hit the verify rate limit. Retry. If it persists, check the screening application's AUD tag (`ACCESS_AUD_VIEWER`) and path `auth/s/*`.

## Known limitations

State these plainly to anyone who asks.

- **Screen recording cannot be stopped.** Vision never exposes the file, has no download button, and shows a moving watermark with the viewer's email (on by default, switchable per screening). A phone pointed at a screen defeats all of it. The watermark makes a leak traceable, not impossible.
- **Revocation.** Revoking a screening, erasing a viewer, disabling a user, removing an admin role, or archiving a video stops the next manifest and the next segment, including a byte range. Buyer manifests and segments also re-check `buyerShareStillOpen` (returning 404 when rights are revoked, expired, stale, internal, named-client-only, or not allowed on a link); only the rights gate setting is cached for one grant lifetime. Safari's native HLS still asks for a longer grant (the video's length plus 30 minutes, never more than 4 hours) because it cannot refresh one. That longer lifetime does not keep segments playing after either check fails. Rotate `PLAYBACK_SECRET` to invalidate every grant signature at once.
- **Signing out under Cloudflare Access.** Sign out ends Vision's session, but Cloudflare's own Access session lasts 30 minutes, so clicking **Sign in** again within that time signs the same person straight back in without a code. On a shared or borrowed computer, also open `https://<your host>/cdn-cgi/access/logout` (it ends the Access session for that browser), or close the browser. Viewers: same, with the same address.
- **A customer added later.** When an admin adds a customer, an alias, or renames one, Vision rereads the stored transcript and on-screen text of every published **Anonymised** video (no AI is run). For each video that mentions it: its live screenings are flagged, their creators and the admins are notified, the admins get a "video mentions a customer added later" notification, and the audit log gets a `video.customer_flag` row. The video **stays online** and its version is not changed (a published version is immutable), so the admin decides: archive it, or upload a corrected version and publish that into Customers. Speech and screen text only: a name that appears nowhere in the transcript or OCR is still missed. Archived videos are not checked.
- **Demo AI.** Workers AI and Vectorize have no EU-only processing guarantee. Process only non-confidential demo videos until the AI port moves to Azure OpenAI in an EU Data Zone ([gdpr/processors.md](gdpr/processors.md)). The admin settings banner shows while the demo provider is on.
- **Customer detection is a safety net, not a guarantee.** It fails closed (any doubt blocks Anonymised) and an admin decides each detection, but a name only spoken in a language or accent the transcript misses, or shown in a tiny logo, can slip through. Review matters.
- **Tracking is client-reported.** A viewer who tampers with their browser can inflate or falsify their own numbers. Analytics are indicative, not evidence.
- **Sign-in codes work without a domain, invitation emails do not.** Staff and viewer sign-in codes come from Cloudflare Access One-time PIN ([deploy-cloudflare.md](deploy-cloudflare.md#email-code-sign-in-with-cloudflare-access)). Vision's own mail (`MAILER=disabled`) still needs a domain and the mailer wiring ([custom-domain-and-email.md](custom-domain-and-email.md)), so, while `MAILER=disabled`, there are no invitation emails or forward notices by email: creators copy screening links by hand, and forwards show as in-app notifications. The admin link is the fallback if Access breaks.
- **Viewer records are purged by age, with exceptions.** Events are deleted after the retention period. Viewers are anonymised and invited addresses deleted 24 months after a screening ends (the retention setting). A screening that never ends (no expiry, not revoked) keeps its audience until it is revoked or erased. Use an expiry date. Details: [gdpr/retention.md](gdpr/retention.md#not-purged-by-the-daily-job).
- **No Entra sign-in yet.** Email code only ([entra-id.md](entra-id.md)).
- **Edge processing.** Requests are handled at the nearest Cloudflare location, which can be outside the EU. Data at rest in D1 and R2 is in the EU, and the media container is pinned to the EU jurisdiction (`constraints.jurisdiction` in `wrangler.jsonc`). Vectorize has no jurisdiction option.
- **Uploads pass through the Worker.** 50 MiB parts, 10 GiB per file. A flaky connection resumes by re-sending parts. Very large files cost Worker time.
- **A published version is immutable.** Fix a wrong classification on live content by uploading a new version.
- **DNS rebinding on an outbound MCP call.** The connection test calls an allowlisted https host through `pinnedFetch`. The helper matches the exact punycode origin, allows only port 443, refuses userinfo, and refuses IP literals in dotted, decimal, octal, hex, short, IPv6, and IPv4-mapped form. It re-checks each redirect (at most three) and does not send the bearer token to a different host. A Worker cannot resolve DNS before `fetch`, so a name on the allowlist can still point at a private, loopback, link-local, or metadata address. DNS rebinding to a private IP cannot be fully blocked inside Workers.
