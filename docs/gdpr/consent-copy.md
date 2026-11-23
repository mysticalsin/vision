# Viewer watch analytics: consent copy (internal note)

What the screening room says and does about optional watch analytics. The code is the reference:
`packages/core/src/rooms.ts` (`analyticsAllowed`), `apps/api/src/routes/public-share.ts` (`/consent`, `/events`),
`apps/web/src/components/viewer/ConsentChoice.tsx`, `apps/web/src/components/viewer/PrivacyNotice.tsx`.

## Behaviour

- Watch analytics are on for every screening. There is no setting to record without asking.
- Every verified viewer is asked once per policy version (`viewer-analytics-v1`). Until they choose, nothing optional
  leaves the browser and the server drops any event it receives (same 204 answer).
- **Allow:** opens, plays, progress, pauses and completion are recorded and show in the screening's analytics.
- **No, thanks:** nothing optional is recorded. Watching and questions work exactly the same. If this denial follows
  an earlier allow, the viewing activity already stored for this viewer on this screening is erased (the watch
  events and the per-video totals). Another viewer's history on the same screening stays.
- They can withdraw or allow again at any time, from the room, in one click. Withdrawing stops future tracking and
  erases that viewer's past watch history on that screening. Each choice is a new receipt (`viewer_consents`). Past
  receipts are not edited. The latest one applies. The erasure, the new receipt, and one audit row are saved
  together, receipt first. The audit row (`viewer.watch_erasure`) stores a SHA-256 hash of the viewer id, how many
  watch events and totals were removed, and the time. It does not store the email or the viewer id. If that audit
  row cannot be written, the denial is not saved and the history stays until a later denial succeeds. Allow does
  not write this row. Posting the same denial again does not write it again.
- Posting the choice that is already the latest receipt does not add a row. Allow posts are limited to 30 per
  viewer per hour; over that an allow answers 429 `rate_limited`, the same shape as the other viewer limits. A
  withdrawal does not use that budget and is not refused by it.
- Essential records do not wait for the choice: who verified on the link and when (`viewers`, sessions,
  `viewer.verify` audit), playback grants and the questions a viewer sends.
- The tab's own playlist ticks (`sessionStorage` key `vision.watched`) never leave the browser.

## Copy

Heading: "Share how you watch?"

Body: "With your permission, {sender} sees which videos you opened and how far you watched. Saying no changes nothing
else: you can still watch every video and ask questions. You can withdraw this at any time."

Buttons, equal weight, nothing pre-selected: "No, thanks" and "Allow".

After a choice, the prompt is gone. One button remains and nothing else: "Withdraw" when they allowed, "Allow" when
they refused. If that save fails: "Your choice was not saved."

If saving the first choice fails: "Your choice was not saved. Nothing optional is recorded until it is."

Privacy notice: "Viewing activity is recorded only after you allow it in the screening. If you withdraw that
permission, we erase the viewing activity already stored for you on that screening, the numbers you entered, the mark that you opened the room, and any champion-brief text, and we replace your last visit time with the time you said no. Your choice (allow or no) is
kept as a record. We also record that the erasure happened: a one-way hash of the viewer id, how many viewing
rows were removed, and the time, without your email address or the viewer id. You can withdraw that permission
at any time." and "Viewing activity is recorded on your permission,
which you give or refuse in the screening; protecting access relies on our legitimate interest in sharing work
securely with business contacts."
