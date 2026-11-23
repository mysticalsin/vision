# Privacy notice (customer-facing)

This is the text a customer sees on the viewer page (`/s/<token>/privacy`, source: `apps/web/src/components/viewer/PrivacyNotice.tsx`), with the short version shown beside the email field. If you change the page, change this file in the same commit. The contact address comes from the `PRIVACY_CONTACT_EMAIL` variable (default `privacy@mantu.com`).

Before this text goes live in a customer-facing channel, the Mantu DPO reviews it. This file is not legal advice.

---

## Short version (verify step)

We keep your email address, and what you watch is kept only after you allow it (when you open and play a video, and for how long), so the sender knows the videos were seen, and a shortened IP address to protect access. We keep this for 24 months. Mantu Group is responsible for your data. Read the full privacy notice.

## Privacy notice

How Vision handles your data when you watch a Mantu screening.

### Who is responsible

Mantu Group is the controller of the personal data described here. Vision is the secure video library Mantu uses to share videos with customers.

### What we collect

- The email address you use to open the screening.
- Your viewing activity: when you open the screening, which videos you play, how long you watch, and how far you get.
- Viewing activity is recorded only after you allow it in the screening. If you withdraw that permission, we erase the viewing activity already stored for you on that screening, the numbers you entered, the mark that you opened the room, and any champion-brief text, and we replace your last visit time with the time you said no. Your choice (allow or no) is kept as a record. We also record that the erasure happened: a one-way hash of the viewer id, how many viewing rows were removed, and the time, without your email address or the viewer id. You can withdraw that permission at any time.
- A shortened IP address (its last part is removed), for security.
- Your last visit time, kept with the access and sign-in data. It updates on each sign-in and, if you allow tracking, while you watch.
- When a separate sign-in provider sends the code, our sign-in provider also sees your email address, your full IP address and your user agent (the details your browser sends about itself), and keeps a log of the attempt. The link you opened is part of that step, so it appears in the log too. Otherwise Vision sends the code itself.
- Whether you were invited directly or opened a link that was forwarded to you. If you opened a forwarded link, the person who shared it is told.
- __Host-vision_session: Staff session. 7 days, or 8 hours idle. __Host-vision_viewer: Viewer session. Until the screening ends, or 7 days. Our sign-in provider's cookie: Sign-in. Kept for as long as our sign-in provider is configured to keep it. That last cookie is listed only when a separate sign-in provider sends the code.

### Why we collect it

So the person who shared the screening can see that the videos were seen, and by whom, and so that we can protect access to the videos: codes sent to your email, limits on repeated attempts, and spotting misuse. Viewing activity is recorded on your permission, which you give or refuse in the screening; protecting access relies on our legitimate interest in sharing work securely with business contacts. If the sender switched the watermark on, your email address also appears faintly over the picture, so a leaked recording can be traced.

### Who sees it

The person who shared the screening, and the Mantu staff who run Vision. Video files are stored in the European Union. A sign-in code is sent by Vision, unless a separate sign-in provider is in use for that step. You can ask us for the agreements that cover people who process data for us. We do not sell your data or use it for advertising.

### How videos are prepared

When a video is prepared for the library, its speech, its on-screen text and a few frames are sent to our AI provider. Vision stores the transcript, summary and chapters with the video, and stores search embeddings of that text. Vision does not set how long the provider keeps that material, or whether the provider uses it to train a model.

### How long we keep it

Viewing activity is deleted after 24 months. Sign-in codes are deleted after 24 hours. Questions you ask, numbers you enter in the calculator, and champion-brief text are kept for 90 days and then deleted fully. A backup copy can remain for up to 30 days; after a restore we delete that content again, and we apply any erasure done since the restore, before the screening is served. Our sign-in provider keeps its own sign-in log for as long as its own schedule says, which we do not control, and only when that provider sends the code; ask us if you want it erased. Your session ends when the screening does, or after 7 days.

### Cookies

Strictly necessary cookies only. __Host-vision_session: Staff session. 7 days, or 8 hours idle. __Host-vision_viewer: Viewer session. Until the screening ends, or 7 days. Our sign-in provider's cookie: Sign-in. Kept for as long as our sign-in provider is configured to keep it. That last cookie is listed only when a separate sign-in provider sends the code. Watch tracking waits until you choose Allow. There are no tracking or advertising cookies, so there is no cookie banner.

### Saved in this browser

Nothing is saved in this browser until you click Allow. No, thanks or a withdrawal removes it. The viewer session cookie stays.

- vision.watched: How far you got in a video during this visit. It stays in this browser and is not sent to us.
- vision.reel: The videos you picked for a reel during this visit. It stays in this browser and is not sent to us.
- vision-theme: The light or dark theme for staff pages. It stays in this browser.
- vision.uploads: Where an interrupted staff upload should resume. It stays in this browser.

### Your rights and how to reach us

You can ask to see, correct or erase your data, or object to how we use it, and you can complain to your data protection authority. Write to the address in `PRIVACY_CONTACT_EMAIL` (default `privacy@mantu.com`).

---

## Maintainer notes (not part of the notice)

Points where the notice and the system differ or need a decision. Settle them before launch.

1. **Page matches this text (done in Task 26).** `PrivacyNotice.tsx` no longer claims a browser type (the code stores a user agent only for staff sessions, `sessions.user_agent`) and now says whether the viewer was invited or opened a forwarded link, and that the sender is told. The shortened IP for viewers appears in the audit log (`viewer.verify`) and in rate-limit counter keys, not in the viewer tables.
2. **Retention wording (fixed in Task 26).** The daily job now anonymises `viewers` and deletes `share_recipients` and viewer sessions 24 months after their screening ended (see [retention.md](retention.md)). Buyer questions, calculator entries, and champion-brief text are deleted fully after 90 × 24 hours by that same job. A screening that never expires and is never revoked keeps its audience while it is live; events are still deleted at 24 months.
3. **24 months is a default.** Admins can set it from 1 to 60 months. The page text is fixed at 24. If the setting changes, update the page.
4. **Cloudflare Access (added in the final review).** Wording above covers Zero Trust as a processor of the viewer's email, IP address, user agent and the link; see [processors.md](processors.md). Fill in Cloudflare's log retention period in the register, and then in the notice if the DPO wants it stated.
5. **Invitation emails** carry a one-line version of the same note (`PRIVACY_NOTE.viewer` in `packages/core/src/emails/layout.ts`).
