# Knowledge

Knowledge is its own section, `knowledge`, labelled Knowledge. It is not under Bid Pipeline and it is not /bids/knowledge. The page is /knowledge. Migration 0011 grants it to Admin only and removes the unused section ids that 0010 stored. Other roles see it when an admin gives them that section. An item stays until an administrator deletes it. The daily retention job does not expire it.

Recognition hosts every language file in naptha/tessdata `4.0.0_best_int` at `806cd9adc8c6e8abc11c782db1818c990576bebc`, except `osd`, which detects the script and is not a language. That is 123 language files. With `osd`, the build fetches 124 files, 210,201,128 bytes. The guesser picks one of those 123 from the text. A guess that is not one of them falls back to the script's bootstrap file. Only that one file is loaded.

## What runs without a model

Parsing, deduplication, chunking, metadata, search and field extraction are rules and libraries.

- PDF, DOCX, XLSX, PPTX, TXT and MD are read with unpdf, mammoth and JSZip. The same file bytes do not add a version.
- A PDF page with a usable text layer keeps that text. The layer is the source.
- PNG, JPEG, and a PDF page with no usable text layer are read in the browser with Tesseract before the file is saved. The person sees the text and the confidence, and can correct the text. A page under 80 is stored with `low` set. It is not treated as settled text.
- The server does not run OCR. There is no OCR binding and no paid OCR API. Recognition stays in the browser.
- Chunks are heading-sized pieces of the stored text. Search is FTS5 with BM25. A hit is the passage itself: the item, the chunk, the character span and the provenance.

Parsing, deduplication, chunking, search, and field extraction do not call a model.

## Scan reading

A scan can be read in the browser by GLM-OCR after the administrator allows the download. The size on that prompt is the sum of the pinned files. Tesseract remains the reader when that download is refused, the device cannot run it, or a page fails. GLM does not return a confidence. A page is low when its text repeats or the invented-text detector fires. A log-prob cutoff is not set. Notices are in `docs/third-party-licences.md`.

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
