# Decision record: Bid Pipeline generator

## Debate

CONSENSUS: AGREED in round 2 of 3. Recorded in `debate.md`.

| Role      | Round 1 | Round 2 |
| --------- | ------- | ------- |
| Optimist  | OBJECT  | AGREE   |
| Pessimist | OBJECT  | AGREE   |
| Realist   | OBJECT  | AGREE   |

The blocks that changed the plan: a register field fills only when the fact is verified and not overdue; citations are sliced by the server and stay within 500 characters; always-validate fields are written only by validate; only Buyer, Need, Scope and Context are labels; knowledge passages are read only when the caller holds `knowledge`.

## Commits

- Red: `00a381f43ae1b236ea2fbf12e3b0db67119bb224` — failing tests and the spec set.
- Implementation: `9aac11fffa30478411c019a5153a2b033cefc783` — the generator.

## Test command

`npm run typecheck && npm run lint && npm run format:check && npm test`

Result on the implementation: typecheck 0, lint 0, format 0, test 0.

Unit counts: api 898, web 401, cf 117, core 621, db 108, checks 25. Total 2170.

`uv run pytest` in `services/media`: 75 passed, exit 0.

`npm run security:attack`: 151/151 passed, exit 0.

## QA

Command: `CI=1 npx playwright test e2e/bids.spec.ts --retries=0 --workers=1`

Browsers: Chromium and WebKit. Exit 0. The bid test passed on both.

Screenshots, synthetic data only:

- `.github/pr-assets/pr-bids/bids-empty-1440-light.png`
- `.github/pr-assets/pr-bids/bids-pdf-1440-light.png`
- `.github/pr-assets/pr-bids/bids-pdf-375-dark.png`
- `.github/pr-assets/pr-bids/bids-docx-1440-light.png`
- `.github/pr-assets/pr-bids/bids-scan-review-1440-light.png`
- `.github/pr-assets/pr-bids/bids-scan-1440-light.png`

QA: PASS

Full suite: `CI=1 npm run e2e:ci`. Exit 0. 531 passed, 74 skipped, Chromium and WebKit, 9.9 minutes.

## Features touched

- Bid Pipeline list, new bid, and the draft
- RFP text through the existing Knowledge read path
- Access: `bid` is required. The owner section is required to validate.
- Audit actions `bid.create`, `bid.validate`, `bid.export`, `bid.share`, `bid.deleted`
- Recognition script policy on `/bids`

## Retention

Decided by Tony, 19 Nov 2026, 14:15 BRT: "Keep company facts and bids until deleted, same as Knowledge."

Bids stay until someone deletes them. The daily retention job does not delete them. There is no new period. Delete is explicit, permanent, and audited. It removes the bid, and the field and share rows go with it. The caller must be able to act for every field owner section, the same check a fact uses. Someone who holds Bid Pipeline but not those sections is refused and the bid stays. A missing id, another tenant, or a bid that is already gone answers 404. The screen asks first.

## Known limits

The uploaded RFP stays in Knowledge after the bid is deleted. Delete does not remove that file.

## Share

Share in this slice does not send mail. It records `/bids/:id` for a person who holds `bid`. Export and share answer 409 while a field is still open.

Sending a generated bid to an outside client is not this change.

## Verdict

Not graded by the author. A separate reviewer checks the head SHA. The author does not treat that review as their own grade.
