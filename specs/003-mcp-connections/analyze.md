# Analyze: MCP Connections and Privacy Settings

**Date**: 2026-11-18
**Spec Kit**: v1.4.0 analyze, read-only
**Inputs**: constitution, spec.md, clarify.md, plan.md, research.md, data-model.md, contracts/, tasks.md, inventory.md, decisions.md
**Constitution**: `.specify/memory/constitution.md` version 1.0.1, same text as `constitution.md`

## Verdict

The set matches Tony's settled consent and retention rulings. No constitution gate fails. Open decisions are items 1 to 6 and 9 only.

## Findings

| ID  | Severity | Where                             | Finding                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | -------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | Info     | inventory, PR #7                  | The rule is that a Deny or a withdrawal stops future tracking and erases that viewer's past watch history. Main on `df6f62c4` still leaves the earlier event in place. That is a known gap, closed by PR #7 (`cursor/vision-consent-withdrawal`). The Privacy and security page depends on that pull request and surfaces the module. It does not delete the rows itself, and it does not describe the gap as the rule. |
| A2  | Info     | inventory, `retention.ts`         | Buyer questions, calculator entries, and champion-brief text are kept 90 days and then removed by a scheduled purge. Calculator and champion-brief rows follow that rule once they exist. Main has no question purge and does not store the other two. The job is a separate change. This specification records the target and does not add the job.                                                                    |
| A3  | Low      | spec US2, data-model allowed uses | Allowed uses are stored and FR-022 says nothing calls them. That is intentional. The card must not imply meeting prep is live.                                                                                                                                                                                                                                                                                          |
| A4  | Low      | plan production transport         | The fetch adapter is allowed in production when an administrator presses Test, and the allowlist starts empty, so a press cannot leave the building until a host is added. Tests still use the fake. A later run must not add a test that dials out.                                                                                                                                                                    |
| A5  | Info     | numbering                         | `specs/` did not exist on `df6f62c4`. `003` was free. `001` and `002` are unused on this commit.                                                                                                                                                                                                                                                                                                                        |
| A6  | Info     | tasks T048                        | A route that deletes a connection is deferred. Disable is the way to stop one. This change does not add the route.                                                                                                                                                                                                                                                                                                      |

No duplicate writers for consent, retention, domains, or audit. No secret in the contracts' response examples except the request field named `token`, which the contract forbids in responses. Example hosts are `wiki.example.com` and `mcp.example.test`.

## Coverage

| Story                          | Requirements                                   | Tasks     |
| ------------------------------ | ---------------------------------------------- | --------- |
| US1 List                       | FR-001, FR-002, FR-003                         | T015–T018 |
| US2 Add                        | FR-004, FR-005, FR-006, FR-012                 | T019–T022 |
| US3 Test and status            | FR-009, FR-010, FR-011, FR-012                 | T023–T027 |
| US4 Sources and client-facing  | FR-007, FR-008                                 | T028–T029 |
| US5 Privacy shell              | FR-013, FR-016                                 | T030–T031 |
| US6 Cookies                    | FR-014, FR-015, SC-007                         | T032–T034 |
| US7 Access and email           | FR-017                                         | T035–T038 |
| US8 Retention, consents, audit | FR-016, FR-018, FR-019, FR-020, FR-021, SC-008 | T039–T044 |

FR-012 is exercised in T019 (create audit) and T023 (test audit). T014 adds the action names those tests will look up.

FR-022 (no workflow calls a connection) has no positive task that starts a workflow, which is the right shape. There is no meeting-prep caller to delete.

## Constitution

All nine principles pass. Detail is in `plan.md` Constitution Check. Complexity Tracking is empty.

## Ambiguity scan

| Category           | Status                                                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Functional scope   | Clear. MVP is stories 1–8. V2 and V3 are listed.                                                                                               |
| Roles              | Clear. Admin only.                                                                                                                             |
| Data model         | Clear for new tables. Existing tables unchanged.                                                                                               |
| UX empty and error | Clear for the connection list and the consent list.                                                                                            |
| Security           | Clear. Token write-only, allowlist fail-closed, client-facing unsettable.                                                                      |
| Consent behaviour  | Clear. A Deny or a withdrawal stops future tracking and erases that viewer's past watch history. The page depends on PR #7. See A1.            |
| Retention          | Clear. Buyer questions, calculator entries, and champion-brief text are 90 days, then a scheduled purge. The job is a separate change. See A2. |
| External servers   | Clear. None seeded. Reachability unknown.                                                                                                      |
| Metrics            | Clear. Milliseconds, epoch milliseconds, months, "Never", "not returned".                                                                      |

## Metrics the UI must not invent

- A connection with no test shows last success "Never", not a duration of zero.
- `elapsedMs` is the test call, not a sync age. There is no sync in the MVP. The card's "last request" is `lastRequestAt`.
- Retention months for view events and the audit log are the saved setting, or the default 24 when the stored value is illegal, and the part says which. Buyer questions are 90 days, then a scheduled purge. Calculator entries and champion-brief text are 90 days, then deleted fully, once those records exist.
- Consent "no" is a stored false, not the absence of a row. Absence of a row means they have not chosen.

## Recommendation

Stop this run at the spec. The next run starts at T003, red. It does not reimplement consent erasure or the 90-day purge. Consent erasure lands in PR #7. The purge is a separate change. Open decisions are items 1 to 6 and 9.
