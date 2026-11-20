# Research: In-app GLM-OCR

**Date**: 2026-11-20

## Weights

- `onnx-community/GLM-OCR-ONNX` revision `aea46198f09e3aa2b63422dd234f1cc66afffe52` (2026-03-16). License MIT. The q4f16 files plus the tokenizer and processor configs are the browser set. The full repo also carries other precisions and is not downloaded.
- `PaddlePaddle/PP-DocLayoutV3_onnx` revision `46bbdf188bb0a772c08aed74882ce7e51a8f1ea6`. `inference.onnx` sha256 `45bf71750b00739a41fc209f132eb104a4d6b5bb29483c9078164d8b87cf28ba`, 130502049 bytes. Input `pixel_values` float32 `(1, 3, 800, 800)`, RGB scaled by 1/255, resize without keeping aspect. Outputs `logits`, `pred_boxes`, `order_logits`. Official `draw_threshold` is 0.5. 25 labels are listed in `inference.yml`.
- A resolve of a q4f16 file returns HTTP 302 from `huggingface.co` to `https://us.aws.cdn.hf.co/xet-bridge-us/...`. Those two hosts are the allowlist. No other host was required for that resolve.

## Runtime

- transformers.js merged GLM-OCR support in PR #1582 (`huggingface/transformers.js`, merge `68bad75b1e08607612f3215ff4b0db3987225919`). The prompts in that change are `Text Recognition:` and, for tables, `Table Recognition:`.
- The browser session is WebGPU, dtype `q4f16`. The acceptance session is the CPU execution provider of onnxruntime-node with the same files. `@huggingface/transformers` is the loader in both places so the processor and the greedy decode stay one implementation. The device is the substitution, not the weights.
- q4f16 needs `shader-f16` on WebGPU. A device without it does not load a different dtype. It uses Tesseract.

## Quality

- GLM-OCR's generate path in the published example does not document a confidence score. Token log-probs are read only if the installed transformers.js generate result exposes them. Otherwise `meanLogprob` is null. No cutoff is applied.

## Corpus

- Pages are HTML at 1654 by 2339 CSS pixels (A4 at 200 dpi), then a deterministic skew of 2 to 5 degrees, seeded noise, and JPEG. Handwriting uses Patrick Hand and is labelled a typeface, not a pen scan.
