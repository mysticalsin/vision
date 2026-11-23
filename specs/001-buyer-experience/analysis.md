# Specification Analysis Report

**Feature**: `specs/001-buyer-experience`
**Spec**: spec.md
**Plan**: plan.md
**Tasks**: tasks.md
**Constitution**: `.specify/memory/constitution.md` 1.0.0
**Analyzed**: 2026-11-12, again after Devin rejected `d63528d2` and Gate 8 failed the screens.
**Mode**: This update checks FR-032, FR-034, and FR-037 against the spec, the plan, and the tasks. Brief text on the screening detail is the existing staff read. It is not a new permission. FR-031 remains the new authorization surface.

## Specification Analysis Report

| ID  | Category | Severity | Location(s) | Summary          | Recommendation |
| --- | -------- | -------- | ----------- | ---------------- | -------------- |
| —   | —        | —        | —           | No open finding. | —              |

Sentinel's nine conditions are FR-021 through FR-029. Each has a failing test before the implementation that satisfies it.

| Condition                                            | Requirement | Failing test | Implementation after that test |
| ---------------------------------------------------- | ----------- | ------------ | ------------------------------ |
| Reserved purge budget, leftover ages, existing alert | FR-021      | T031         | T028                           |
| Immutable clock and content-free first-seen key      | FR-022      | T032, T008   | T009, T028                     |
| Server-side authz on the verified session            | FR-023      | T033         | T015                           |
| Errors and exception logs carry no content           | FR-024      | T034         | T015                           |
| Transactional delete and no resurrection             | FR-025      | T035         | T028                           |
| `Cache-Control: private, no-store`                   | FR-026      | T036         | T015                           |
| Named `synthetic` flag on approve, bind, and read    | FR-027      | T037         | T011                           |
| Live rows, indexes, Time Travel residual             | FR-028      | T027, T038   | T028, T039                     |
| Release inserts no outbox, notification, or email    | FR-029      | T020, T040   | T021                           |

The statement budget was re-counted from `packages/core/src/retention.ts`: 1 + (11 × 80) + 8 = 889. The shared budget of 10 is gone. Nine reserved statements bring the worst case to 898. Two statements stay unused. A hard stop refuses a statement past 898.

**Coverage Summary Table:**

| Requirement Key | Has Task? | Task IDs                           | Notes                                                              |
| --------------- | --------- | ---------------------------------- | ------------------------------------------------------------------ |
| FR-001          | Yes       | T004, T005, T010, T011, T012, T013 | Unavailable until a synthetic template and proof exist             |
| FR-002          | Yes       | T004, T005, T010, T011             | Cleared proof only                                                 |
| FR-003          | Yes       | T010, T012, T013                   | Recorded caveats shown                                             |
| FR-004          | Yes       | T008, T009, T014, T015             | In-range save                                                      |
| FR-005          | Yes       | T008, T014, T015                   | Out-of-range refusal                                               |
| FR-006          | Yes       | T014, T016, T017                   | Unknown, no invented number                                        |
| FR-007          | Yes       | T014, T015, T020, T022             | Hidden from the other buyer                                        |
| FR-008          | Yes       | T014, T015                         | No watch event                                                     |
| FR-009          | Yes       | T014, T015, T026, T027, T028       | 90 days from first store, then full delete                         |
| FR-010          | Yes       | T002, T003, T020, T021             | Draft, one release, no send                                        |
| FR-011          | Yes       | T020, T021, T022, T023             | Who can see the brief                                              |
| FR-012          | Yes       | T004, T005, T010, T020             | Rights block hides evidence                                        |
| FR-013          | Yes       | T018, T019                         | Metric on the screening                                            |
| FR-014          | Yes       | T014, T025, T027                   | Who may ask, answer, or confirm is unchanged                       |
| FR-015          | Yes       | T010, T011, T037                   | Synthetic only, on write and on read                               |
| FR-016          | Yes       | T026, T028, T031                   | One function, three concerns, reserved budgets                     |
| FR-017          | Yes       | T027, T028                         | Row, derived brief text, object key, cache                         |
| FR-018          | Yes       | T027, T028, T035                   | Erasure is immediate and idempotent with the purge                 |
| FR-019          | Yes       | T027, T028, T034                   | Counts and names only                                              |
| FR-020          | Yes       | T029, T030                         | Privacy notes state the 90-day full delete                         |
| FR-021          | Yes       | T031, T028                         | Per-concern reserve, leftover ages, existing alert                 |
| FR-022          | Yes       | T008, T009, T032                   | Immutable clock, in-place upsert, first-seen key                   |
| FR-023          | Yes       | T033, T015                         | Session, not the share token; re-check share state                 |
| FR-024          | Yes       | T034, T015                         | Errors and exception logs                                          |
| FR-025          | Yes       | T035, T028                         | One batch, in-flight save cannot resurrect                         |
| FR-026          | Yes       | T036, T015                         | `private, no-store` on success and error                           |
| FR-027          | Yes       | T037, T011                         | Column `synthetic` on the template and the story                   |
| FR-028          | Yes       | T027, T028, T038, T039             | Indexes, no FTS for this text, 30-day backup residual              |
| FR-029          | Yes       | T020, T021, T040, T045, T046       | No outbox, notification, or email row                              |
| FR-030          | Yes       | T045, T046                         | Approve and bind on the screening page                             |
| FR-031          | Yes       | T070, T071                         | Synthetic flag set on the upload that creates the story            |
| FR-038          | Yes       | T070, T071                         | No later write can mark a real story synthetic                     |
| FR-032          | Yes       | T062, T063                         | Staff see a draft and release only that draft                      |
| FR-033          | Yes       | T047, T048                         | A buyer can start a draft; status is separate                      |
| FR-034          | Yes       | T049, T050, T064, T065, T068, T069 | Local range, distinct buyers, isolated metric and brief-list error |
| FR-035          | Yes       | T051, T052                         | Poster title and Watching as at narrow width                       |
| FR-036          | Yes       | T053, T054                         | Consent before the player in focus order                           |
| FR-037          | Yes       | T060, T061, T059                   | No problem room, and no videos-gone headline, while a video plays  |
| SC-001          | Yes       | T014, T015                         | Save and refuse                                                    |
| SC-002          | Yes       | T016, T017                         | Unknown and no extra number                                        |
| SC-003          | Yes       | T018, T019, T064, T065             | Unit, distinct buyers, windows, empty, error                       |
| SC-004          | Yes       | T010, T012, T060, T061             | No problem room while a video plays                                |
| SC-005          | Yes       | T020, T021, T040                   | Release sends nothing and inserts nothing a sender would deliver   |
| SC-006          | Yes       | T014, T015                         | Refusal of analytics still allows a save                           |
| SC-007          | Yes       | T026, T027, T028, T031, T032, T035 | Purge, reserve, clock, race, no content in the log                 |
| SC-008          | Yes       | T033, T034, T036                   | Forwarded link, other buyer, revoked or expired share, no-store    |

