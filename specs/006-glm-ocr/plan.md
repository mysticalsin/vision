# Implementation Plan: In-app GLM-OCR

**Branch**: `cursor/vision-glm-ocr` | **Date**: 2026-11-20 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/006-glm-ocr/spec.md`

## Summary

Measure 60 invented pages with one scorer, keep today's Tesseract path as the fallback, and add a browser reader that runs PP-DocLayout-V3 and GLM-OCR q4f16 after Allow. Weights stay out of git. The acceptance run uses the same files on CPU through onnxruntime-node.

## Technical Context

**Language/Version**: TypeScript on Node 22, the existing Vite app, vitest, Playwright.

**Primary Dependencies**: Existing tesseract.js (unchanged fallback). `@huggingface/transformers` for GLM-OCR (transformers.js PR #1582). `onnxruntime-node` for the CPU acceptance run only. Official `PaddlePaddle/PP-DocLayoutV3_onnx`. No new paid service.

**Storage**: Cache API name `vision-glm-ocr` in the browser, after Allow. Node cache `node_modules/.cache/glm-ocr`, not committed. No D1 or R2 change. The page fact gains an engine id and GLM signals inside the locator JSON that already stores OCR.

**Testing**: vitest for the scorer, the manifest, consent, and the network rule. Playwright stubs the model for the Knowledge UI. The acceptance test runs the corpus.

**Target Platform**: The Knowledge page in the staff app. WebGPU for GLM. CPU onnxruntime-node for the acceptance substitute.

**Performance Goals**: The UI thread stays responsive because recognition is in a worker. A page that exceeds 180000 ms falls back. Seconds per page are measured, not targeted with an invented budget.

**Constraints**: No deploy, no remote migration, no secrets, no weight files in git. Documents do not leave the browser. Thresholds are not loosened.

**Scale/Scope**: One section, 60 benchmark pages, two engines.

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

- **I. Fit the architecture.** The scorer and the quality rules live in `packages/core`. The browser reader is a new module under `apps/web/src/lib/glm/`. `knowledge-ocr.ts` stays the Tesseract engine and is called, not edited into a second reader. No route, table, or unrelated page is reused as a host.
- **II. One rule, one module.** The 80 cutoff stays in `ocr.ts` for Tesseract. GLM low is a separate function. The upload path still has one writer.
- **III. Spec before code.** This directory is the Spec Kit set. `.specify/feature.json` points here.
- **IV. Test first.** Slice A commits a failing GLM acceptance test before the reader exists. Slice B commits failing reader tests before the reader implementation.
- **V. Secrets.** No token, no Hub credential. Downloads are anonymous.
- **VI. Explain the number.** The prompt shows the manifest byte sum. Log-prob has no cutoff. Thresholds are labelled proposed, owner to confirm.
- **VII. Quiet interface.** The prompt is the size and Allow / Not now. The engine is the name. Remove is the button. No tagline.
- **VIII. Allowlist.** Unchanged. Knowledge stays an internal section.
- **IX. No new infrastructure.** Hugging Face is the weight host the owner named. No new cloud, deploy, or migration.
- **X. A rule before a model.** The constitution records the owner's request and this spec. Search and extraction do not call the model.
- **XI. Do not invent.** The log-prob cutoff is OPEN. The 80 scale is not copied onto GLM.

**Post-design re-check**: The page fact grows optional fields. Old rows have no engine and keep the 80 rule. No boundary has to move before this can land. No refactor is waiting.

## Security & data

### Auth

The existing Knowledge section check. A person without it never sees the prompt or the worker.

### Data

The corpus is invented. A stored page gains `engine` and, for GLM, `repeatLoops`, `invented`, and `meanLogprob`. GLM pages do not gain a confidence integer. The weight cache holds model files, not documents.

### Privacy and consent

No download and no Cache API or OPFS write until Allow. Not now keeps Tesseract and writes nothing. Remove deletes `vision-glm-ocr`. Document bytes are not placed on a request.

### Retention

OPEN (owner) for how long the weight cache may sit. The cache is on the device until Remove. Knowledge items stay until an administrator deletes them, as they do today. No new retention period is set.

### Migration

None. Locator JSON grows fields the reader already ignores when absent. No remote migration.

### Audit

No new audit row. The locator must not gain the document body beyond the text the administrator already reviews and saves.

### Provider changes

Hugging Face hosts `huggingface.co` and `us.aws.cdn.hf.co`, Knowledge page only, weight GETs only. A different host is a failure. The model does not receive a document upload.

### Sentinel review

NOT RUN.

## Rollback

Revert the branch. Weights already in a browser cache are removed with Remove, or by deleting the `vision-glm-ocr` cache. No server record is migrated. An administrator deploys a rollback. This plan does not deploy one.

## Test plan

- Scorer unit tests fail before `ocr-score.ts` exists, then pass.
- `scripts/ocr-benchmark/accept.test.ts` fails while no GLM report has been measured.
- Manifest, consent, capability, per-page fallback, and "no document bytes on the network" fail before the reader, then pass.
- Playwright covers Allow, the engine name, cancel, and Remove with the model stubbed.
- `npm run typecheck`, `npm run lint`, `npm test`, and `npm run e2e` are the gates. The new unit tests are repeated. The full unit and end-to-end suites are repeated.

## Project Structure

### Documentation (this feature)

```text
specs/006-glm-ocr/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/ocr-read.md
├── spec.md
├── tasks.md
└── benchmark/
```

### Source Code (repository root)

```text
packages/core/src/knowledge/ocr-score.ts
packages/core/src/knowledge/ocr-quality.ts
packages/core/src/knowledge/glm-weights.ts
scripts/ocr-benchmark/
apps/web/src/lib/glm/
apps/api/src/middleware/security-headers.ts
docs/third-party-licences.md
```

## Complexity Tracking

| Violation                                                        | Why Needed                                                     | Simpler Alternative Rejected Because                                    |
| ---------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------- |
| A model reads scan text, which spec 004 left to Tesseract        | The owner asked for GLM-OCR in the app on 2026-11-20           | Keeping only Tesseract would ignore that request                        |
| `connect-src` is wider on `/knowledge`                           | The weights are fetched in the browser from the pinned hosts   | Bundling 600 MB into the deploy is a weight commit and a larger release |
| CPU onnxruntime-node stands in for WebGPU in the acceptance test | This environment has no WebGPU. The weights are the same files | A browser-only acceptance run cannot be executed here                   |

## Risk class

**Medium.** A third-party model executes on the device, and one page may connect to two Hugging Face hosts. The bytes are hash-pinned, the document is not uploaded, Allow comes first, and failure uses the existing reader. No production access is part of this work.
