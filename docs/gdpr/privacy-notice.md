# Privacy notice (customer-facing)

This is the text a customer sees on the viewer page (`/s/<token>/privacy`, source: `apps/web/src/components/viewer/PrivacyNotice.tsx`), with the short version shown beside the email field. If you change the page, change this file in the same commit. The contact address comes from the `PRIVACY_CONTACT_EMAIL` variable (default `privacy@mantu.com`).

Before this text goes live in a customer-facing channel, the Mantu DPO reviews it. This file is not legal advice.

---

## Short version (verify step)

We keep your email address and what you watch (when you open and play a video, and for how long) so the sender knows the videos were seen, and a shortened IP address to protect access. We keep this for 24 months. Mantu Group is responsible for your data. Read the full privacy notice.

## Privacy notice

How Vision handles your data when you watch a Mantu screening.

### Who is responsible

Mantu Group is the controller of the personal data described here. Vision is the secure video library Mantu uses to share videos with customers.

### What we collect

- The email address you use to open the screening.
- Your viewing activity: when you open the screening, which videos you play, how long you watch, how far you get and when you were last here.
- Viewing activity is recorded only after you allow it in the screening; your choice (allow or no) is kept as a record.
- A shortened IP address (its last part is removed), for security.
- When you sign in, Cloudflare, which runs the sign-in step for us, also sees your email address, your full IP address and your user agent (the details your browser sends about itself), and keeps a log of the attempt. The link you opened is part of that step, so it appears in the log too.
- Whether you were invited directly or opened a link that was forwarded to you. If you opened a forwarded link, the person who shared it is told.
- One session cookie that keeps you signed in to this screening, and a short-lived cookie from Cloudflare (30 minutes) that remembers you passed the sign-in step.

### Why we collect it

So the person who shared the screening can see that the videos were seen, and by whom, and so that we can protect access to the videos: codes sent to your email, limits on repeated attempts, and spotting misuse. Viewing activity is recorded on your permission, which you give or refuse in the screening; protecting access relies on our legitimate interest in sharing work securely with business contacts. If the sender switched the watermark on, your email address also appears faintly over the picture, so a leaked recording can be traced.

### Who sees it

The person who shared the screening, and the Mantu staff who run Vision. Cloudflare hosts the service and runs the email-code sign-in for us under a data processing agreement. We store data in the European Union; requests are handled at the nearest Cloudflare location, which can be outside it, under standard contractual clauses. We do not sell your data or use it for advertising.

### How long we keep it

Viewing activity is deleted after 24 months. Questions and answers are kept for 90 days. Sign-in codes are deleted after 24 hours. Cloudflare keeps its own sign-in log for as long as its own schedule says, which we do not control; ask us if you want it erased. Your session ends when the screening does, or after 7 days.

### Cookies

Two cookies, both strictly necessary: ours keeps you signed in to the screening and Cloudflare's remembers that you completed the sign-in step. There are no tracking or advertising cookies, so there is no cookie banner.

### Your rights and how to reach us

You can ask to see, correct or erase your data, or object to how we use it, and you can complain to your data protection authority. Write to the address in `PRIVACY_CONTACT_EMAIL` (default `privacy@mantu.com`).

---

## Maintainer notes (not part of the notice)

Points where the notice and the system differ or need a decision. Settle them before launch.

1. **Page matches this text (done in Task 26).** `PrivacyNotice.tsx` no longer claims a browser type (the code stores a user agent only for staff sessions, `sessions.user_agent`) and now says whether the viewer was invited or opened a forwarded link, and that the sender is told. The shortened IP for viewers appears in the audit log (`viewer.verify`) and in rate-limit counter keys, not in the viewer tables.
2. **Retention wording (fixed in Task 26).** The daily job now anonymises `viewers` and deletes `share_recipients` and viewer sessions 24 months after their screening ended (see [retention.md](retention.md)). A screening that never expires and is never revoked keeps its audience while it is live; events are still deleted at 24 months.
3. **24 months is a default.** Admins can set it from 1 to 60 months. The page text is fixed at 24. If the setting changes, update the page.
4. **Cloudflare Access (added in the final review).** Wording above covers Zero Trust as a processor of the viewer's email, IP address, user agent and the link; see [processors.md](processors.md). Fill in Cloudflare's log retention period in the register, and then in the notice if the DPO wants it stated.
5. **Invitation emails** carry a one-line version of the same note (`PRIVACY_NOTE.viewer` in `packages/core/src/emails/layout.ts`).
