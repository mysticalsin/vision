# Knowledge

Knowledge is its own section, `knowledge`, labelled Knowledge. It is not under Bid Pipeline and it is not /bids/knowledge. The page is /knowledge. Migration 0011 grants it to Admin only and removes the unused section ids that 0010 stored. Other roles see it when an admin gives them that section. An item stays until an administrator deletes it. The daily retention job does not expire it.

Recognition hosts every language file in naptha/tessdata `4.0.0_best_int` at `806cd9adc8c6e8abc11c782db1818c990576bebc`, except `osd`, which detects the script and is not a language. That is 123 language files. With `osd`, the build fetches 124 files, 210,201,128 bytes. The guesser picks one of those 123 from the text. A guess that is not one of them falls back to the script's bootstrap file. Only that one file is loaded.

## What runs without a model

Parsing, deduplication, chunking, metadata, search and field extraction are rules and libraries.

- PDF, DOCX, XLSX, PPTX, TXT and MD are read with unpdf, mammoth and JSZip. The same file bytes do not add a version.
- A PDF page with a usable text layer keeps that text. The layer is the source.
- PNG, JPEG, and a PDF page with no usable text layer are read in the browser with Tesseract before the file is saved. The person sees the text and the confidence, and can correct the text. A page under 80 is stored with `low` set. It is not treated as settled text.
- The Worker does not run OCR. There is no OCR binding and no paid OCR API.
- Chunks are heading-sized pieces of the stored text. Search is FTS5 with BM25. A hit is the passage itself: the item, the chunk, the character span and the provenance.

No language-model call is added in this change.

## Where a model comes later

Two later steps need judgment, so they are the ones that should call a model:

- Drafting a proposal from passages this search already returned.
- Checking a claim against the exact span that was quoted.

Storing a file, reading its text, and finding a passage do not need that judgment. Those stay on the rules above. The model, when it is added, should quote a span this store can point at. It should not be the thing that extracts the text.

## OCR in the browser

Tesseract.js (Apache-2.0) runs in a same-origin Web Worker. The worker script and the LSTM wasm glue come from the installed `tesseract.js` packages. Every language file, including the script detector, is downloaded at build time from naptha/tessdata commit `806cd9adc8c6e8abc11c782db1818c990576bebc`, path `4.0.0_best_int`, which is the set tesseract.js asks for. `scripts/tessdata.manifest.json` lists each name, size, and sha256. `node scripts/fetch-tessdata.mjs` checks the cache, downloads only a mismatch, and refuses a file that does not match. The files land in `apps/web/dist/assets/tesseract` and are served as `/assets/tesseract`. They are not in git. The cache is `node_modules/.cache/tessdata`.

The script is detected first. The language is guessed from the text layer or from a first recognition pass. Only that language file is fetched by the browser.

`npm run build -w @vision/web` runs the download after Vite. `npm run deploy` runs that build before `wrangler deploy`, so the deploy build does not need a second command.

`script-src` includes `'wasm-unsafe-eval'` because that worker compiles its WebAssembly with `WebAssembly.instantiate`. The token does not allow JavaScript `eval`. The wasm and the language data never leave this origin, and the worker is not loaded until a scan or an image needs it.

The libraries under this design:

- [react-dropzone](https://github.com/react-dropzone/react-dropzone) (MIT) is the drop zone and the file picker. It was already in the app.
- [tesseract.js](https://github.com/naptha/tesseract.js) (Apache-2.0) is the OCR engine, with [tesseract.js-core](https://github.com/naptha/tesseract.js-core) (Apache-2.0).
- [pdf.js](https://github.com/mozilla/pdf.js) (Apache-2.0), through [unpdf](https://github.com/unjs/unpdf) (MIT), reads a PDF text layer and rasterises a page that has none.

Apache-2.0 and MIT can sit next to the rest of this repository.

## In-app reader

A second reader, GLM-OCR through transformers.js 4.3.2, can run in the browser on the knowledge page. It is not the default. `onnxruntime-web` is overridden to 1.31.1. `OCR_ENGINE_FLAG` stays `tesseract` until a headed benchmark is run again on that runtime and shows a lower character error rate and a lower word error rate than Tesseract on the synthetic pages in `scripts/ocr-benchmark/score.ts`. The Worker does not run either reader.

The weights and the layout file are pinned in `apps/web/src/lib/ocr/manifest.json` (repo, revision, path, bytes, sha256). The browser fetches them only after Allow, and only from `/models/...` on this origin. The ONNX Runtime loader and wasm are copied from the installed package into `/assets/ort` and are also loaded from this origin. A mismatched sha256 is refused and the read falls back to Tesseract. Nothing is written to the Cache API or IndexedDB. WebGPU with `shader-f16` is required. Without it, or if the read fails, Tesseract runs and the page says why.

The files live in the existing media bucket under `models/`. `node scripts/upload-ocr-models.mjs --bucket vision-media --confirm` downloads the pinned revisions, checks each sha256, and puts the objects with `wrangler r2 object put`. That command is not part of deploy and is not run from CI. Run it only when you mean to upload. A knowledge administrator can then read the objects. A byte range is honoured. A missing object is 404.

The stored document records which reader ran: `parser.engine` is `{ name, revision }`. A page under 80 is still `low`. A repeated 35-token gram, a page over the token cap, or a repeat inside a 10-page window stops the page and adds `repetition_stopped`. The guard follows the design of Baidu Unlimited-OCR (MIT). The code is original.
