import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, type APIRequestContext } from '@playwright/test';

/** A short mp4. With MEDIA_PROVIDER=fake the pipeline never reads it: every job yields the same 10 s, 480p HLS clip. */
const FIXTURE = new URL('../../services/media/tests/fixtures/sample.mp4', import.meta.url);

/** The service line every database starts with (migration 0003). */
export const DATA_AI_SERVICE_LINE = '01JSEED00000000000000DATA0';

export interface SeedOptions {
  title: string;
  section: 'customers' | 'anonymised';
  /** Set after publishing, e.g. `fr` (the fake AI always reports `en`). */
  language?: string;
  serviceLineId?: string;
  /** `false` stops at `needs_review`: the video exists but is not in the library. Default `true`. */
  publish?: boolean;
  /** Origin flag. The video insert copies it. Default not synthetic. */
  synthetic?: boolean;
}

interface ReviewResponse {
  version: { status: string };
  detections: { id: string; status: string }[];
}

/**
 * Publishes a video through the admin API and returns its id: upload (one multipart part), wait for the fake
 * pipeline to reach `needs_review`, resolve every detection (the first is confirmed for `customers`, the rest and all for `anonymised` are dismissed),
 * publish, then name it `title` (and set `language` and `serviceLineId` when given). `admin` is an API context signed in as an admin with the CSRF headers set.
 */
export async function seedPublishedVideo(
  admin: APIRequestContext,
  { title, section, language, serviceLineId, publish = true, synthetic = false }: SeedOptions,
): Promise<string> {
  const bytes = readFileSync(FIXTURE);
  const created = await admin.post('/api/admin/uploads', {
    data: {
      kind: 'final',
      filename: `${title}.mp4`,
      size: bytes.byteLength,
      contentType: 'video/mp4',
      ...(synthetic ? { synthetic: true } : {}),
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { uploadId } = (await created.json()) as { uploadId: string };

  const part = await admin.put(`/api/admin/uploads/${uploadId}/parts/1`, {
    data: bytes,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(bytes.byteLength),
    },
  });
  expect(part.ok(), await part.text()).toBe(true);

  const completed = await admin.post(`/api/admin/uploads/${uploadId}/complete`);
  expect(completed.ok(), await completed.text()).toBe(true);
  const { videoId } = (await completed.json()) as { videoId: string };

  const review = await waitForReview(admin, videoId, title);

  if (!publish) {
    await rename(admin, videoId, { title });
    return videoId;
  }

  // The fixture's text matches every customer earlier seeds created (each knows it as an alias), so a new upload can
  // carry several pending detections. Confirm only the first as a new customer and dismiss the rest: confirming
  // each as yet another customer would make the number of customers, and of detections, double with every seed.
  let resolved = 0;
  for (const detection of review.detections.filter((d) => d.status === 'pending')) {
    const body =
      section === 'customers' && resolved === 0
        ? { action: 'confirm', newCustomerName: `E2E Customer ${randomBytes(4).toString('hex')}` }
        : { action: 'dismiss', reason: 'Not a customer (e2e seed)' };
    const res = await admin.post(`/api/admin/detections/${detection.id}/resolve`, { data: body });
    expect(res.ok(), await res.text()).toBe(true);
    resolved += 1;
  }
  if (section === 'customers') {
    expect(resolved, 'the fake AI should detect a customer name to confirm').toBeGreaterThan(0);
  }

  const published = await admin.post(`/api/admin/videos/${videoId}/publish`, {
    data: { section, ...(section === 'anonymised' ? { noCustomerConfirmed: true } : {}) },
  });
  expect(published.ok(), await published.text()).toBe(true);

  await rename(admin, videoId, {
    title,
    ...(language ? { language } : {}),
    ...(serviceLineId ? { serviceLineId } : {}),
  });
  return videoId;
}

const PIPELINE_TIMEOUT_MS = 90_000;

/**
 * Polls until the fake pipeline has analysed the video. Stops early with the video id and the last state when the
 * pipeline reports `failed` or answers with an error, so a slow machine and a broken pipeline read differently.
 */
async function waitForReview(
  admin: APIRequestContext,
  videoId: string,
  title: string,
): Promise<ReviewResponse> {
  const deadline = Date.now() + PIPELINE_TIMEOUT_MS;
  let last = 'no response yet';
  for (let delay = 250; Date.now() < deadline; delay = Math.min(delay * 1.5, 2000)) {
    const res = await admin.get(`/api/admin/videos/${videoId}/review`);
    if (res.ok()) {
      const review = (await res.json()) as ReviewResponse;
      last = `status ${review.version.status}`;
      if (review.version.status === 'needs_review') return review;
      if (review.version.status === 'failed') {
        throw new Error(`Seeding "${title}" (video ${videoId}): the pipeline failed`);
      }
    } else {
      last = `HTTP ${res.status()}`;
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  throw new Error(
    `Seeding "${title}" (video ${videoId}): not in review after ${PIPELINE_TIMEOUT_MS / 1000} s (last: ${last})`,
  );
}

/** A title no other test (or earlier run of the same test) uses. */
export const uniqueTitle = (prefix: string) => `${prefix} ${randomBytes(3).toString('hex')}`;

async function rename(admin: APIRequestContext, videoId: string, data: Record<string, string>) {
  const res = await admin.patch(`/api/admin/videos/${videoId}`, { data });
  expect(res.ok(), await res.text()).toBe(true);
}
