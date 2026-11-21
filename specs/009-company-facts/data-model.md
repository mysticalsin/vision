# Data model: Company facts register

## Fact

| Field                | Rule                                                                     |
| -------------------- | ------------------------------------------------------------------------ |
| id                   | ULID                                                                     |
| tenantId             | `local`, the same tenant as an upload                                    |
| company              | `mantu` or `amaris`                                                      |
| kind                 | `fact`, `rate_card` or `skill`                                           |
| subject              | 1 to 200 characters. Unique with tenant, company, kind and owner section |
| value                | 1 to 4000 characters. Must occur in `source`                             |
| source               | 1 to 8000 characters                                                     |
| ownerSection         | A section from the access list                                           |
| verifiedAt           | Null until verified. Cleared when the value changes                      |
| reviewDueAt          | Epoch milliseconds. Overdue when it is before now                        |
| createdBy, updatedBy | User id                                                                  |
| createdAt, updatedAt | Epoch milliseconds                                                       |

## Revision

Written only when the value changes.

| Field         | Rule                      |
| ------------- | ------------------------- |
| id            | ULID                      |
| factId        | The fact                  |
| previousValue | The value before the edit |
| changedBy     | The user                  |
| changedAt     | Epoch milliseconds        |

## Audit

`fact.create`, `fact.update`, `fact.verify`. Metadata is company, kind and owner section. Not the value. Not the source.
