import type { APIRequestContext, TestInfo } from '@playwright/test';

/** Worker index plus a random suffix. Each test's titles and subjects use this. */
export function fixtureMark(testInfo: TestInfo): string {
  const suffix = Math.random().toString(36).slice(2, 8);
  return `w${testInfo.workerIndex}-${suffix}`;
}

/** Removes only the rows this test created. A missing id is already gone. */
export async function deleteOwn(
  request: APIRequestContext,
  path: string,
  ids: readonly string[],
): Promise<void> {
  for (const id of ids) {
    await request.delete(`${path}/${id}`);
  }
}
