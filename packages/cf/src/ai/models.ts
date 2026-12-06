/**
 * Workers AI model ids. Verified 2026-11-03 against developers.cloudflare.com (no Cloudflare login available;
 * Task 28 re-verifies each with `wrangler ai models`).
 *
 * TRANSCRIBE_MODEL: whisper-large-v3-turbo
 *   Docs: https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/
 *   Input: `audio` is a base64 string (or {body, contentType}); optional `task`, `language`, `vad_filter`,
 *   `initial_prompt`, `prefix`, `beam_size`, `condition_on_previous_text`, ... We send base64 + `vad_filter`
 *   and let the model detect the language.
 *   Output: `{ text, word_count, segments: [{start, end, text, ...}], vtt, transcription_info: {language,
 *   language_probability, duration, duration_after_vad} }`; segment `start`/`end` are SECONDS from the chunk start.
 *
 * EMBED_MODEL: bge-m3
 *   Docs: https://developers.cloudflare.com/workers-ai/models/bge-m3/
 *   Input: `{ text: string | string[] }` (batch = array). 1024-d output confirmed by the AI Search supported-models
 *   table (https://developers.cloudflare.com/ai-search/configuration/models/supported-models/). The page states
 *   no maximum batch size, so we cap at 100 texts per call (EMBED_BATCH_SIZE) as the plan requires. Output is
 *   `{ shape: [n, 1024], data: number[][] }`; the adapter asserts both count and dimension.
 *
 * ANALYSIS_MODEL: gemma-4-26b-a4b-it (Google, Cloudflare-hosted, Zero data retention, Vision + structured outputs)
 *   Docs: https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/
 *   Replaced `@cf/moonshotai/kimi-k2.6`, which Cloudflare deprecated/retired on 2026-11-20.
 *   256k context window, 4B active MoE (fast and 10x cheaper than kimi-k2.6), accepts data-URI `image_url` parts,
 *   OpenAI-compatible `response_format`, and `chat_template_kwargs: { enable_thinking: false }`.
 *
 * ANALYSIS_FALLBACK_VISION_MODEL: llama-4-scout-17b-16e-instruct (Meta, Cloudflare-hosted, Vision, ZDR, 131k context)
 *   Docs: https://developers.cloudflare.com/workers-ai/models/llama-4-scout-17b-16e-instruct/
 *   Non-reasoning multimodal fallback if the primary vision model errors or rejects the request.
 *
 * ANALYSIS_FALLBACK_TEXT_MODEL: llama-3.3-70b-instruct-fp8-fast (Meta, Cloudflare-hosted, JSON Mode, ZDR, 24k context)
 *   Docs: https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/
 *   Final text-only fallback using transcript + OCR screen text if multimodal image inference fails.
 *
 * DECISION_OMNI_MODEL: clef-omni (Cloudflare System One decision model, 30B MoE / 3B active, Audio + Video + Vision, ZDR, 64k context)
 *   Docs: https://developers.cloudflare.com/workers-ai/models/clef-omni/
 *   Accepts native MP3/WAV audio clips (up to 4 x 300s) and MP4/WebM video clips (up to 2 x 60s at 2 fps + soundtrack)
 *   alongside text and images ($0.15/M input, $0 output).
 *
 * DECISION_MODEL: clef-flash (Cloudflare System One decision model, 9B, Vision up to 4 frames, ZDR, 24k context)
 *   Docs: https://developers.cloudflare.com/workers-ai/models/clef-flash/
 *   Answers 1..64 typed questions (`noul`, `choice`, `score`) in one forward pass with calibrated probabilities
 *   ($0.038/M input, $0 output). Wire-compatible with `jaredpalmer/kev` (`POST /v1/systemone`).
 *
 * DECISION_FALLBACK_MODEL: clef (Cloudflare System One decision model, 27B, Vision up to 4 frames, ZDR, 65k context)
 *   Docs: https://developers.cloudflare.com/workers-ai/models/clef/
 *   Higher-capacity fallback when `clef-flash` is unavailable or rejects a request.
 *
 * EXTRACTION_MODEL: clairic (Cloudflare System One extraction model, 27B, Vision + PDFs, ZDR, 65k context, preview)
 *   Docs: https://developers.cloudflare.com/workers-ai/models/clairic/
 *   Extracts typed fields (`text`, `number`, `date`, `list`) with exact source character spans and confidence ($0.10/M input, $0 output).
 *
 * EXTRACTION_FALLBACK_MODEL: clairic-flash (Cloudflare System One extraction model, Vision + PDFs, ZDR, 65k context, preview)
 *   Docs: https://developers.cloudflare.com/workers-ai/models/clairic-flash/
 */
export const TRANSCRIBE_MODEL = '@cf/openai/whisper-large-v3-turbo';
export const EMBED_MODEL = '@cf/baai/bge-m3';
export const ANALYSIS_MODEL = '@cf/google/gemma-4-26b-a4b-it';
export const ANALYSIS_FALLBACK_VISION_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
export const ANALYSIS_FALLBACK_TEXT_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const DECISION_OMNI_MODEL = '@cf/cloudflare/clef-omni';
export const DECISION_MODEL = '@cf/cloudflare/clef-flash';
export const DECISION_FALLBACK_MODEL = '@cf/cloudflare/clef';
export const EXTRACTION_MODEL = '@cf/cloudflare/clairic';
export const EXTRACTION_FALLBACK_MODEL = '@cf/cloudflare/clairic-flash';

export const EMBED_BATCH_SIZE = 100;
export const EMBED_DIMENSIONS = 1024;

/** Keyframes sent to the analysis, decision, and extraction models: at most this many, each at most this many bytes. */
export const MAX_FRAMES = 4;
export const MAX_FRAME_BYTES = 1.5 * 1024 * 1024;
