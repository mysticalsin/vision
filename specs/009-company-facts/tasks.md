# Tasks: Company facts register

**Input**: Design documents from `/specs/009-company-facts/`

**Prerequisites**: plan.md, spec.md

**Tests**: A failing test precedes the register. Tests are not optional.

## Phase 1: Rules

- [ ] T001 [US1] Failing core test for the source check, the two companies, the overdue rule and the owner section. `packages/core/src/facts/register.test.ts`
- [ ] T002 [US1] Domain rules in `packages/core/src/facts/register.ts` and `canActForSection` in `packages/core/src/access/roles.ts`

## Phase 2: Store

- [ ] T003 [US1] Failing Worker test for create, overdue, revision, 403, 404 and the audit row. `apps/api/test/facts.test.ts`
- [ ] T004 [US1] Failing migration test. `apps/api/test/facts-migration.test.ts`
- [ ] T005 [US1] Migration `0015_company_facts`, down migration, and `packages/db/src/repos/facts.ts`
- [ ] T006 [US1] Routes under `/api/bids/facts` in `apps/api/src/routes/facts.ts`

## Phase 3: Screen

- [ ] T007 [US2] Failing page test for the empty register and an overdue fact. `apps/web/test/facts-route.test.tsx`
- [ ] T008 [US2] List, create and fact pages. `apps/web/src/routes/facts.tsx`, `fact-new.tsx`, `fact.tsx`
- [ ] T009 [US3] The fact page shows the previous value and who changed it.
- [ ] T010 The nav item is Company facts, under Bid Pipeline, for the `bid` section. `apps/web/src/components/shell/nav.ts`

## Phase 4: Record

- [ ] T011 Spec, plan, tasks, clarify, analyze. `specs/009-company-facts/`
- [ ] T012 Decision log. `specs/009-company-facts/decisions.md`
- [ ] T013 Changelog entry for the register.
