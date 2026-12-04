/// <reference types="@cloudflare/vitest-plugin/types" />
import type { D1Migration } from 'cloudflare:test';

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      TEST_MIGRATIONS: D1Migration[];
      TEST_SQL_0010_UP: string;
      TEST_SQL_0010_DOWN: string;
      TEST_SQL_0025_UP: string;
      TEST_SQL_0025_DOWN: string;
      TEST_SQL_0026_UP: string;
      TEST_SQL_0026_DOWN: string;
    }
  }
}
