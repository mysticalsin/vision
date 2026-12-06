# System One Decision Models (Clef & Kev)

Vision pairs its generative analysis model (`@cf/google/gemma-4-26b-a4b-it`, which writes titles, summaries, chapters, and extracts candidate organisation names) with a **System One decision model** that answers typed classification, scoring, and yes/no questions in a single forward pass with calibrated probabilities and `$0` output-token generation.

## Architecture

- **Port (`@vision/core`)**: [`DecisionModel`](../packages/core/src/ai/decision.ts) uses the TypeSafe System One protocol (`noul`, `choice`, `score`), shared 1:1 by Cloudflare Workers AI Clef and [`jaredpalmer/kev`](https://github.com/jaredpalmer/kev) (`POST /v1/systemone`).
- **Pipeline (`@vision/core`)**: During `step.do('analyze')` in [`pipeline.ts`](../packages/core/src/pipeline.ts):
  1. Video triage (`contains_customer_identity`, `review_risk`, `service_line`, `offer`, and per-use-case `noul` questions) runs **in parallel** with `deps.ai.analyze(...)` — adding zero wall-clock latency to the primary step.
  2. When candidate organisations are extracted, a single System One pass scores each organisation (`org_0`, `org_1`, ...) for calibrated `p(is_customer)` so [`detectCustomers`](../packages/core/src/detection/detect.ts) surfaces real probabilities instead of a fixed constant.
  3. Both stages are **fail-soft**: if the decision model is unavailable, analysis falls back cleanly to the generative output and the fail-closed human review gate in [`canPublish`](../packages/core/src/publish.ts) is never weakened.

## Providers & Configuration

| `DECISION_PROVIDER` | Adapter | Default | Notes |
| --- | --- | --- | --- |
| `workers-ai` | `WorkersAiDecisionModel` | When `AI_PROVIDER=workers-ai` | Runs `@cf/cloudflare/clef-flash` (9B, Vision up to 4 frames, Zero Data Retention, `$0.038/M` input, `$0` output) with automatic fallback to `@cf/cloudflare/clef` (27B) and text-only mode. Zero extra infra. |
| `kev` | `HttpKevDecisionModel` | Opt-in | Calls `POST ${DECISION_ENDPOINT}/v1/systemone` with `Authorization: Bearer ${DECISION_API_KEY}` and `redirect: 'error'`. Requires `https://` `DECISION_ENDPOINT` and `DECISION_API_KEY` (16+ chars) in production. |
| `fake` | `FakeDecisionModel` | When `AI_PROVIDER=fake` | Deterministic offline model for local dev and E2E tests (forbidden in production). |
| `off` | Disabled | — | Skips decision scoring; pipeline runs generative-only analysis. |

## Fine-Tuning a Custom Kev Model from Vision Reviews

Every time an admin confirms/dismisses detections and publishes a video under `customers` or `anonymised`, Vision accumulates domain-specific ground truth.

1. **Export labelled JSONL** (admin-only, `Cache-Control: private, no-store`):
   ```bash
   curl -H "Cookie: vision_session=..." \
     "https://<your-vision-origin>/api/admin/decision-dataset?limit=2000" \
     -o vision-kev-dataset.jsonl
   ```
   The exporter reuses the exact production state and question builders (`buildDecisionState`, `buildVideoTriageQuestions`, `buildOrgCustomerQuestions`) so fine-tuning has zero train/serve skew.

2. **Split, fine-tune, calibrate, and deploy with `jaredpalmer/kev`** (outside this repo, using the `kev-finetune` skill):
   ```bash
   python3 scripts/split_data.py vision-kev-dataset.jsonl --out data/vision
   modal run scripts/kev_modal.py::train --data data/vision --name vision-v1 --init-from jaredpalmer/kev-4b
   modal secret create kev-serve-key KEV_API_KEY=$(openssl rand -hex 24)
   KEV_SERVE_SECRET=kev-serve-key KEV_SERVE_RUN=vision-v1 modal deploy scripts/kev_modal.py
   ```

3. **Switch Vision to the fine-tuned endpoint** (zero code changes):
   ```bash
   wrangler secret put DECISION_API_KEY
   # Set in wrangler.jsonc or Worker vars:
   # DECISION_PROVIDER=kev
   # DECISION_ENDPOINT=https://<org>--kev-serve.modal.run
   # DECISION_MODEL=kev-latest
   ```
