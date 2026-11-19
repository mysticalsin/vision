# Data subject requests (DSAR) procedure

For Mantu administrators. Covers requests from external viewers (customers and anyone a link was forwarded to), handled with the admin Privacy tools, and requests from Mantu staff, handled by hand.

This is an operating procedure, not legal advice. Statutory deadlines: reply within one month of receiving the request (extendable by two months for complex cases). Ask the DPO when in doubt.

## Before you start

1. Requests arrive at the privacy mailbox (`PRIVACY_CONTACT_EMAIL`, default `privacy@mantu.com`).
2. Log the request: date received, requester, type (access, erasure, objection, correction), deadline.
3. **Verify identity.** Reply to the address in question and ask the requester to answer from it, or confirm by another channel Mantu already trusts. A viewer's email address is what Vision knows, so a message from that address is normally enough. For a request that arrives from a different address or a third party, ask for more.
4. Decide the type. For an objection to tracking, treat it as an erasure of the viewing data unless the DPO says otherwise.

You need an admin account. Every export and erase is written to the audit log with a SHA-256 hash of the address, never the address itself.

## Viewers: export (right of access)

1. Sign in, open **Privacy** in the admin portal (`/admin/privacy`).
2. Type the viewer's email address. Select **Export data**. The browser downloads `vision-export.json`.
3. Read it before you send it. It contains only that address's data:
   - `viewers`: the screenings they verified on, how they arrived (invited or forwarded), first and last seen.
   - `viewEvents` and `viewStats`: what they opened and played, with times and totals.
   - `shareRecipients`: screenings they were invited to.
   - `otpChallenges`: when codes were requested (hashes are not exported).
   - `rateLimitKeys`: a count of rate-limit counters naming the address.
   - `notifications` and `auditMentions`: ids and kinds of staff notifications and audit entries that quote the address.
4. Send it to the requester by a secure channel, to the verified address. Do not attach it to a ticket others can read.
5. Add the sender-side context if asked: who shared the screening (shown in the staff **All screenings** page), and the privacy notice ([privacy-notice.md](privacy-notice.md)).
6. Record the date you replied.

The export holds viewing data. It does not include the video files or other people's viewing activity.

## Viewers: erase (right to erasure, objection)

1. Export first if the requester also asked for access. Erasure is permanent.
2. In **Privacy**, type the address, select **Erase data**.
3. Read the dialog. It states what will happen. Retype the address to confirm, then confirm.
4. The result reports how many viewer records were anonymised.

What the erase does (`packages/db/src/repos/privacy.ts`):

- Replaces the address and domain in every screening they watched with `erased`.
- Deletes their viewing timeline (`view_events`), sessions, sign-in codes, invitations and rate-limit counters naming them.
- Deletes staff notifications that quote the address (for example a forward alert). Staff lose those entries.
- Rewrites audit entries that quote the address. The audit rows stay: they are a record.
- Keeps screening totals (opens, plays, watch time) with no name attached.
- Is safe to run twice. A second run finds nothing to change.

Things it does not do:

