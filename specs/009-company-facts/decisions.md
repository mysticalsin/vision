# Decision log: company facts

## Fixes

- One resource client for list, read, create, update and verify.
  - Those are one fact. Splitting the client would hide that one change touches all of them.
- Leave access on the section engine.
  - `canActForSection` is the check. The route does not also call `can(role, action)`.
- Do not add `@refinedev/core`.
  - The methods are the data-provider shape. React Query is already the cache.
- The source is text on the fact, not a second knowledge row.
  - A rate may be entered before any file is in the store. The value still has to occur in that text.

## Kept special cases

- `verifiedAt` clears when the value changes. A review date is independent of verification.
- Platform admin may edit a fact without holding its owner section. The Admin role already holds every section. A custom role with only platform admin needs `bid` as well, or the pipeline route is 404.
- Retention is not implemented. The owner has not set a period.
- A fact the caller cannot manage is 404, the same status and body as a missing id.
  - 403 told the caller that the row exists. Another tenant id was already 404. The column check `review_due_at > 0` stays.
- Revisions go with the fact through `ON DELETE CASCADE`.
  - The delete batch does not delete `company_fact_revisions` itself. The foreign key does that when the fact row goes, in the same statement, and the `fact.deleted` audit row is in that batch. A second delete of the revisions stayed green when it was removed, so it did not pin anything.
- Uniqueness includes the owner section.
  - Facts are visible per section. A section must not be blocked by, or learn about, a fact it cannot see. A duplicate inside the caller's own section is still 409. 0015 is edited in place because it has not been applied to production. No new migration.

## Not done

Nothing here fills a proposal or calls a model.
