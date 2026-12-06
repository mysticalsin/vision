import { documentCanPreview, documentExtension, resolveDocumentType } from '@vision/core';
import { formatBytes } from './format';

/** A PDF the browser may open. */
export const OPENS_IN_BROWSER = 'Opens in the browser';

/** A PDF over the preview cap. */
export const DOWNLOAD_ONLY_LARGE = 'Download only — too large to preview';

/** Anything that is not an in-browser PDF. There is no malware scan behind this sentence. */
export const DOWNLOAD_ONLY = 'Download only — not previewed in the browser';

export interface DocumentFileFacts {
  filename: string;
  /** Extension, upper case, or File when the name has none. */
  typeLabel: string;
  sizeLabel: string;
  preview: boolean;
  handling: string;
}

/** Name, type, size, and how the file is opened. The type comes from the extension. */
export function documentFileFacts(input: {
  filename: string;
  contentType: string;
  size: number;
}): DocumentFileFacts {
  const extension = documentExtension(input.filename);
  const preview = documentCanPreview(input.contentType, input.size);
  return {
    filename: input.filename,
    typeLabel: extension ? extension.toUpperCase() : 'File',
    sizeLabel: formatBytes(input.size),
    preview,
    handling: preview
      ? OPENS_IN_BROWSER
      : input.contentType === 'application/pdf'
        ? DOWNLOAD_ONLY_LARGE
        : DOWNLOAD_ONLY,
  };
}

/** Facts for a file still on the uploader's machine. The served type ignores the browser MIME. */
export function localDocumentFileFacts(file: {
  name: string;
  size: number;
  type: string;
}): DocumentFileFacts {
  const resolved = resolveDocumentType(file.name, file.type);
  return documentFileFacts({
    filename: file.name,
    contentType: resolved.contentType,
    size: file.size,
  });
}
