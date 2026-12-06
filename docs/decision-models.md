# System One Decision & Extraction Models (Cloudflare Clef, Clairic & Kev)

Vision pairs its generative analysis model (`@cf/google/gemma-4-26b-a4b-it`, which writes titles, summaries, chapters, and prose) with **Cloudflare's System One models** — non-autoregressive models that score typed questions and extract span-grounded entities in a single pass with calibrated probabilities and `$0` output-token billing.

## Architecture

During `step.do('analyze')` in [`pipeline.ts`](../packages/core/src/pipeline.ts), three specialized models run **in parallel** (`Promise.all`) so System One adds zero latency to the primary step:

1. **Generative (`@cf/google/gemma-4-26b-a4b-it`)** — writes title, summary, chapters, language, and initial candidate organisations.
2. **Decision Triage (`@cf/cloudflare/clef-omni` -> `@cf/cloudflare/clef-flash` -> `@cf/cloudflare/clef`)** — evaluates `contains_customer_identity`, `review_risk`, `service_line`, `offer`, and per-use-case `noul` questions:
   - Short MP4/WebM clips (≤ 60 s, ≤ 12 MiB) are passed natively to **`@cf/cloudflare/clef-omni`** (30B MoE / 3B active, 64k context, ZDR, `$0.15/M` input, `$0` output), which watches at 2 fps with synchronized soundtrack.
   - Longer videos pass up to 4 evenly spaced 180 s MP3 audio chunks alongside the 4 JPEG keyframes to **`@cf/cloudflare/clef-omni`**, catching spoken client names Whisper mistranscribed.
   - If audio/video is absent or `clef-omni` is unavailable, [`WorkersAiDecisionModel`](../packages/cf/src/ai/decision.ts) steps down cleanly to `@cf/cloudflare/clef-flash` (`$0.038/M` input) and `@cf/cloudflare/clef` (`$0.24/M` input), down to text-only mode.
3. **Span-Grounded Extraction (`@cf/cloudflare/clairic` -> `@cf/cloudflare/clairic-flash`, preview)** — extracts a `list` of mentioned organisation names with exact character `spans` in [`extraction.ts`](../packages/core/src/ai/extraction.ts). Each span is mapped back to its exact `speech` / `screen` source and `[mm:ss]` offset and merged with Gemma 4's candidates so missed client mentions are never silently dropped.
4. **Per-Organisation Calibration (`@cf/cloudflare/clef-flash`)** — scores every merged candidate organisation (`org_0`, `org_1`, ...) for calibrated `p(is_customer)` so [`detectCustomers`](../packages/core/src/detection/detect.ts) surfaces real probabilities instead of a fixed constant.

Every System One stage is **fail-soft** (`pipeline.decision_skipped`, `pipeline.extraction_skipped`): if any decision or extraction model errors, analysis preserves Gemma 4's output and the fail-closed human review gate in [`canPublish`](../packages/core/src/publish.ts) is never weakened.

## Providers & Configuration

| Variable | Values | Default | Notes |
| --- | --- | --- | --- |
| `DECISION_PROVIDER` | `workers-ai`, `kev`, `fake`, `off` | `workers-ai` (when `AI_PROVIDER=workers-ai`), `fake` (when `AI_PROVIDER=fake`) | Production default uses `@cf/cloudflare/clef-omni` + `@cf/cloudflare/clef-flash` + `@cf/cloudflare/clef` (ZDR, zero extra infra). `kev` calls `POST ${DECISION_ENDPOINT}/v1/systemone` with `Authorization: Bearer ${DECISION_API_KEY}` and `redirect: 'error'` (HTTPS + 16+ char key required in production). |
| `EXTRACTION_PROVIDER` | `workers-ai`, `fake`, `off` | `workers-ai` (when `AI_PROVIDER=workers-ai`), `fake` (when `AI_PROVIDER=fake`) | Production default uses `@cf/cloudflare/clairic` with fallback to `@cf/cloudflare/clairic-flash` (preview, ZDR, `$0.10/M` input, `$0` output, fail-soft). Set `EXTRACTION_PROVIDER=off` to disable independently. |

## Fine-Tuning a Custom Decision Model from Vision Reviews

Every time an admin confirms/dismisses detections and publishes a video under `customers` or `anonymised`, Vision accumulates domain-specific ground truth in the shared Clef / `jaredpalmer/kev` System One format.

1. **Export labelled JSONL** (admin-only, `Cache-Control: private, no-store`):
   ```bash
   curl -H "Cookie: vision_session=..." \
     "https://<your-vision-origin>/api/admin/decision-dataset?limit=2000" \
     -o vision-kev-dataset.jsonl
   ```
   The exporter reuses the exact production state and question builders (`buildDecisionState`, `buildVideoTriageQuestions`, `buildOrgCustomerQuestions`) so fine-tuning has zero train/serve skew.

2. **Split, fine-tune, calibrate, and deploy with `jaredpalmer/kev`** (or Cloudflare's Clef fine-tuning platform):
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
