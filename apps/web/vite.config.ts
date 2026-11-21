import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vitest/config';

const dir = path.dirname(fileURLToPath(import.meta.url));

const ORT_FILES = [
  'ort-wasm-simd-threaded.jsep.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
  'ort-wasm-simd-threaded.asyncify.mjs',
  'ort-wasm-simd-threaded.asyncify.wasm',
];

/** Serves the installed runtime files from /assets/ort. They are not committed. */
function ortAssets(): Plugin {
  const dist = path.join(dir, '../../node_modules/onnxruntime-web/dist');
  return {
    name: 'ort-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = req.url?.split('?')[0] ?? '';
        const file = ORT_FILES.find((item) => name === `/assets/ort/${item}`);
        if (!file) {
          next();
          return;
        }
        res.setHeader(
          'Content-Type',
          file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
        );
        res.end(readFileSync(path.join(dist, file)));
      });
    },
    generateBundle() {
      for (const file of ORT_FILES) {
        this.emitFile({
          type: 'asset',
          fileName: `assets/ort/${file}`,
          source: readFileSync(path.join(dist, file)),
        });
      }
    },
  };
}

// The SPA is built to dist/ and served by the Worker through its ASSETS binding.
// In `vite dev` the API runs separately (`npm run dev`, port 8787) and /api is proxied to it.
export default defineConfig({
  plugins: [react(), tailwindcss(), ortAssets()],
  resolve: {
    alias: {
      '@': path.join(dir, 'src'),
      // Radix's scroll lock injects a <style> element, which the CSP forbids: see src/lib/remove-scroll.tsx.
      'react-remove-scroll': path.join(dir, 'src/lib/remove-scroll.tsx'),
    },
  },
  server: { port: 5173, proxy: { '/api': 'http://localhost:8787' } },
  // Targets the browsers a customer may open a screening in (Safari 15 and up): no syntax they cannot parse.
  // The shell chunk carries React, the router, TanStack Query and Radix; pages load lazily.
  build: {
    target: ['safari15', 'chrome100', 'firefox100', 'edge100'],
    sourcemap: false,
    chunkSizeWarningLimit: 650,
  },
  // A recognition worker, if the bundler emits one, lands under /assets/ocr so the page policy can compile wasm.
  worker: {
    format: 'es',
    rollupOptions: {
      output: { entryFileNames: 'assets/ocr/[name]-[hash].js' },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    include: ['test/**/*.test.{ts,tsx}', 'src/**/*.test.{ts,tsx}'],
    css: false,
  },
});
