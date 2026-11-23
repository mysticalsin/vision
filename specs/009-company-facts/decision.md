# Decision record: Company facts register

## Debate

CONSENSUS: AGREED in round 2 of 3. Recorded in `debate.md`.

| Role      | Round 1 | Round 2 |
| --------- | ------- | ------- |
| Optimist  | OBJECT  | AGREE   |
| Pessimist | OBJECT  | AGREE   |
| Realist   | OBJECT  | AGREE   |

The block that changed the plan: a fact is eligible for a later draft only when it is verified and the review date is not overdue. This slice enforces that rule as `registerFillBlock` and does not fill a draft.

## Commits

- Red: `2820365aa4c694c41a973de54e89e320103a3374` — failing tests and the spec set.
- Implementation: `041a9e3ae05a8a14ac8164ee282934a0b30ee8c4` — the register.

## Test command

`npm run typecheck && npm run lint && npm run format:check && npm test`

Result on the implementation commit: typecheck 0, lint 0, test 0.

`npm run format:check` passes at this commit.

Unit counts: api 896, web 399, cf 117, core 614, db 108, checks 25. Total 2159.

`uv run pytest` in `services/media`: 75 passed, exit 0.

## QA

Command: `CI=1 npx playwright test e2e/facts.spec.ts --retries=0 --workers=2`

Browsers: Chromium and WebKit. Exit 0. 5 passed.

Screenshots, synthetic data only:

- `.github/pr-assets/pr-facts/facts-empty-1440-light.png`
- `.github/pr-assets/pr-facts/facts-new-1440-light.png`
- `.github/pr-assets/pr-facts/facts-previous-1440-light.png`
- `.github/pr-assets/pr-facts/facts-overdue-1440-light.png`
- `.github/pr-assets/pr-facts/facts-overdue-375-dark.png`

QA: PASS

Full suite: `CI=1 npm run e2e:ci`. Exit 0. 529 passed, 74 skipped, Chromium and WebKit, 10.2 minutes.

## Features touched

- Company facts register (new)
- Bid Pipeline navigation
- Access: `bid` hides the route (404). The owner section or platform admin is required to write (403).
- Audit actions `fact.create`, `fact.update`, `fact.verify`, `fact.deleted`

## Hard delete

Tony decided: "Add delete for company facts in this version".

- HARD delete. The fact row and its `company_fact_revisions` rows are removed atomically in one batch. There is no tombstone.
- An audit record `fact.deleted` is written in that same batch. It holds the fact id, the actor id, the tenant id and the time only. No subject, value or source text.
- Revisions are removed with the fact. A previous value explains a fact that still exists. After a hard delete that value would be personal data with nothing left to explain, so the rows go in the same batch. If the audit insert fails, the batch rolls back and the fact and its revisions stay.
- A deleted fact cannot prefill a bid. `registerFillBlock` is `missing` when the fact is gone, and the register does not list it.
- A fact is kept until someone who can manage it deletes it. Deletion is permanent.

The delete debate is in `debate.md`. Sentinel and Inspector have not signed it.

## Retention

Decided by Tony, 19 Nov 2026, 14:15 BRT: "Keep company facts and bids until deleted, same as Knowledge."

Facts stay until someone deletes them. The daily retention job does not delete them. There is no new period and no new delete path in this slice. Sending a bid to an outside client is not this change.

## Verdict

Not graded by the author. A separate reviewer checks the head SHA. The author does not treat that review as their own grade.
