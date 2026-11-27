import { env } from 'cloudflare:test';
import { newId } from '@vision/core';
import { videos } from '@vision/db';
import type { AppDeps } from '../src/deps.js';
import { call, signedIn, testApp, testDeps } from './helpers.js';

export const START = 1_700_000_000_000;

export const MASTER =
  '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720\n720p/index.m3u8\n';

const clock = { now: () => START };

export async function resetLandingDb(): Promise<void> {
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((object) => object.key));
  await env.DB.batch([
    ...[
      'landing_view_events',
      'landing_consents',
      'landing_sessions',
      'landing_visitors',
      'landing_packs',
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...['video_versions', 'videos', 'sessions', 'users'].map((table) =>
      env.DB.prepare(`DELETE FROM ${table}`),
    ),
  ]);
}

export async function landingContext() {
  const deps = testDeps({ clock });
  const app = testApp(deps);
  const member = await signedIn(deps, 'member');
  return { deps, app, member };
}

export function documentFor(videoId: string) {
  return {
    version: 1 as const,
    blocks: [
      { type: 'hero' as const, headline: 'Northwind intro', subhead: 'A short film' },
      { type: 'video' as const, videoId },
      { type: 'cta' as const, label: 'Talk to us', href: 'https://example.com/northwind' },
    ],
  };
}

/** A library video. `published` has HLS in the bucket. `deleted` and `processing` do not play. */
export async function seedVideo(
  deps: AppDeps,
  createdBy: string,
  status: 'published' | 'processing' | 'deleted' = 'published',
) {
  const videoId = newId(START);
  const versionId = newId(START);
  const hlsPrefix = `videos/${videoId}/versions/${versionId}/hls/`;
  await videos.createWithFirstVersion(deps.db, {
    videoId,
    versionId,
    title: 'Northwind intro',
    sourceKey: `videos/${videoId}/versions/${versionId}/source/a.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy,
    at: START,
  });
  if (status === 'published') {
    await env.DB.prepare(
      `UPDATE video_versions SET status = 'ready', hls_prefix = ?, duration_ms = ? WHERE id = ?`,
    )
      .bind(hlsPrefix, 90_000, versionId)
      .run();
    await env.DB.prepare(
      `UPDATE videos SET status = 'published', published_version_id = ?, published_at = ? WHERE id = ?`,
    )
      .bind(versionId, START, videoId)
      .run();
    await env.BUCKET.put(`${hlsPrefix}master.m3u8`, MASTER);
  } else if (status === 'deleted') {
    await env.DB.prepare(
      `UPDATE videos SET status = 'deleted', current_version_id = NULL, published_version_id = NULL WHERE id = ?`,
    )
      .bind(videoId)
      .run();
  }
  return { videoId, versionId, hlsPrefix };
}

export async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

export interface CreatedPack {
  id: string;
  status: string;
}

export interface RecordedVisit {
  recorded: boolean;
  event: { id: string; packId: string; visitorId: string; occurredAt: number };
}

export interface VisitList {
  events: Array<{
    id: string;
    packId: string;
    visitorId: string;
    email: string;
    occurredAt: number;
  }>;
}

export interface PublishedPage {
  state: string;
  blocks: Array<{ headline?: string; label?: string; href?: string }>;
  media: { grant: string; base: string };
}

export async function eventCount(): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM landing_view_events').first<{
    n: number;
  }>();
  return Number(row?.n ?? 0);
}

export function cookiePair(res: Response): string {
  const raw = res.headers.get('set-cookie');
  if (!raw) throw new Error('missing landing cookie');
  const pair = raw.split(';')[0];
  if (!pair) throw new Error('missing landing cookie');
  return pair;
}

type App = ReturnType<typeof testApp>;

export async function createDraft(
  app: App,
  cookie: string,
  videoId: string,
  slug: string,
  anonymize = false,
) {
  return call(app, 'POST', '/api/landings', {
    cookie,
    json: { videoId, slug, anonymize, document: documentFor(videoId) },
  });
}
