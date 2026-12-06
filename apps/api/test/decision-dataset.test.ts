import { describe, expect, it } from 'vitest';
import { DECISION_NONE_OPTION, newId } from '@vision/core';
import { schema } from '@vision/db';
import { eq } from 'drizzle-orm';
import { createApp } from '../src/app.js';
import { call, signedIn, testDeps } from './helpers.js';

const NOW = 1_700_000_000_000;

describe('GET /api/admin/decision-dataset', () => {
  it('rejects anonymous (401) and non-admin (403) callers', async () => {
    const deps = testDeps();
    const app = createApp(deps);
    const member = await signedIn(deps, 'member');

    const anonRes = await call(app, 'GET', '/api/admin/decision-dataset');
    expect(anonRes.status).toBe(401);

    const memberRes = await call(app, 'GET', '/api/admin/decision-dataset', {
      cookie: member.cookie,
    });
    expect(memberRes.status).toBe(403);
  });

  it('exports Kev-compatible System One JSONL from reviewed videos and resolved detections', async () => {
    const deps = testDeps();
    const app = createApp(deps);
    const admin = await signedIn(deps, 'admin');
    const { db } = deps;

    const slCloud = newId(NOW);
    const slData = newId(NOW + 1);
    const offerMigration = newId(NOW + 2);
    const ucInvoice = newId(NOW + 3);
    const ucForecast = newId(NOW + 4);
    await db.insert(schema.taxonomyTerms).values([
      {
        id: slCloud,
        kind: 'service_line',
        name: 'Cloud',
        slug: 'cloud',
        position: 0,
        createdAt: NOW,
      },
      { id: slData, kind: 'service_line', name: 'Data', slug: 'data', position: 1, createdAt: NOW },
      {
        id: offerMigration,
        kind: 'offer',
        name: 'Migration',
        slug: 'migration',
        position: 0,
        createdAt: NOW,
      },
      {
        id: ucInvoice,
        kind: 'use_case',
        name: 'Invoice Automation',
        slug: 'invoice-automation',
        position: 0,
        createdAt: NOW,
      },
      {
        id: ucForecast,
        kind: 'use_case',
        name: 'Demand Forecasting',
        slug: 'demand-forecasting',
        position: 1,
        createdAt: NOW,
      },
    ]);

    // 1. Published customer video with confirmed + dismissed detections.
    const v1 = newId(NOW + 10);
    const ver1 = newId(NOW + 11);
    await db.insert(schema.videos).values({
      id: v1,
      title: 'ACME Migration',
      status: 'published',
      section: 'customers',
      serviceLineId: slCloud,
      offerId: offerMigration,
      createdAt: NOW,
      updatedAt: NOW + 20,
      publishedAt: NOW + 20,
    });
    await db.insert(schema.videoVersions).values({
      id: ver1,
      videoId: v1,
      number: 1,
      status: 'ready',
      createdAt: NOW,
    });
    await db
      .update(schema.videos)
      .set({ currentVersionId: ver1, publishedVersionId: ver1 })
      .where(eq(schema.videos.id, v1));
    await db.insert(schema.videoUseCases).values({ videoId: v1, termId: ucForecast });
    await db.insert(schema.videoAnalysis).values({
      versionId: ver1,
      transcript: [
        { startMs: 1000, endMs: 5000, text: 'We migrated ACME Logistics on Snowflake.' },
      ],
      ocr: [{ atMs: 2000, text: 'ACME Logistics Architecture' }],
      summary: 'Cloud migration summary',
      createdAt: NOW,
    });
    await db.insert(schema.detections).values([
      {
        id: newId(NOW + 12),
        versionId: ver1,
        videoId: v1,
        text: 'ACME Logistics',
        normalized: 'acme logistics',
        source: 'speech',
        startMs: 1000,
        confidence: 0.92,
        status: 'confirmed',
      },
      {
        id: newId(NOW + 13),
        versionId: ver1,
        videoId: v1,
        text: 'Snowflake',
        normalized: 'snowflake',
        source: 'screen',
        startMs: 2000,
        confidence: 0.4,
        status: 'dismissed',
      },
      {
        id: newId(NOW + 14),
        versionId: ver1,
        videoId: v1,
        text: 'Pending Corp',
        normalized: 'pending corp',
        source: 'speech',
        startMs: 3000,
        confidence: 0.5,
        status: 'pending',
      },
    ]);

    // 2. Published anonymised video with no assigned offer (label -> __none__).
    const v2 = newId(NOW + 30);
    const ver2 = newId(NOW + 31);
    await db.insert(schema.videos).values({
      id: v2,
      title: 'Generic Data Pipeline',
      status: 'published',
      section: 'anonymised',
      serviceLineId: slData,
      offerId: null,
      createdAt: NOW,
      updatedAt: NOW + 10,
      publishedAt: NOW + 10,
    });
    await db.insert(schema.videoVersions).values({
      id: ver2,
      videoId: v2,
      number: 1,
      status: 'ready',
      createdAt: NOW,
    });
    await db
      .update(schema.videos)
      .set({ currentVersionId: ver2, publishedVersionId: ver2 })
      .where(eq(schema.videos.id, v2));
    await db.insert(schema.videoAnalysis).values({
      versionId: ver2,
      transcript: [{ startMs: 0, endMs: 4000, text: 'Anonymised data platform overview.' }],
      ocr: [],
      summary: 'Anonymised overview',
      createdAt: NOW,
    });

    // 3. Unreviewed draft with no resolved detections — must be omitted from export.
    const v3 = newId(NOW + 40);
    const ver3 = newId(NOW + 41);
    await db.insert(schema.videos).values({
      id: v3,
      title: 'Unreviewed Draft',
      status: 'needs_review',
      section: null,
      createdAt: NOW,
      updatedAt: NOW + 30,
    });
    await db.insert(schema.videoVersions).values({
      id: ver3,
      videoId: v3,
      number: 1,
      status: 'needs_review',
      createdAt: NOW,
    });
    await db.update(schema.videos).set({ currentVersionId: ver3 }).where(eq(schema.videos.id, v3));
    await db.insert(schema.videoAnalysis).values({
      versionId: ver3,
      transcript: [{ startMs: 0, endMs: 2000, text: 'Draft recording' }],
      ocr: [],
      createdAt: NOW,
    });

    // 4. Deleted video — must never be exported.
    const v4 = newId(NOW + 50);
    await db.insert(schema.videos).values({
      id: v4,
      title: 'Deleted',
      status: 'deleted',
      section: 'customers',
      createdAt: NOW,
      updatedAt: NOW + 40,
    });

    const res = await call(app, 'GET', '/api/admin/decision-dataset?limit=100', {
      cookie: admin.cookie,
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('x-decision-record-count')).toBe('2');

    const body = await res.text();
    const lines = body.trim().split('\n');
    expect(lines).toHaveLength(2);

    const first = JSON.parse(lines[0]!) as {
      state: string;
      questions: Record<string, { type: string; label: unknown; instructions: string }>;
    };
    expect(first.state).toContain('ACME Logistics');
    expect(first.questions['contains_customer_identity']?.label).toBe(true);
    expect(first.questions['review_risk']?.label).toBe(2);
    expect(first.questions['service_line']?.label).toBe('Cloud');
    expect(first.questions['offer']?.label).toBe('Migration');
    expect(first.questions['use_case_0']?.label).toBe(false);
    expect(first.questions['use_case_1']?.label).toBe(true);
    expect(first.questions['org_0']?.label).toBe(true);
    expect(first.questions['org_1']?.label).toBe(false);
    // Pending detection was not resolved and must not be emitted.
    expect(first.questions['org_2']).toBeUndefined();

    const second = JSON.parse(lines[1]!) as {
      state: string;
      questions: Record<string, { type: string; label: unknown }>;
    };
    expect(second.state).toContain('Anonymised data platform overview');
    expect(second.questions['contains_customer_identity']?.label).toBe(false);
    expect(second.questions['review_risk']?.label).toBe(0);
    expect(second.questions['service_line']?.label).toBe('Data');
    expect(second.questions['offer']?.label).toBe(DECISION_NONE_OPTION);
  });
});
