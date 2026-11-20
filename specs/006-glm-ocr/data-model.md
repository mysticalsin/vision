# Data model: In-app GLM-OCR

No new table and no migration.

## Page truth (benchmark only)

| Field     | Meaning                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------ |
| id        | `p00`–`p59`                                                                                            |
| category  | `clean`, `poor`, `columns`, `table-simple`, `table-merged`, `table-borderless`, `stamp`, `handwriting` |
| language  | `pt-BR`, `en`, `fr`, `es`, `de`, `zh`                                                                  |
| text      | Invented reading-order text, including stamp text when a stamp is on the page                          |
| table     | Rows of cells, with optional merges, or null                                                           |
| stamp     | Stamp string, or null                                                                                  |
| fontLimit | Set on handwriting pages                                                                               |

## Weight file

| Field    | Meaning              |
| -------- | -------------------- |
| repo     | Hugging Face repo id |
| revision | Pinned commit        |
| path     | Path inside the repo |
| size     | Byte length          |
| sha256   | Lower-case hex       |

## Stored page fact

The existing locator `ocr.pages[]` gains optional fields. Old pages omit them and stay on the 80 rule.

| Field       | When                                                                |
| ----------- | ------------------------------------------------------------------- |
| engine      | `tesseract` or `glm`                                                |
| confidence  | Present for Tesseract. Absent for GLM                               |
| repeatLoops | GLM page. Integer count                                             |
| invented    | GLM page. Boolean                                                   |
| meanLogprob | GLM page. Number, or null when the runtime did not expose log-probs |

The item `confidence` stays a number when any page has one, and is null when every page is GLM. `low` is recomputed by `ocrFacts`. It is not taken from the client.
