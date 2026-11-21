/**
 * Pinned model files. The bytes live in the existing media bucket and are
 * fetched from this origin. The sha256 values were read from the Hugging Face
 * LFS pointers, or from the file itself when it is not in LFS.
 */
import pins from './manifest.json' with { type: 'json' };

export interface OcrModelFile {
  repo: string;
  revision: string;
  path: string;
  bytes: number;
  sha256: string;
}

export const GLM_OCR_REVISION = pins.glmRevision;
export const LAYOUT_REVISION = pins.layoutRevision;

export const OCR_MODEL_FILES: readonly OcrModelFile[] = pins.files;

export const OCR_MODEL_BYTES = OCR_MODEL_FILES.reduce((sum, file) => sum + file.bytes, 0);

/** Path on this origin. The loader refuses any other host. */
export function modelPublicPath(file: OcrModelFile): string {
  return `/models/${file.repo}/${file.revision}/${file.path}`;
}
