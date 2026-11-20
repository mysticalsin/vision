# Tasks: In-app GLM-OCR

**Input**: Design documents from `/specs/006-glm-ocr/`

**Prerequisites**: plan.md, spec.md

**Tests**: A failing test precedes the behaviour it pins.

## Phase 1: Spec

- [x] T001 Constitution amendment for the GLM-OCR use. `.specify/memory/constitution.md`
- [x] T002 Spec, plan, research, data model, contract. `specs/006-glm-ocr/`

## Phase 2: Slice A, red

- [x] T003 Failing scorer tests. `packages/core/src/knowledge/ocr-score.test.ts`
- [x] T004 Failing GLM acceptance test, before any GLM reader. `scripts/ocr-benchmark/accept.test.ts`

## Phase 3: Slice A, measurement

- [x] T005 Scorer and threshold constants. `packages/core/src/knowledge/ocr-score.ts`
- [x] T006 Invented 60-page corpus and renderer. `scripts/ocr-benchmark/`
- [x] T007 Tesseract baseline report committed. `specs/006-glm-ocr/benchmark/tesseract-baseline.json`
- [x] T008 Acceptance test still fails with no GLM measurement.

## Phase 4: Slice B, red

- [x] T009 Failing tests for the manifest, consent, capability, per-page fallback, and document bytes off the network.

## Phase 5: Slice B, reader

- [x] T010 Weight manifest and host allowlist. Mismatch refuses the file.
- [x] T011 Knowledge-page `connect-src` for the two hosts only.
- [x] T012 Allow prompt, Cache API, Remove.
- [x] T013 Worker, progress, cancel, timeout, Tesseract fallback per page.
- [x] T014 Engine name on each page. GLM low signal with no invented confidence.
- [x] T015 Licence notices.
- [x] T016 CPU acceptance run on the pinned weights. Thresholds unchanged. The measured run does not pass them.

## Phase 6: Gates

- [ ] T017 Typecheck, lint, new tests repeated, full unit and end-to-end suites repeated.