- It does not erase what Cloudflare Access keeps about the address (sign-in logs, user record). See [Cloudflare Access logs](#cloudflare-access-logs) below and do that step as well.
- It refuses an address that belongs to a staff account ("Staff accounts are managed in Users"). Use the staff procedure below.
- It does not remove the person from a video's content (faces, voice, name in a video). That is a separate request about the video: ask the library admin to review it, and re-process or delete the video if justified.
- It does not touch backups. D1 Time Travel keeps 30 days. If you restore the database, run the erase again for any request completed since the restore point. Keep a list of completed erasures with dates for that purpose.
- Past period analytics can go down afterwards. That is expected.

After the erase: export once more for the same address. It should return no viewer, event or recipient rows. Reply to the requester, record the date.

## Cloudflare Access logs

Vision's erase does not reach Cloudflare Zero Trust. While sign-in runs through Access ([processors.md](processors.md#cloudflare-zero-trust-access-one-time-pin)), Cloudflare holds, for every staff member and viewer who signed in: the email address, the IP address and user agent of each attempt, the time and result, and (for viewers) the screening link in the redirect path. It keeps them on its own schedule.

For an access or erasure request about an address that has signed in through Access:

1. **Find it.** Zero Trust dashboard (https://one.dash.cloudflare.com), **Logs**, **Access**: filter by the email address. **Team & Resources**, **Users** lists the people Access has seen (Access seats), also searchable by email. Note the date range of what you see.
2. **Access request.** Include what the logs show for that address in the answer (dates, outcomes, network). Do not send other people's entries.
3. **Erasure.** In **Users**, revoke the person's Access sessions and remove them from the list if the dashboard offers it. Log lines cannot be deleted from the dashboard. Ask Cloudflare to erase them through the account's support channel, citing the data processing agreement, and record the date you asked. Until Cloudflare confirms, tell the requester the logs age out on Cloudflare's own schedule (the period is in the processors register).
4. A share token in an old log line is dead once its screening is revoked or expired, but revoke the screening first if the request is urgent.
5. Add the Cloudflare step to the request log, with its date.

## Staff requests (handled manually)

There is no staff erase in the portal. Staff accounts are referenced by videos, screenings and the audit log, so they are anonymised, not deleted.

**Access.** Collect:

1. Account: **Users** page, or `cd apps/api && npx wrangler d1 execute vision --remote --command "SELECT id, email, name, role, created_at, last_login_at, disabled_at FROM users WHERE email = 'name@mantu.com'"`.
2. Activity: audit rows where the person is the actor. The **Audit log** page lists them (the API at `/api/admin/audit` also accepts `actorId` and `action` filters), or run `SELECT action, target_type, target_id, ip_prefix, created_at FROM audit_log WHERE actor_id = '<user id>' ORDER BY created_at`.
3. Sessions (device, shortened IP): `SELECT created_at, last_seen_at, ip_prefix, user_agent FROM sessions WHERE user_id = '<user id>'`.
4. Screenings they created: **All screenings**.

Send the result by a secure channel.

**Erasure or leaving the company.**

1. In **Users**, disable the account. This ends access on their next request. Disable does not remove a pending upload.
2. Decide with the DPO what must go. Normally: name and address are anonymised, work records (videos, screenings, audit) stay because Mantu needs them.
3. After approval, an admin calls `POST /api/admin/users/<user id>/clear-personal-data`. That aborts the person's pending multipart uploads, deletes those `upload_aborts` rows by `owner_id`, drops sessions, notifications and sign-in codes, and replaces the name and address. Portal erase still returns 409 for a staff address and does not look at those rows. The manual statements below are the same anonymising writes, without the upload abort:

```sql
DELETE FROM sessions WHERE user_id = '<user id>';
DELETE FROM notifications WHERE user_id = '<user id>';
DELETE FROM otp_challenges WHERE email = (SELECT email FROM users WHERE id = '<user id>');
UPDATE users SET email = 'erased-' || id || '@erased.invalid', name = NULL WHERE id = '<user id>';
```

   Run them in this order: the last statement removes the address the third one looks up. Save the SQL and the date in the request log. Do not write the person's address into the log.
4. Check the screenings the person created. A personal message can name people (`shares.message`). Edit or revoke if needed.
5. Audit rows keep the opaque user id and shortened IP until they age out at the retention limit. Explain that to the requester.

**Correction.** Staff names and roles are edited in **Users**. The email address is their identity: change it only by creating the new account and disabling the old one.

## Objection to the video content

If someone asks to be removed from a video, that is not a Vision data request. Route it to the video owner and the library admin. Use **Videos** to archive (removed from every screening at once) or delete the video.

## Checklist

- [ ] Request logged, deadline noted
- [ ] Identity verified
- [ ] Export done and reviewed (if access)
- [ ] Erase done and re-export is empty (if erasure)
- [ ] Cloudflare Access logs checked and, for an erasure, Cloudflare asked (date recorded)
- [ ] Reply sent, date recorded
- [ ] Erasure added to the post-restore list
