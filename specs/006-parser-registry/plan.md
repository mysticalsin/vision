# Plan: parser registry, no behaviour change

**Branch**: `refactor/parser-registry` | **Date**: 2026-11-21

The approved shape is a `ParsedDocument` plus a registry keyed by a sniffed type. This change adds that shape and wraps the extractors that already ship. Stored text stays the extractor string.

## What stays

`parseDocument` still returns the same string. `readUpload` still chooses the type from the extension and then checks the leading bytes. `chunkDocument` and `passageSpan` are unchanged. Zip caps stay the numbers from the capped reader: 64 entries, 8 MiB declared (entry names included), ratio 100, 1024-byte names.

`.doc` and `.ppt` uploads still fail with `That file type is not supported`. A PNG whose name is `.pdf` still fails with that same sentence. Those sentences are the golden tests.

## What is new, and not on the upload path

`sniff` is a separate function. An OLE2 header (`D0 CF 11 E0`) returns `legacy_office` and `Save it as .docx or .pptx and try again`. A PNG declared as a PDF returns `type_mismatch`. The upload path does not call `sniff`, because doing so would change the sentences above.

`toMarkdown` escapes HTML and renders a pipe table. The wrapped parsers do not run their output through it. A word file that contains `<script>` is stored with those characters, which is what the extractor returns today.

`text/x-markdown` is still accepted. The registry type list has `text/markdown`. The wrapper maps the old token onto that parser before resolve.

The Office and PDF parsers emit one text block. A PDF also records how many pages the text layer reported. They do not emit tables, so the stored text does not become a pipe table.

`ocr-glm` and `ocr-tesseract` are names on the parser id. Neither is registered. Browser recognition is unchanged.

`maxBytes` on each parser is 25 MiB, the upload cap. `parseDocument` still does not enforce that cap. `readUpload` does. Zip and PDF caps are read from the parser that is running.

## Versions

Installed, and left installed:

| Package | Lockfile | npm `latest` |
| ------- | -------- | ------------ |
| unpdf   | 1.9.1    | 2.2.1        |
| mammoth | 1.13.0   | 1.13.0       |
| jszip   | 3.10.2   | 3.10.2       |

`latest` was read from the npm registry on 2026-11-21. unpdf is not upgraded here. The PDF parser records engine revision `1.9.1`. The Word parser records mammoth `1.13.0`. The sheet and deck parsers are the in-tree XML reader, revision `1`. jszip is not that reader.

## Libraries

No dependency was added or removed. OmniParse was not copied. The continuation step follows the design of Baidu Unlimited-OCR and carries that project's MIT notice. The TypeScript is original.

## Hardening

`toMarkdown` escapes HTML and markdown control characters, and it breaks a `javascript:` or `data:` scheme. A heading level is clamped to 1..6. The first heading is the only root. A table is a GFM pipe table with escaped cells. A blank page is a form feed, so the pages after it stay in place. The wrapped parsers still store the extractor string, so a word file that contains `<script>` keeps those characters.

`createParserRegistry(...).parse` calls `rejectOverLimit`. A file over `maxBytes` is `too_large` and the parser is not called. Pages over `maxPages` are dropped and the document warns `pages_truncated`. Blocks over `maxBlocks`, or characters over `maxCharsPerPage` on a page, are trimmed and the document warns `output_capped`. A document inside the limits is returned as the parser produced it. `parseDocument` does not call this path.

`createDocxParser` stores each limit at most as loose as the default. A tighter cap is kept. A negative or non-finite cap becomes the default. The zip reader uses those clamped numbers.

`sniff` accepts a UTF-8 head that ends inside one character when the tail is a lead plus fewer than three continuation bytes. A head that is not UTF-8 is still `unreadable`.

`mergeContinuations` links an explicit `continues` and, with union-find, a paragraph or table that runs from the bottom of one page onto the top of the next page of content. A blank page and a running header or footer stay, and they do not break that link. A later table loses a repeated header of at most five rows. Every box is clamped to 0..1000 and every span to 1..50. Running the merge again leaves the same blocks.
