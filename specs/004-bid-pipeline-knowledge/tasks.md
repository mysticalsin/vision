# Tasks: Bid Pipeline knowledge

**Input**: Design documents from `/specs/004-bid-pipeline-knowledge/`

**Prerequisites**: plan.md, spec.md

**Tests**: A failing test preceded the image and scan behaviour. The page and end-to-end checks cover the rest.

## Phase 1: Store

- [x] T001 [US1] Worker test that a text upload stores and the same bytes do not. `apps/api/test/knowledge-upload.test.ts`
- [x] T002 [US1] Upload route, parsers, and migration `0011_knowledge`.
- [x] T003 [US2] Failing Worker test for an image and a textless PDF. `apps/api/test/knowledge-ocr.test.ts`
- [x] T004 [US2] Store reviewed text, confidence, and the low mark without a new table.

## Phase 2: Screens

- [x] T005 [US1] One drop zone, a file picker, and paste, with a status per file. `apps/web/src/components/admin/KnowledgeUpload.tsx`
- [x] T006 [US2] Browser recognition, lazy, files under `/assets/tesseract`. `apps/web/src/lib/knowledge-ocr.ts`
- [x] T007 [US3] Search hits return the passage. `apps/api/test/knowledge-passage.test.ts`
- [x] T008 [US4] Show and delete with a confirmation. `apps/web/src/routes/admin/knowledge-item.tsx`
- [x] T009 List, create, show, and delete go through `knowledgeResource`. `apps/web/src/lib/knowledge.ts`
- [x] T010 The staff label is Knowledge, on its own. `apps/web/src/components/shell/nav.ts`

## Phase 3: Record

- [x] T011 Constitution amendment for principles X and XI. `.specify/memory/constitution.md`
- [x] T012 Decision log. `specs/004-bid-pipeline-knowledge/decisions.md`
- [x] T013 Cut the chained kind line and the internal name on the load error.
- [x] T014 Cutoff 80, keep-until-deleted, and language detection. `packages/core/src/knowledge/ocr.ts`, `packages/core/src/retention.ts`
- [x] T015 Rebased onto the access change. Migration 0011 grants Admin `knowledge` and no other seeded role. The routes return 403 without it and 200 with it. The nav item is /knowledge. Not /bids/knowledge.
