# Data subject requests (DSAR) procedure

For Mantu administrators. Covers requests from external viewers (customers and anyone a link was forwarded to), handled with the admin Privacy tools, and requests from Mantu staff, handled by hand.

This is an operating procedure, not legal advice. Statutory deadlines: reply within one month of receiving the request (extendable by two months for complex cases). Ask the DPO when in doubt.

## Before you start

1. Requests arrive at the privacy mailbox (`PRIVACY_CONTACT_EMAIL`, default `privacy@mantu.com`).
2. Log the request: date received, requester, type (access, erasure, objection, correction), deadline.
3. **Verify identity.** Reply to the address in question and ask the requester to answer from it, or confirm by another channel Mantu already trusts. A viewer's email address is what Vision knows, so a message from that address is normally enough. For a request that arrives from a different address or a third party, ask for more.
4. Decide the type. For an objection to tracking, treat it as an erasure of the viewing data unless the DPO says otherwise.

You need an admin account. Every export and erase is written to the audit log with the keyed erase hash of the address, never the address itself.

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
   - `assumptionEntries`: numbers the viewer entered, with the unit and when they were first stored.
   - `championBriefs`: brief text and status, and when it was first stored.
   - `calculatorOpens`: that they opened the calculator, and when.
   - `shareTexts`: excerpts of a screening title and message, 32 characters on either side of each match.
   - `knowledgeChunks`: excerpts of a chunk heading and text, 32 characters on either side of each match.
   - `sourceFields`: excerpts of a knowledge item's author, client and title, 32 characters on either side of each match.
   - `uploadFilenames`, `sourceFileNames`, `videoTitles`, `customerNames`, `versionSourceNames`: the same kind of excerpt for `uploads.filename`, `source_files.name`, `videos.title`, `customers.name` and `video_versions.source_name`.
   - `knowledgeObjects`: R2 keys for an uploaded item the subject owns in the requested tenant. A quote, or having uploaded the file, does not add the object. The erase deletes these objects and no others. The keys are not file bytes.
4. Send it to the requester by a secure channel, to the verified address. Do not attach it to a ticket others can read.
5. Add the sender-side context if asked: who shared the screening (shown in the staff **All screenings** page), and the privacy notice ([privacy-notice.md](privacy-notice.md)).
6. Record the date you replied.

The export holds that address's own rows in full: viewers, view events, view stats, invitations, questions, consents, assumption entries, champion briefs, calculator opens, and the ids of notifications and audit rows. A viewer or invitation row includes the screening title. When that title quotes the address, only the 32 characters on either side of each match are returned, with `…` where the stored text continues. `shareTexts`, `knowledgeChunks`, `sourceFields`, `uploadFilenames`, `sourceFileNames`, `videoTitles`, `customerNames` and `versionSourceNames` are that same excerpt, not the full stored text. The export does not include video files or the R2 bytes behind `knowledgeObjects`.

## Viewers: erase (right to erasure, objection)

1. Export first if the requester also asked for access, and keep a copy to send. The erase collects the knowledge-object keys and deletes those objects. Do not delete the knowledge item first: that removes the rows the erase reads to find the keys.
2. In **Privacy**, type the address, select **Erase data**.
3. Read the dialog. It states what will happen. Retype the address to confirm, then confirm.
4. The result reports how many viewer records were anonymised.

What the erase does (`packages/db/src/repos/privacy.ts`):

- Writes one erase job before it changes anything else. The key is HMAC-SHA256 of the label `privacy.erase:` plus the tenant plus the lowercased address. The address is lowercased and normalised before the HMAC. The HMAC key is an HKDF-SHA-256 subkey of the existing `OTP_PEPPER` Worker secret (salt `vision.privacy.erase.salt.v1`, info `vision.privacy.erase.v1`), not the pepper itself. The stored value is not a plain SHA-256 of the address. Lookup compares that key in constant time inside the tenant. The job stores the R2 keys found at that moment and how many viewer rows were counted. `attempts` on the job counts every run, including a run that stops. A finished job is kept for 24 hours so a repeat still finds it, including a job whose completed time is exactly 24 hours ago: that row is deleted. After that the finished row is deleted, by the next erase and by the daily scheduled job. An open erase job is kept for 7 days. After that the row is deleted, including a finished row whose completed time is missing. The stored R2 keys go with it, so a retry after that window cannot replay them and starts a new job. A delete that fails for one tenant does not stop the purge of the others. The `privacy.erase` audit row is separate and is not deleted with the job. The export audit stores the same keyed hash.
- Changes every D1 row in one batch. The viewer address is anonymised first in that batch. A failure rolls the notification deletes, the outbox deletes and the audit rewrites back with it, so the address is not left in `viewers` after those rows have changed. Search chunk text that quotes the address is rewritten in that same batch, and the FTS mirror follows it. Vectorize deletes run only after that batch commits, using the chunk ids stored on the job. A vector delete that fails is reported and leaves the job open, so the next erase retries those ids. It is not ignored.
- Writes the `privacy.erase` audit row once, in the same step that marks the job complete, and only after the vector deletes succeed. A run that stops leaves the job open and does not write that audit. Run the erase again: it continues the open job, and there is still one completion audit.
- Replaces the address and domain in every screening they watched with `erased`.
- Deletes their viewing timeline (`view_events`), sessions, sign-in codes, invitations and rate-limit counters naming them.
- Deletes assumption entries, calculator opens and champion briefs for that viewer.
- Deletes staff notifications that quote the address (for example a forward alert). Staff lose those entries.
- Rewrites audit entries that quote the address. The audit rows stay: they are a record.
- Rewrites a screening title or message (`shares.title`, `shares.message`) that quotes the address, and leaves the screening.
- Rewrites knowledge chunk text and heading, and a knowledge item's author, client and title, the same way.
- Rewrites `uploads.filename`, `source_files.name`, `videos.title`, `customers.name` and `video_versions.source_name` the same way.
- Rewrites `video_analysis` OCR, summary, chapters and suggestions when they quote the address. The transcript is left as stored.
- Rewrites `detections.text` and `detections.normalized` the same way. The detection row stays.
- Rewrites `search_chunks.text`. The `search_fts` mirror follows that update. Vectorize ids for those chunks are deleted after the batch commits.
- Keeps screening totals (`view_stats`: opens, plays, watch time) with no name attached. A video transcript (`video_analysis.transcript`) is left unchanged on purpose: it belongs to the video, not to the viewer.
- A finished job is not run again. A second call after completion does not write another `privacy.erase` audit.