**Constitution Alignment Issues:**

- No requirement, plan section, or task relaxes a portfolio principle or a Vision rule.
- The constitution already says buyer questions are kept 90 days, then purged. FR-021 through FR-025 say how that purge keeps the clock and does not starve a concern.
- Sentinel's review of `7d096dc4` was ACCEPT WITH CONDITIONS. This delta writes the conditions. It is not itself a second review. tasks.md forbids starting implementation until that delta is reviewed. That is a gate, not a missing section.
- Owner answers stay quoted in spec.md Clarifications. The first-stored clock remains labeled as a reading of those sentences. The nine conditions are Sentinel's, recorded as requirements, not as new words from Tony.

**Unmapped Tasks:**

- T001 checks that no dependency, cron, or binding is added.
- T024 adds the inventory row in `docs/state-machines.md` during implementation.
- T025 runs the quickstart.
- T041 and T042 are the down migration for `0007`. The plan requires it before any production apply. It is not a functional requirement of the buyer room.

**Metrics:**

- Total Requirements: 38 functional requirements, plus 8 success criteria (46 keys in the table)
- Total Tasks: 71 (T001–T071)
- Coverage % (requirements with at least one task): 100 (38/38 FR, 8/8 SC)
- Ambiguity Count: 0
- Duplication Count: 0
- Critical Issues Count: 0
- High Issues Count: 0
- Medium Issues Count: 0
- Low Issues Count: 5 (recorded above; none changes the plan)

## Next Actions

- Critical issues: none. High issues: none. Medium issues: none.
- Low residuals, recorded in tasks.md and not treated as a plan change:
  - T034 covers the 400 path. T055 forces the 500 and asserts the body and the log.
  - The Worker error-rate alert is not in `apps/api/wrangler.jsonc` or the CI workflows. The runbook says it must be on for `retention.overdue`. No alerter was added.
  - Another member's screening returns the existing 404, which the test asserts. The Q&A said 403. The plan does not name the status.
  - T035's red run is in the proof log. The committed test landed after the purge commit.
  - The down-migration assertion is in `packages/core` because workerd cannot read `packages/db/down`. The SQL file is not applied.
- The open is recorded when the available room is read. The metric says "save" and "room". The watch report's Opens stays the video-open count.
- Do not merge. Do not deploy. Do not apply `0007` or `0008` remotely. `0006` is the connection tables already on main. Do not run `/speckit-implement`.
- Do not add a cron, a binding, an alerter, or other infrastructure. The overdue signal uses the log and the failure path `runRetention` already has. FR-031 adds no new permission constant. It reuses `video.write` and story ownership.
