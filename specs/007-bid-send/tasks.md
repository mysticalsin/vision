# Tasks: Send a bid

- [x] T001 Failing core test for the document, the hash, and recipient parsing. Test: `packages/core/src/bids/send.test.ts`.
- [x] T002 Failing API test: 409 while yellow, no send without the hash, one audit row, the 11th is 429, a throw is one attempt. Test: `apps/api/test/bid-send.test.ts`.
- [x] T003 Document, message, and recipient parsing in `packages/core/src/bids/send.ts`.
- [x] T004 `bid.send` audit action, `bid` gate for the two paths, and 10 per hour.
- [x] T005 Preview and send routes on `deps.mailer`. No retry and no attachment.
- [x] T006 Bid page: typed recipients, review, then send. No address book.
- [x] T007 E2E on Chromium and WebKit with `buyer@test.invalid` only.
- [x] T008 Decision record after the gates. Sign-off stays NOT RUN.
