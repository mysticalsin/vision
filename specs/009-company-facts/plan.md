# Implementation Plan: Company facts register

**Branch**: `009-company-facts` | **Date**: 2026-11-19 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/009-company-facts/spec.md`

## Done when

- A person who holds `bid` and the owner section can store a Mantu fact, an Amaris rate card and a skill, and the value occurs in the source.
- A value that does not occur in the source is refused and no row is written.
- `GET /api/bids/facts` is 404 without `bid`. Creating in a section the caller does not hold is 403. An id the caller cannot manage is 404, the same body as an unknown id.
- Overdue facts (`reviewDueAt` before the server clock) are listed for that owner section, and for platform admin.
- A value edit keeps the previous value and the person, clears `verifiedAt`, and the audit metadata does not contain the value or the source.
- Migration 0015 applies. Its down drops only `company_facts` and `company_fact_revisions`. `role_sections` and `knowledge_fts` stay.
- `/bids/facts` shows "No company facts" and one "New fact" control. An overdue fact the caller owns is listed.

## TEST COMMAND

`npm run typecheck && npm run lint && npm run format:check && npm test`

UI proof, after the screen exists: `npm run e2e:ci`

Media proof, unchanged by this slice: `uv run pytest` in `services/media`

## Summary

One register of Mantu and Amaris facts, rate cards and skills. Domain rules live in `packages/core`. Rows live in D1 via migration 0015. HTTP lives under `/api/bids/facts`, behind the existing `bid` gate, then the owner section. The screen is `/bids/facts`, reached from the Bid Pipeline nav. The client is one resource with `getList`, `getOne`, `create` and `update`. No model call and no new infrastructure. A fact may prefill a later draft only when it is verified and not overdue. That rule is `registerFillBlock` in this slice. The draft itself is the next slice.

## Technical Context

**Language/Version**: TypeScript on Node 22, React 19, Cloudflare Workers

**Primary Dependencies**: Existing Hono API, Drizzle and D1, React Query. No `@refinedev` package.

**Storage**: D1 tables `company_facts` and `company_fact_revisions` from migration `0015_company_facts`. No R2. No new binding.

**Testing**: Vitest in `packages/core` for the rules. Vitest in the Worker for the routes, the audit row and the migration. Vitest in jsdom for the page. Playwright for the screen on Chromium and WebKit.

**Target Platform**: The staff web app and the Worker API.

**Performance Goals**: The register is a short list. No search index.

**Constraints**: No new binding, no paid API, no remote migration, no deploy. Fixtures use TEST names. Retention is not invented.

**Scale/Scope**: Two companies, three kinds, one screen with a list, a create form and a fact page.

## Constitution Check

- Fits the existing ports. Domain rules in `packages/core`. Persistence in `packages/db`. HTTP in `apps/api`. UI in `apps/web`.
- No second writer for privacy, consent, retention, or the access engine. The owner check is `canActForSection` in the access module.
- Tests are written to fail before the register exists.
- The audit row has no value and no source text.
- Copy is the control and the fact. The screen does not add a tagline.
- No new infrastructure.
- A model is not called.
- Retention is OPEN (owner) and is not filled in.

## Security & data

### Auth

`/api/bids/facts` requires a signed-in person who holds `bid`. Without `bid` the answer is 404, the same as the rest of Bid Pipeline. Create, update and verify then require the fact's owner section or `platform.admin`. Creating in a section the caller does not hold is 403. An id the caller cannot manage is 404, the same body as an unknown id.

### Data

A fact stores the company, the kind, the subject, the value, the source, the owner section, `verifiedAt` and `reviewDueAt`. The value is a substring of the source. The page shows those fields. It does not invent a company, a rate, or a person.

### Privacy and consent

None. This is a staff register. It does not record a viewer.

### Retention

OPEN (owner). This slice does not delete facts and does not add them to the daily purge. No period is stated in the product.

### Migration

`0015_company_facts` creates the two tables. The down file drops them. No remote migration is run from this plan. 0012, 0013 and 0014 are not used.

### Audit

`fact.create`, `fact.update` and `fact.verify` record the actor, the action, the fact id, the company, the kind and the owner section. They do not record the value or the source.

### Provider changes

None. No model and no external host.

### Sentinel review

NOT RUN.

## Rollback

Production target: Worker version `352143d3`, deployment `7c2f965b`, built from main `021fae89`. An administrator deploys that. This plan does not.

Migration 0015 rolls back with `packages/db/down/0015_company_facts.sql`. The tables are new. The down migration drops `company_fact_revisions` and `company_facts`, so it removes only company-facts data.

## Screens

|               | Before                                                                                                                                                                 | After                                                                                                                                                                                          | Kept                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Fact page     | A missing fact said "Not found" twice, as a heading and again in an alert. After delete, focus jumped to the top of the page and the browser requested the deleted id. | The message is the heading once, with "Back to company facts". Focus moves to the next fact, otherwise the previous one, otherwise the Company facts heading. The deleted id is not requested. | Cancel leaves the fact. The register list still uses an alert for a failed load. |
| ConfirmDialog | Closing the question left focus on the page body.                                                                                                                      | Focus returns to the button that opened it, including Cancel and Escape.                                                                                                                       | The question stays open while the request runs and when it fails.                |
| PageHeader    | A 200-character subject with no spaces overflowed the title.                                                                                                           | The title wraps inside the page. The heading can take focus after the last fact is deleted.                                                                                                    | One h1 per page.                                                                 |

## Test plan

- Core tests for the source check, the overdue rule and the owner check. Command: `npx vitest run src/facts/register.test.ts` in `packages/core`.
- Worker tests for create, overdue, revision, 403, 404 and the audit row. Command: `npx vitest run test/facts.test.ts` in `apps/api`.
- Migration up and down. Command: `npx vitest run test/facts-migration.test.ts` in `apps/api`.
- Page tests for the empty register, an overdue fact, and the previous value.
- `npm run e2e` covers the screen on Chromium and WebKit.

## Project Structure

```text
specs/009-company-facts/
├── spec.md
├── plan.md
├── tasks.md
├── clarify.md
├── analyze.md
├── research.md
├── data-model.md
├── decisions.md
├── contracts/facts.md
└── checklists/requirements.md

packages/core/src/facts/register.ts
packages/core/src/access/roles.ts
packages/db/migrations/0015_company_facts.sql
packages/db/down/0015_company_facts.sql
packages/db/src/repos/facts.ts
apps/api/src/routes/facts.ts
apps/web/src/lib/facts.ts
apps/web/src/routes/facts.tsx
apps/web/src/routes/fact-new.tsx
apps/web/src/routes/fact.tsx
```

**Structure Decision**: The web app layout above. `factsResource` exposes `getList`, `getOne`, `create`, `update` and `verify`. That is the data-provider shape. `@refinedev/core` is not installed. React Query is already the cache.

## Complexity Tracking

| Violation | Why Needed                                                 | Simpler Alternative Rejected Because         |
| --------- | ---------------------------------------------------------- | -------------------------------------------- |
| None      | The resource methods are functions on the existing client. | A Refine runtime would be a second UI stack. |
