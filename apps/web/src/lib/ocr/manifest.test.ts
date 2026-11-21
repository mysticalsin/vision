/**
 * The pinned model files. Sizes and sha256 values were read from the Hugging Face
 * tree API (LFS oid) and from the bytes of the files that are not in LFS.
 */
import { describe, expect, it } from 'vitest';
import {
  GLM_OCR_REVISION,
  LAYOUT_REVISION,
  OCR_MODEL_FILES,
  modelPublicPath,
  type OcrModelFile,
} from './manifest';

const GLM = 'onnx-community/GLM-OCR-ONNX';
const LAYOUT = 'PaddlePaddle/PP-DocLayoutV3_onnx';

function file(path: string): OcrModelFile {
  const found = OCR_MODEL_FILES.find((entry) => entry.path === path && entry.repo === GLM);
  if (!found) throw new Error(`missing ${path}`);
  return found;
}

describe('ocr model manifest', () => {
  it('pins every file with a repo, revision, path, size and sha256', () => {
    expect(GLM_OCR_REVISION).toBe('aea46198f09e3aa2b63422dd234f1cc66afffe52');
    expect(LAYOUT_REVISION).toBe('46bbdf188bb0a772c08aed74882ce7e51a8f1ea6');
    expect(OCR_MODEL_FILES.length).toBeGreaterThan(0);
    for (const entry of OCR_MODEL_FILES) {
      expect(entry.repo).toMatch(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/);
      expect(entry.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(entry.path).not.toContain('..');
      expect(entry.bytes).toBeGreaterThan(0);
      expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('pins the q4f16 weights and the layout model at the measured sizes and digests', () => {
    expect(file('onnx/vision_encoder_q4f16.onnx_data')).toMatchObject({
      revision: GLM_OCR_REVISION,
      bytes: 262_272_000,
      sha256: 'b09ae1abca6bd2d229c63bc2dc4d09bba272c0627b270804f66267b0bac17ee1',
    });
    expect(file('onnx/decoder_model_merged_q4f16.onnx_data')).toMatchObject({
      bytes: 336_844_800,
      sha256: '82af470f508000dcc3914c36d102f60c39b12f4be0f016b333e5e78b2e865bc8',
    });
    expect(file('onnx/embed_tokens_q4f16.onnx_data')).toMatchObject({
      bytes: 52_740_096,
      sha256: '4b82f4062c1cf676e29126c6826c93d262872c1efad8e24fc78476be4245a966',
    });
    expect(file('config.json')).toMatchObject({
      bytes: 2022,
      sha256: '8bf81b89d42ae98917084dfeaca5a1dc20ac20d6145f088ec2aac8840c1e4b9f',
    });
    const layout = OCR_MODEL_FILES.find((entry) => entry.path === 'inference.onnx');
    expect(layout).toMatchObject({
      repo: LAYOUT,
      revision: LAYOUT_REVISION,
      bytes: 130_502_049,
      sha256: '45bf71750b00739a41fc209f132eb104a4d6b5bb29483c9078164d8b87cf28ba',
    });
  });

  it('builds a same-origin path and nothing else', () => {
    expect(modelPublicPath(file('config.json'))).toBe(
      `/models/${GLM}/${GLM_OCR_REVISION}/config.json`,
    );
    const layout = OCR_MODEL_FILES.find((entry) => entry.path === 'inference.onnx');
    if (!layout) throw new Error('missing layout');
    expect(modelPublicPath(layout)).toBe(`/models/${LAYOUT}/${LAYOUT_REVISION}/inference.onnx`);
    expect(modelPublicPath(file('config.json'))).not.toContain('huggingface.co');
  });
});
