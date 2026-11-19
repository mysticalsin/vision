# Plan: Send a bid

## Done when

- A person with `bid` reviews the recipients and the exact text, then sends.
- Without that confirmation, the mailer is not called.
- A yellow field still returns 409, and send uses that same check.
- The message is the bid document only.
- Each sent message writes one append-only audit row: who, when, recipient domain, document hash.
- The 11th message in an hour is 429 and is not sent.
- A mailer error is not retried.
- QA uses a `.invalid` recipient and the dev outbox.

## Provider

The existing provider is Cloudflare Email Service, through `CloudflareEmailMailer` and the `Mailer` port (`to`, `subject`, `html`, `text`). That call can send a bid as the message body. It cannot attach a file, so this slice does not attach the RFP, a Knowledge item, or a PDF.

`apps/api/src/worker.ts` does not pass the `send_email` binding or a from address. `MAILER=cloudflare` fails at startup until those exist. This plan does not add a binding, a from address, a domain, or a provider, and it does not change `MAILER`.

Dev and e2e keep `DevOutboxMailer`, which writes `dev_outbox` and does not open a network connection. Tests and QA pass only `.invalid` recipients, so nothing is delivered.

Cost: this change spends nothing. The repo records a domain at about $10 a year at Cloudflare Registrar and describes Email Service as open beta. It does not record a per-message price. No new spend is added here. Production delivery still depends on the domain onboarding already written in `docs/custom-domain-and-email.md`, which this slice does not do.

## Data shape

No new table and no migration. The audit action is `bid.send`. Metadata is `{ domain, documentHash }`. The local part and the body are not stored.

The document is the title, the company label, then each template field as a label and a value, in template order. The hash is SHA-256 of that UTF-8 text. The HTML part is the same text, escaped, with no link and no image.

Recipients are an array of at most five emails, typed by the person. Duplicates are refused.

## Files

- `packages/core/src/bids/send.ts` — document, hash, recipient parsing, message.
- `packages/core/src/rate-limit.ts` — 10 sends per person per hour.
- `packages/core/src/audit.ts` — `bid.send`.
- `packages/core/src/access/bids.ts` — `/send` and `/send/preview` require `bid`.
- `apps/api/src/routes/bid-draft.ts` — preview and send on the existing mailer.
- `apps/web/src/routes/bid.tsx` — typed recipients, review, then send.
- `e2e/bids-send.spec.ts` — `.invalid` only.

## Steps

1. Failing tests for the document, the 409, the missing confirmation, the audit row, the limit, and the single attempt.
2. Build the document and the two routes. Preview does not send. Send checks the hash, then the limit, then calls `mailer.send` once per recipient.
3. On a throw, stop. Do not call `send` again and do not continue the list.
4. The page shows the review only after the server returns the text. Send posts that hash.

## Failing test

`packages/core/src/bids/send.test.ts` imports `./send.js` before the module exists.

`apps/api/test/bid-send.test.ts` expects 409 while a field is open, and expects the mailer to stay idle without a matching hash.

## Risks

- A client could skip the review. The server rebuilds the document and refuses a missing or stale hash.
- A fact source or a Knowledge id could ride along. The document is labels and values only.
- A retry loop could send twice. The loop calls `send` once per recipient and aborts on the first throw.
- The existing daily job deletes old `audit_log` rows. This slice does not add a purge and does not exempt `bid.send`.

## Test command

`npm run typecheck && npm run lint && npm run format:check && npm test`

QA: `CI=1 npx playwright test e2e/bids-send.spec.ts --retries=0 --workers=1`

## Security and data

### Authentication and authorization

The existing `/api/bids` gate. Without `bid`, preview and send are 404. No finer section is added.

### What is sent

The bid document described above, to the addresses in that request. Nothing is read from Knowledge, facts, or users to choose an address.

### Retention

Decided by Tony, 19 Nov 2026, 14:15 BRT: "Keep company facts and bids until deleted, same as Knowledge." This slice does not delete bids. The send row follows the audit log that already exists, including that log's existing deletion. No new period is invented.

### Migration

None.

### Audit

One row per message that `mailer.send` accepted. Actor and time come from the existing audit entry. Metadata is the domain and the hash.

### Provider changes

None. The existing `Mailer` port. See Provider above.

### Sentinel review

NOT RUN. The pessimist section in `debate.md` is waiting for Devin or Sentinel.

## Rollback

Do not deploy this plan. An admin deploys. Reverting the commit removes the routes. Rows already written in `audit_log` stay; this slice has no delete for them.

## Test plan

The failing tests named above, then the e2e on Chromium and WebKit with `buyer@test.invalid`. Anything not run is NOT RUN until the decision record says otherwise.
