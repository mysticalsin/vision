import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const dir = path.dirname(fileURLToPath(import.meta.url));

// The SPA is built to dist/ and served by the Worker through its ASSETS binding.
// In `vite dev` the API runs separately (`npm run dev`, port 8787) and /api is proxied to it.
export default defineConfig({
  plugins: [react(), tailwindcss()],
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
    modulePreload: {
      resolveDependencies(_filename, deps, { hostType }) {
        // The core barrel lands in a chunk named for packages/core/src.
        // The shell only needs a handful of its exports, so the document
        // does not preload that chunk. A dynamic import still preloads it.
        if (hostType !== 'html') return deps;
        return deps.filter((dep) => !/\/src-[^/]+\.js$/.test(dep));
      },
    },
    rolldownOptions: {
      // The core barrel is imported for a few pure helpers. Treat the rest of
      // that package as side-effect free so the shell does not download it.
      // zod-jitless is configured with a side-effect import, so it stays.
      treeshake: {
        moduleSideEffects(id) {
          const core = `${path.sep}packages${path.sep}core${path.sep}`;
          if (!id.includes(core)) return;
          return id.includes(`${path.sep}zod-jitless.`);
        },
      },
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'hls',
              test: /node_modules[/\\]hls\.js[/\\]/,
              priority: 30,
              minShareCount: 1,
            },
            {
              name: 'three',
              test: /node_modules[/\\]three[/\\]/,
              priority: 25,
              minShareCount: 1,
            },
          ],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    include: ['test/**/*.test.{ts,tsx}', 'src/**/*.test.{ts,tsx}'],
    css: false,
  },
});
