# Clarify: Company facts register

## Session 2026-11-19

| Question                        | Answer                                                              | Where it is enforced                    |
| ------------------------------- | ------------------------------------------------------------------- | --------------------------------------- |
| Who owns a fact?                | A section. Platform admin may act for any section.                  | `canActForSection`                      |
| When is a fact overdue?         | `reviewDueAt` is before the server clock.                           | `isOverdue`                             |
| How long is a fact kept?        | OPEN (owner). Not deleted here.                                     | No purge statement                      |
| What does an edit keep?         | Previous value, person, time. Audit omits the value and the source. | `company_fact_revisions`, `fact.update` |
| Does a new value stay verified? | No. `verifiedAt` is cleared.                                        | Update path                             |

No further question blocks the slice. Retention stays open and is not given a number.
