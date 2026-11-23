/// <reference types="@cloudflare/vitest-plugin/types" />

declare module '*.sql?raw' {
  const content: string;
  export default content;
}
import type { D1Migration } from 'cloudflare:test';
import type { Env as VisionEnv } from '../src/env.js';

declare global {
  namespace Cloudflare {
    interface Env extends VisionEnv {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