Things it does not do:

- It deletes only the knowledge objects stored on the erase job (`knowledge/local/<itemId>/original` and `knowledge/local/<itemId>/text.md`). Only an uploaded item the subject owns, in the tenant passed to erase, is deleted. A file someone else owns is kept, even when the text quotes the address or the subject uploaded the file. The quote is redacted. It does not delete video files or source media. It does not delete a knowledge object in another tenant. Knowledge chunk and source redaction is limited to that same tenant.
- It does not erase what Cloudflare Access keeps about the address (sign-in logs, user record). See [Cloudflare Access logs](#cloudflare-access-logs) below and do that step as well.
- It refuses an address that belongs to a staff account ("Staff accounts are managed in Users"). Use the staff procedure below.
- It does not remove the person from a video's content (faces, voice, name in a video). That is a separate request about the video: ask the library admin to review it, and re-process or delete the video if justified.
- It does not touch backups. D1 Time Travel keeps 30 days. If you restore the database, run the erase again for any request completed since the restore point. Keep a list of completed erasures with dates for that purpose.
- Past period analytics can go down afterwards. That is expected.

After the erase: export once more for the same address. It should return no viewer, event, recipient, assumption entry, champion brief or calculator open, and no text that still quotes the address. Reply to the requester, record the date.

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
3. After approval, an admin calls `POST /api/admin/users/<user id>/clear-personal-data`. That aborts the person's pending multipart uploads, deletes those `upload_aborts` rows by `owner_id`, drops sessions, notifications and sign-in codes, and replaces the name and address. Portal erase still returns 409 for a staff address and does not look at those rows. For manual execution without the upload abort, submit the statements below as one D1 batch (replace `<user id>`; try it with `--local --env dev` first). D1 rejects `BEGIN`. A batch is the transaction: a failure rolls every statement back. Do not run the statements one at a time:

```sql
DELETE FROM sessions WHERE user_id = '<user id>';
DELETE FROM notifications WHERE user_id = '<user id>';
DELETE FROM user_roles WHERE user_id = '<user id>';
DELETE FROM access_scopes WHERE user_id = '<user id>';
DELETE FROM scope_decisions WHERE user_id = '<user id>';
DELETE FROM scope_reviews WHERE user_id = '<user id>';
UPDATE scope_reviews SET resolved_by = NULL WHERE resolved_by = '<user id>';
DELETE FROM otp_challenges WHERE email = (SELECT email FROM users WHERE id = '<user id>');
UPDATE users SET email = 'erased-' || id || '@erased.invalid', name = NULL WHERE id = '<user id>';
```

   The user update removes the address the sign-in-code statement looks up, so that statement stays before it. `user_roles` for that account go with it. `access_scopes`, `scope_decisions` and `scope_reviews` are that person's access record and go with the account. A review someone else owns is kept, and `resolved_by` is cleared when it names this account. Save the SQL and the date in the request log. Do not write the person's address into the log.
4. Check the screenings the person created. A personal message can name people (`shares.message`). Edit or revoke if needed.
5. Audit rows keep the opaque user id and shortened IP until they age out at the retention limit. Explain that to the requester.

**Correction.** Staff names and roles are edited in **Users**. The email address is their identity: change it only by creating the new account and disabling the old one.

## Known limits

Vision folds the identity before matching: trim, Unicode NFC, then a full case fold. ASCII letters become lower case. U+0130 and U+0069 U+0307 fold to the same string. U+00DF and U+1E9E both fold to `ss`. Fullwidth letters fold to fullwidth lowercase, not to ASCII. Free text is matched only as a whole address, so `ann@x.com` does not match `joann@x.com` or `ann@x.com.au`. Viewer rows, invitations, sign-in codes and rate-limit keys are matched on that folded identity. The comparison is done in JavaScript over the candidate rows. D1 `lower()` is not used to decide a match.

Not scanned:

- `video_analysis.transcript`. A transcript stays with the video on purpose.
- `videos.description`
- `customers.aliases`
- `source_items.locator`, `source_items.web_url`, `source_items.sector` and `source_items.region`

Viewers, invitations, sign-in codes and rate-limit keys have no tenant column. The match covers that whole list. Embeddings are deleted by id after the D1 batch commits. They are not rewritten. An open erase job older than 7 days is deleted, and the stored object keys go with it.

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
