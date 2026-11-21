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
