# Decision record: Send a bid

## Debate

The written answers are what was built. Recorded in `debate.md`.

| Role      | Round 1                                          |
| --------- | ------------------------------------------------ |
| Optimist  | The existing mailer and a confirmation.          |
| Pessimist | OBJECT until Devin or Sentinel signs.            |
| Realist   | Build the answers. That is not their acceptance. |

Devin or Sentinel sign-off: NOT RUN. Sentinel's debate on `776fac94` is CONSENSUS NOT AGREED. Sentinel's debate on `5dfb327c` is CONSENSUS NOT AGREED. S26-6 is answered here: the confirmation does not store an address.

## Known limits

- The audit row keeps the recipient domain and the document hash. It does not keep the local part.
- The confirmation row keeps a keyed SHA-256 of the sorted recipient list. It does not keep an address, and it does not keep the local part. The row is deleted when the send uses it. An expired row is deleted on the next write. Migration `0017` was amended before any remote apply.
- The retention job deletes old audit rows, including `bid.send` and `bid.deleted`, on the same clock as the rest of the audit log.
- Any person who holds `bid` can send a finished bid. This slice does not narrow that.
- A send is one attempt. If the mailer fails, or the provider reports a timeout, the response is 503 and that attempt is not retried.

The pessimist section names ten points. Each has an answer in `debate.md`. This record does not sign that section.

## Commits

- Red: `87031445b77acd48df5e8a0f3dad7a8a7322734d` — failing tests and the spec set.
- Implementation: `82b29af0032b36c2624cd33b83695e9391d28042` — preview, confirm, send, audit.
- Red: `f5463f50ac291f6907ff42193d7a421a32fc6586` — a stored confirmation still contained the address.
- Implementation: `8ac0e6afaf7e50f21cee60c4c7b78977cfc05c16` — keyed hash, delete on use, sweep expired rows.
- This record also moves the browser test to `e2e/send-bid.spec.ts` so it does not run before the empty Bid Pipeline and Company facts checks.

## Test command

`npm run typecheck && npm run lint && npm run format:check && npm test`

Result on the implementation: typecheck 0, lint 0, format 0, test 0.

Unit counts: api 902, web 401, cf 117, core 624, db 108, checks 25. Total 2177.

`npm run security:attack`: 151/151 passed, exit 0.

`uv run pytest` was not re-run. This slice does not change `services/media`.

## QA

Command: `CI=1 npx playwright test e2e/send-bid.spec.ts --retries=0 --workers=1`

The same test was run once under the name `e2e/bids-send.spec.ts` before the rename. Chromium and WebKit. Exit 0.

Recipient: `buyer@test.invalid` only. The message was read from the dev outbox. Nothing was delivered.

Screenshot, synthetic data only:

- `.github/pr-assets/pr-send/send-review-1440-light.png`

QA: PASS

Full suite after the rename: `CI=1 npm run e2e:ci`. Exit 0. 533 passed, 74 skipped, Chromium and WebKit, 9.9 minutes.

## Features touched

- Bid page: typed recipients, review, then send
- `POST /api/bids/:id/send/preview` and `POST /api/bids/:id/send`
- Existing `Mailer` port. No new provider, binding, or from address
- Audit action `bid.send`
- Rate limit: 10 messages per person per hour

## Provider

Cloudflare Email Service, through the existing `Mailer` port, can send a bid as the message body (`to`, `subject`, `html`, `text`). It cannot attach a file. The worker still does not pass the `send_email` binding, and `MAILER` is unchanged. Dev and e2e use the outbox.

Cost of this slice: none. The repo records a domain at about $10 a year and does not record a per-message price. No new spend.

## Retention

Decided by Tony, 19 Nov 2026, 14:15 BRT: "Keep company facts and bids until deleted, same as Knowledge." This slice does not delete bids. The send row is an audit row. The daily job's existing deletion of old audit rows still applies. No new period.

## Verdict

Not graded by the author. A separate reviewer checks the head SHA. Devin or Sentinel have not signed the pessimist section.
