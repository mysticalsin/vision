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
 */
export const TRANSCRIBE_MODEL = '@cf/openai/whisper-large-v3-turbo';
export const EMBED_MODEL = '@cf/baai/bge-m3';
export const ANALYSIS_MODEL = '@cf/google/gemma-4-26b-a4b-it';
export const ANALYSIS_FALLBACK_VISION_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
export const ANALYSIS_FALLBACK_TEXT_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

export const EMBED_BATCH_SIZE = 100;
export const EMBED_DIMENSIONS = 1024;

/** Keyframes sent to the analysis model: at most this many, each at most this many bytes (larger ones are skipped). */
export const MAX_FRAMES = 4;
export const MAX_FRAME_BYTES = 1.5 * 1024 * 1024;
