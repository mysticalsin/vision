# Contract: scan reading

The Knowledge upload already posts `ocrText`, `ocrConfidence`, `ocrPages`, `ocrCorrected`, `ocrLanguage`, and `ocrScript`. This contract adds the page fields. It does not add a route.

## Page JSON

Tesseract page:

```json
{ "page": 1, "confidence": 91, "engine": "tesseract", "language": "eng", "script": "Latin" }
```

GLM page:

```json
{
  "page": 2,
  "engine": "glm",
  "repeatLoops": 0,
  "invented": false,
  "meanLogprob": null,
  "language": "por",
  "script": "Latin"
}
```

A GLM page that includes `confidence` is refused. A Tesseract page without an integer confidence from 0 to 100 is refused.

## Item confidence

`ocrConfidence` may be omitted when every page is `glm`. It stays required when any page is Tesseract or has no engine.

## Weight request

A browser request made to fetch weights must:

- be a GET
- use `https://huggingface.co` or `https://us.aws.cdn.hf.co`
- carry no document bytes in the URL or the body

Any other host fails the download. The page is then read with Tesseract.

## Worker messages

- Main to worker: `read` with transferable page images, `cancel`.
- Worker to main: `progress` (`page`, `total`), `page` (text and signals), `fallback` (page index), `done`, `error`.

The worker does not receive a URL to upload the page to.
