# Decision log: upload, parse, store, search

The area is the knowledge store this PR adds. Comments that only restate code, and tests that would not catch a bug, were not in the request, so they were left.

## Fixes

- Keep one resource client for list, create, show, delete, and search.
  - `apps/web/src/lib/knowledge.ts` had a separate upload hook that nothing called, beside the functions the pages used.
  - Create, list, show, and delete are the same item. Splitting the client would hide that one change touches all four.
- Leave access on the section engine. `/api/admin/knowledge` requires `knowledge`, the same middleware pattern as `/api/admin/access`. The route does not also call `assertCan(role, 'source.read')`.
  - That older check was the stand-in while the access change was not on this branch. Keeping both would be a second access system.
- Do not add `@refinedev/core`.
  - The data-provider shape is `getList`, `getOne`, `create`, `deleteOne`. Those are functions on `knowledgeResource`. React Query is already the cache. A second UI runtime would change for its own releases, and every screen would change with it.
- Keep recognition facts on the upload locator. Do not add a table.
  - The facts change when the text changes. A new table would have to change with the item and with migration `0011`, which this PR does not reopen.
- The server decides the stored text. The browser only prepares a review.
  - `packages/cf/src/knowledge/upload.ts` keeps a usable PDF text layer even if the browser also sent a review. The client and the server would otherwise be two writers for the same text.
  - Image and PDF detection in the browser is only the choice to review. The accepted types and the magic bytes stay in the upload adapter. Copying that table into the page would be a second list that has to change with the adapter.

## Kept special cases

- If the server says a PDF needs text after the browser treated the text layer as usable, the page then runs recognition and shows the review. One path was wrong. The person still has to see the text.
- PDF document cleanup is attempted and ignored when this runtime throws. The text was already read. Failing the upload there would refuse a good file.
- The low cutoff is `LOW_OCR_CONFIDENCE` (80) in `packages/core/src/knowledge/ocr.ts`. The page and the store both read that constant.
- Knowledge retention is `KNOWLEDGE_RETENTION` (`keep-until-deleted`). The daily job has no knowledge delete.
- Language files are not in git. `scripts/fetch-tessdata.mjs` downloads the pinned naptha/tessdata commit during `npm run build -w @vision/web`, checks each file against `scripts/tessdata.manifest.json`, and writes `apps/web/dist/assets/tesseract`. The browser then loads only the one language it chose.
- The section id is `knowledge`, added in migration 0011 for Admin only. The same migration deletes the unused section ids 0010 stored, and the down migration puts those rows back. The route middleware checks `knowledge`. A person cannot grant themselves `knowledge` unless they already hold it, using the same grant rule as every other section.

## Not done

Nothing in this slice moves Knowledge under Bid Pipeline or onto `/bids`.
