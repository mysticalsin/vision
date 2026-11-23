# Analysis: Retention run audit and declined tracking

**Spec**: [spec.md](./spec.md)

**Plan**: [plan.md](./plan.md)

**Constitution**: `.specify/memory/constitution.md` version 1.0.3, amended to 1.0.4 for the statement cap

## Findings

- The audit table fits. Actor type `system` exists. Metadata is a JSON document. No migration.
- The false notice is the same sentence in the API route, the page placeholder, and one changelog line. The fix is one constant and those three call sites.
- The declined figures are nulls rendered as dashes in `ViewerTable`. The screening test pins the dashes. That pin moves to the label.
- The statement cap is the only constitution tension. It is recorded in the plan and amended, not left as a silent overrun.

## Coverage

| Requirement            | Test                                                                      |
| ---------------------- | ------------------------------------------------------------------------- |
| FR-001, FR-002, FR-004 | Worker test on a successful run with two buyers                           |
| FR-003                 | Worker test on a failing delete whose message quotes an address and an id |
| FR-005, FR-006         | API test and page test                                                    |
| FR-007                 | Page test and Playwright at 375 px                                        |

No requirement is untested. No task lacks a requirement.
