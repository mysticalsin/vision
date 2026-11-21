/**
 * ONNX Runtime's loader and wasm are files this app serves. They are copied
 * from the installed package at build time into /assets/ort.
 */

export const ORT_ASSET_DIR = '/assets/ort/';

export const ORT_WASM_FILES = {
  mjs: 'ort-wasm-simd-threaded.jsep.mjs',
  wasm: 'ort-wasm-simd-threaded.jsep.wasm',
} as const;

export interface OnnxWasmEnv {
  backends: {
    onnx: {
      wasm?: { wasmPaths?: unknown };
    };
  };
}

/** Points the runtime at this origin and drops whatever path was there before. */
export function configureOnnxWasm(env: OnnxWasmEnv, origin: string): void {
  const onnx = env.backends.onnx;
  const wasm = onnx.wasm ?? {};
  onnx.wasm = wasm;
  const base = new URL(ORT_ASSET_DIR, origin);
  wasm.wasmPaths = {
    mjs: new URL(ORT_WASM_FILES.mjs, base).href,
    wasm: new URL(ORT_WASM_FILES.wasm, base).href,
  };
}

export function ortAssetUrls(env: OnnxWasmEnv): string[] {
  const paths = env.backends.onnx.wasm?.wasmPaths;
  if (typeof paths === 'string') return [new URL(paths, 'https://vision.invalid').href];
  if (!paths || typeof paths !== 'object') return [];
  return Object.values(paths).map((value) => {
    if (typeof value === 'string') return value;
    if (value instanceof URL) return value.href;
    return '';
  });
}
