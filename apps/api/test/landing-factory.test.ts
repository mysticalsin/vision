import { env } from 'cloudflare:test';
import { parseDocument } from '@vision/cf';
import {
  newId,
  newShareToken,
  SEARCH_PER_MINUTE,
  verifyGrant,
  type PersonalizedLandingSpec,
} from '@vision/core';
import {
  bidsRepo,
  facts,
  personalizedLandingsRepo,
  rooms,
  settingsRepo,
  shares,
  videos,
} from '@vision/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callLandingProviderModel } from '../src/routes/landing-factory.js';
import { call, ORIGIN, signedIn, testApp, testConfig, testDeps } from './helpers.js';
import { call as sendForm, knowledgeForm } from './knowledge-helpers.js';

const NOW = 1_700_000_000_000;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const MASTER =
  '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720\n720p/index.m3u8\n';
const VARIANT = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg_00001.ts\n#EXT-X-ENDLIST\n';
const SEGMENT_BYTES = new TextEncoder().encode('TS-VIDEO-SEGMENT-PAYLOAD');

async function resetDb() {
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((o) => o.key));
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
      'personalized_landing_videos',
      'personalized_landings',
      'bid_shares',
      'bid_reviews',
      'bid_assets',
      'bid_fields',
      'bids',
      'company_fact_revisions',
      'company_facts',
      'knowledge_chunks',
      'item_versions',
      'source_items',
      'knowledge_sources',
      'share_questions',
      'view_events',
      'view_stats',
      'viewer_sessions',
      'viewers',
      'share_recipients',
      'share_items',
      'shares',
      'video_rights',
      'video_customers',
      'video_use_cases',
      'video_analysis',
      'search_chunks',
      'video_versions',
      'videos',
      'customers',
      'taxonomy_terms',
      'rate_limits',
      'audit_log',
      'settings',
      'sessions',
      'users',
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  ]);
}

let seedSeq = 0;

async function seedPublishedVideo(
  deps: ReturnType<typeof testDeps>,
  ownerId: string,
  opts: {
    title: string;
    section?: 'customers' | 'anonymised';
    summary?: string;
    chapters?: { startMs: number; title: string }[];
    serviceLineName?: string;
    customerName?: string;
    revoked?: boolean;
  },
) {
  const at = NOW + ++seedSeq * 10;
  const videoId = newId(at);
  const versionId = newId(at + 1);
  const hlsPrefix = `videos/${videoId}/versions/${versionId}/hls/`;
  const posterKey = `posters/${videoId}.jpg`;
  const section = opts.section ?? 'customers';

  await videos.createWithFirstVersion(deps.db, {
    videoId,
    versionId,
    title: opts.title,
    sourceKey: `videos/${videoId}/source.mp4`,
    sourceSize: 1024,
    sourceName: 'source.mp4',
    createdBy: ownerId,
    at,
  });

  let serviceLineId: string | null = null;
  if (opts.serviceLineName) {
    serviceLineId = newId(at + 2);
    await env.DB.prepare(
      `INSERT INTO taxonomy_terms (id, kind, name, slug, position, active, created_at) VALUES (?, 'service_line', ?, ?, 0, 1, ?)`,
    )
      .bind(
        serviceLineId,
        opts.serviceLineName,
        `${opts.serviceLineName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${seedSeq}`,
        at,
      )
      .run();
  }

  await env.DB.prepare(
    `UPDATE video_versions SET status = 'ready', hls_prefix = ?, poster_key = ?, duration_ms = ? WHERE id = ?`,
  )
    .bind(hlsPrefix, posterKey, 125_000, versionId)
    .run();

  await env.DB.prepare(
    `UPDATE videos SET status = 'published', section = ?, service_line_id = ?, published_version_id = ?, published_at = ? WHERE id = ?`,
  )
    .bind(section, serviceLineId, versionId, at, videoId)
    .run();

  if (opts.summary || opts.chapters) {
    await env.DB.prepare(
      `INSERT INTO video_analysis (version_id, summary, chapters, created_at) VALUES (?, ?, ?, ?)`,
    )
      .bind(
        versionId,
        opts.summary ?? null,
        opts.chapters ? JSON.stringify(opts.chapters) : null,
        at,
      )
      .run();
  }

  if (opts.customerName) {
    const customerId = newId(at + 3);
    await env.DB.prepare(`INSERT INTO customers (id, name, created_at) VALUES (?, ?, ?)`)
      .bind(customerId, opts.customerName, at)
      .run();
    await env.DB.prepare(`INSERT INTO video_customers (video_id, customer_id) VALUES (?, ?)`)
      .bind(videoId, customerId)
      .run();
  }

  if (opts.revoked) {
    await rooms.putRights(deps.db, {
      videoId,
      rights: {
        status: 'revoked',
        audience: 'external',
        channels: ['link'],
        evidenceSource: 'Test notice',
        evidenceDate: at,
        caveats: null,
        approvedVersionId: versionId,
        reviewDueAt: null,
        expiresAt: null,
        ownerRole: null,
      },
      by: ownerId,
      at,
      audit: {
        actorType: 'user',
        actorId: ownerId,
        action: 'video.rights_update',
        targetType: 'video',
        targetId: videoId,
        at,
      },
    });
  }

  await env.BUCKET.put(posterKey, `JPEG-POSTER-${videoId}`);
  await env.BUCKET.put(`${hlsPrefix}master.m3u8`, MASTER);
  await env.BUCKET.put(`${hlsPrefix}720p/index.m3u8`, VARIANT);
  await env.BUCKET.put(`${hlsPrefix}720p/seg_00001.ts`, SEGMENT_BYTES);

  return { videoId, versionId, hlsPrefix, posterKey };
}

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('personalized landing page factory', () => {
  it('enforces authentication, bid section authorization, ULID validation, and Montu rejection', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');

    expect((await call(app, 'GET', '/api/landing-pages/studio/sources')).status).toBe(401);
    expect(
      (await call(app, 'GET', '/api/landing-pages/studio/sources', { cookie: member.cookie }))
        .status,
    ).toBe(404);
    expect(
      (
        await call(app, 'POST', '/api/landing-pages/studio/generate', {
          cookie: member.cookie,
          json: { customer: 'mantu' },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(app, 'GET', '/api/landing-pages/personalized/not-a-ulid', {
          cookie: admin.cookie,
        })
      ).status,
    ).toBe(404);

    const montuGen = await call(app, 'POST', '/api/landing-pages/studio/generate', {
      cookie: admin.cookie,
      json: { customer: 'montu' },
    });
    expect(montuGen.status).toBe(400);

    const montuRec = await call(app, 'POST', '/api/landing-pages/studio/recommend-videos', {
      cookie: admin.cookie,
      json: { customer: 'montu' },
    });
    expect(montuRec.status).toBe(400);

    expect((await call(app, 'GET', '/api/public/p/montu-briefing')).status).toBe(404);
  });

  it('records the cinematic skill id only on named generate payloads', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');

    const named = await call(app, 'POST', '/api/landing-pages/studio/generate', {
      cookie: admin.cookie,
      json: { customer: 'mantu', context: 'Operations review.', save: false },
    });
    expect(named.status).toBe(200);
    const namedBody = (await named.json()) as { spec: PersonalizedLandingSpec };
    expect(namedBody.spec.skillId).toBe('mantu-amaris-cinematic-landings');

    const anon = await call(app, 'POST', '/api/landing-pages/studio/generate', {
      cookie: admin.cookie,
      json: {
        customer: 'mantu',
        context: 'Operations review.',
        anonymized: true,
        save: false,
      },
    });
    expect(anon.status).toBe(200);
    const anonBody = (await anon.json()) as { spec: PersonalizedLandingSpec };
    expect(anonBody.spec.skillId).toBeUndefined();
    expect(JSON.stringify(anonBody).toLowerCase()).not.toContain('mantu-amaris');
    expect(JSON.stringify(anonBody).toLowerCase()).not.toContain('cinematic-landings');
  });

  it('discovers Vision studio sources (videos, bids, knowledge, screenings, facts, model) and supports staff video preview', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');

    const cleanVideo = await seedPublishedVideo(deps, admin.user.id, {
      title: 'Supply Chain AI Control Tower',
      section: 'customers',
      serviceLineName: 'Data & AI',
      customerName: 'Helios Logistics',
      summary: 'Automated anomaly detection across 18 regional warehouses.',
      chapters: [
        { startMs: 0, title: 'Control tower overview' },
        { startMs: 42_000, title: 'Forecast accuracy gains' },
      ],
    });
    const revokedVideo = await seedPublishedVideo(deps, admin.user.id, {
      title: 'Revoked Reference Reel',
      section: 'customers',
      revoked: true,
    });

    const bidId = newId(NOW + 200);
    await bidsRepo.insertBid(
      deps.db,
      {
        id: bidId,
        title: 'Helios Data Platform Bid',
        company: 'mantu',
        rfpItemId: null,
        rfpText: 'Need: real-time logistics forecasting across 18 hubs.',
        context: 'Target 34% faster turnaround.',
        fields: [
          {
            id: 'overview',
            label: 'Overview',
            status: 'filled',
            value: 'Deploying a unified forecasting control tower in 12 weeks.',
            reason: null,
            ownerSection: 'bid.drafting',
            rule: 'context',
            citation: null,
          },
        ],
        actorId: admin.user.id,
        at: NOW + 200,
      },
      {
        actorType: 'user',
        actorId: admin.user.id,
        action: 'bid.create',
        targetType: 'bid',
        targetId: bidId,
        at: NOW + 200,
      },
    );

    const factId = newId(NOW + 210);
    await facts.insertFact(
      deps.db,
      factId,
      {
        company: 'mantu',
        kind: 'fact',
        subject: 'Global delivery footprint',
        value: '11,500+ specialists across 60 countries',
        source:
          'Annual Corporate Profile 2026: Mantu operates with 11,500+ specialists across 60 countries.',
        ownerSection: 'bid.qualify',
        reviewDueAt: NOW + 90 * 86_400_000,
      },
      admin.user.id,
      NOW + 210,
      {
        actorType: 'user',
        actorId: admin.user.id,
        action: 'fact.create',
        targetType: 'company_fact',
        targetId: factId,
        at: NOW + 210,
      },
    );

    const uploadedKnowledge = await sendForm(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        new TextEncoder().encode(
          'Logistics Control Tower Architecture\nCut inventory stockouts by 28% across European hubs.',
        ),
        'architecture.txt',
        {
          title: 'Logistics Control Tower Architecture',
          kind: 'success_story',
          label: 'case_studies',
          confidentiality: 'external',
        },
      ),
    });
    expect(uploadedKnowledge.status).toBe(201);

    const { tokenHash } = await newShareToken();
    const shareId = await shares.createScreening(deps.db, {
      tokenHash,
      createdBy: admin.user.id,
      title: 'Helios Pre-Read Screening',
      message: 'Review before steering call',
      expiresAt: NOW + 14 * 86_400_000,
      watermark: false,
      createdAt: NOW + 220,
      videoIds: [cleanVideo.videoId],
      recipients: ['claire@helios.example'],
      audits: [],
    });
    const viewerId = newId(NOW + 225);
    await env.DB.prepare(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES (?, ?, ?, ?, 'invited', ?, ?)`,
    )
      .bind(viewerId, shareId, 'claire@helios.example', 'helios.example', NOW + 225, NOW + 225)
      .run();
    await rooms.askQuestion(deps.db, {
      shareId,
      viewerId,
      videoId: cleanVideo.videoId,
      body: 'How quickly can SAP ERP connectors go live?',
      at: NOW + 230,
    });

    const res = await call(app, 'GET', '/api/landing-pages/studio/sources', {
      cookie: admin.cookie,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as {
      videos: {
        id: string;
        posterUrl: string | null;
        summary: string | null;
        chapters: { title: string; startMs: number }[];
        rightsBlock: string | null;
      }[];
      bids: { id: string; title: string }[];
      knowledge: { id: string; title: string }[];
      screenings: { id: string; title: string; questionCount: number }[];
      facts: { id: string; company: string; subject: string }[];
      model: { saved: boolean; provider: string | null; source: string | null };
    };

    const foundClean = body.videos.find((v) => v.id === cleanVideo.videoId);
    const foundRevoked = body.videos.find((v) => v.id === revokedVideo.videoId);
    expect(foundClean).toMatchObject({
      id: cleanVideo.videoId,
      posterUrl: `/api/landing-pages/studio/videos/${cleanVideo.videoId}/poster`,
      summary: 'Automated anomaly detection across 18 regional warehouses.',
      rightsBlock: null,
    });
    expect(foundClean?.chapters).toHaveLength(2);
    expect(foundRevoked?.rightsBlock).toBe('revoked');

    expect(body.bids.some((b) => b.id === bidId)).toBe(true);
    expect(body.knowledge.some((k) => k.title === 'Logistics Control Tower Architecture')).toBe(
      true,
    );
    expect(body.screenings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: shareId,
          title: 'Helios Pre-Read Screening',
          questionCount: 1,
        }),
      ]),
    );
    expect(body.facts.some((f) => f.id === factId && f.company === 'mantu')).toBe(true);
    expect(body.model).toEqual({ saved: false, provider: null, source: null });

    // Staff video poster & HLS playback grant
    const posterRes = await call(
      app,
      'GET',
      `/api/landing-pages/studio/videos/${cleanVideo.videoId}/poster`,
      { cookie: admin.cookie },
    );
    expect(posterRes.status).toBe(200);
    expect(new TextDecoder().decode(await posterRes.arrayBuffer())).toBe(
      `JPEG-POSTER-${cleanVideo.videoId}`,
    );

    const grantRes = await call(
      app,
      'POST',
      `/api/landing-pages/studio/videos/${cleanVideo.videoId}/playback-grant`,
      { cookie: admin.cookie },
    );
    expect(grantRes.status).toBe(200);
    const grantData = (await grantRes.json()) as { grant: string; base: string };
    const masterRes = await call(app, 'GET', `${grantData.base}master.m3u8`);
    expect(masterRes.status).toBe(200);
    expect(new TextDecoder().decode(await masterRes.arrayBuffer())).toContain(
      `/api/play/${grantData.grant}/720p/index.m3u8`,
    );
  });

  it('recommends relevant Vision videos and strictly filters on anonymization and rights', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');

    const namedLogistics = await seedPublishedVideo(deps, admin.user.id, {
      title: 'Helios Logistics Control Tower Demo',
      section: 'customers',
      serviceLineName: 'Supply Chain Analytics',
      customerName: 'Helios Logistics',
      summary: 'Real-time logistics control tower for warehouse routing.',
    });
    const anonLogistics = await seedPublishedVideo(deps, admin.user.id, {
      title: 'Warehouse Telemetry Control Tower Blueprint',
      section: 'anonymised',
      serviceLineName: 'Supply Chain Analytics',
      summary: 'Real-time warehouse routing telemetry and forecasting pipeline.',
    });
    const revokedLogistics = await seedPublishedVideo(deps, admin.user.id, {
      title: 'Revoked Warehouse Telemetry Walkthrough',
      section: 'anonymised',
      revoked: true,
    });

    const namedRec = await call(app, 'POST', '/api/landing-pages/studio/recommend-videos', {
      cookie: admin.cookie,
      json: {
        customer: 'mantu',
        recipientCompany: 'Helios Logistics',
        context: 'We need a real-time warehouse routing control tower.',
        anonymized: false,
      },
    });
    expect(namedRec.status).toBe(200);
    const namedItems = ((await namedRec.json()) as { items: { id: string; score: number }[] })
      .items;
    expect(namedItems.map((i) => i.id)).not.toContain(revokedLogistics.videoId);
    expect(namedItems[0]?.id).toBe(namedLogistics.videoId);

    const anonRec = await call(app, 'POST', '/api/landing-pages/studio/recommend-videos', {
      cookie: admin.cookie,
      json: {
        customer: 'mantu',
        recipientCompany: 'Helios Logistics',
        context: 'We need a real-time warehouse routing control tower.',
        anonymized: true,
      },
    });
    expect(anonRec.status).toBe(200);
    const anonItems = (
      (await anonRec.json()) as { items: { id: string; section: string; customers: string[] }[] }
    ).items;
    expect(anonItems.map((i) => i.id)).toEqual([anonLogistics.videoId]);
    expect(anonItems[0]?.section).toBe('anonymised');
    expect(anonItems[0]?.customers).toEqual([]);
  });

  it('generates a multi-source landing from multipart upload + bid + meeting notes + facts + Vision video', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');

    const video = await seedPublishedVideo(deps, admin.user.id, {
      title: 'Cloud Migration Accelerator Walkthrough',
      section: 'customers',
      serviceLineName: 'Cloud & DevOps',
      summary: 'Zero-downtime database and Kubernetes migration playbook.',
      chapters: [
        { startMs: 0, title: 'Landing zone setup' },
        { startMs: 60_000, title: 'Cutover rehearsal' },
      ],
    });

    const bidId = newId(NOW + 300);
    await bidsRepo.insertBid(
      deps.db,
      {
        id: bidId,
        title: 'European Cloud Modernization Proposal',
        company: 'amaris',
        rfpItemId: null,
        rfpText: 'Migrate 45 legacy workloads with 99.95% uptime SLA.',
        context: 'Cut cloud run cost by 22% over 12 months.',
        fields: [
          {
            id: 'overview',
            label: 'Overview',
            status: 'filled',
            value:
              'Three-wave cloud migration across 45 workloads over 16 weeks with 99.95% uptime.',
            reason: null,
            ownerSection: 'bid.solution',
            rule: 'context',
            citation: null,
          },
        ],
        actorId: admin.user.id,
        at: NOW + 300,
      },
      {
        actorType: 'user',
        actorId: admin.user.id,
        action: 'bid.create',
        targetType: 'bid',
        targetId: bidId,
        at: NOW + 300,
      },
    );

    const factId = newId(NOW + 310);
    await facts.insertFact(
      deps.db,
      factId,
      {
        company: 'amaris',
        kind: 'fact',
        subject: 'Cloud certified architects',
        value: '850+ AWS and Azure certified engineers',
        source:
          'Amaris Practice Register 2026: Practice includes 850+ AWS and Azure certified engineers.',
        ownerSection: 'bid.solution',
        reviewDueAt: NOW + 90 * 86_400_000,
      },
      admin.user.id,
      NOW + 310,
      {
        actorType: 'user',
        actorId: admin.user.id,
        action: 'fact.create',
        targetType: 'company_fact',
        targetId: factId,
        at: NOW + 310,
      },
    );

    const form = new FormData();
    form.set('customer', 'amaris');
    form.set('recipientCompany', 'Nordic Energy');
    form.set('recipientName', 'Soren Lind');
    form.set('archetype', 'editorial-dossier');
    form.set('anonymized', 'false');
    form.set('context', 'Executive modernization dossier for Nordic Energy leadership.');
    form.set(
      'meetingNotes',
      'Soren: Confirm ISO 27001 landing zone readiness?\nAmaris Lead: Share cutover checklist by Friday.',
    );
    form.set('bidId', bidId);
    form.set('videoIds', JSON.stringify([video.videoId]));
    form.set('includeCompanyFacts', 'true');
    form.set(
      'news',
      JSON.stringify([
        {
          title: 'Nordic Energy expands grid telemetry program',
          url: 'https://news.example.com/nordic-energy-telemetry',
          published: '2026-09-12',
        },
      ]),
    );
    form.append(
      'files',
      new File(
        [
          new TextEncoder().encode(
            '# Security & FinOps Baseline\n- Automated FinOps budgets saving 22% in Q1.\n- Zero-trust landing zone templates verified for ISO 27001.\n',
          ),
        ],
        'security-finops.md',
        { type: 'text/markdown' },
      ),
    );

    const generated = await sendForm(app, 'POST', '/api/landing-pages/studio/generate', {
      cookie: admin.cookie,
      body: form,
    });
    expect(generated.status).toBe(201);
    expect(generated.headers.get('cache-control')).toBe('no-store');

    const body = (await generated.json()) as {
      id: string;
      slug: string;
      status: string;
      engine: string;
      saved: boolean;
      spec: PersonalizedLandingSpec;
      quality: { passed: boolean; score: number };
      pack: { artifacts: Record<string, unknown> };
    };

    expect(body.saved).toBe(true);
    expect(body.status).toBe('draft');
    expect(body.engine).toBe('deterministic');
    expect(body.slug).toMatch(/^amaris-[a-z0-9-]+$/);
    expect(body.quality.passed).toBe(true);
    expect(body.quality.score).toBe(100);
    expect(body.spec.archetype).toBe('editorial-dossier');
    expect(body.spec.tokens.accent).toBe('#1C2567');
    expect(body.spec.videos.some((v) => v.id === video.videoId && v.kind === 'library')).toBe(true);
    expect(body.spec.sections.some((s) => s.kind === 'document')).toBe(true);
    expect(body.spec.sections.some((s) => s.kind === 'proposal')).toBe(true);
    expect(body.spec.sections.some((s) => s.kind === 'fact')).toBe(true);
    expect(body.spec.meetingBrief.length).toBeGreaterThanOrEqual(2);

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('Art Director');
    expect(serialized).not.toContain('Visual Critic');
    expect(serialized).not.toContain('UX Architect');
    expect(serialized).not.toContain('Frontend Builder');
    expect(serialized.toLowerCase()).not.toContain('montu');

    // Auto-match videos with save: false does not create a DB record
    const preview = await call(app, 'POST', '/api/landing-pages/studio/generate', {
      cookie: admin.cookie,
      json: {
        customer: 'amaris',
        context: 'Zero-downtime Kubernetes cloud migration playbook.',
        autoMatchVideos: true,
        save: false,
      },
    });
    expect(preview.status).toBe(200);
    const previewBody = (await preview.json()) as {
      id: string | null;
      saved: boolean;
      spec: PersonalizedLandingSpec;
    };
    expect(previewBody.id).toBeNull();
    expect(previewBody.saved).toBe(false);
    expect(previewBody.spec.videos.some((v) => v.id === video.videoId)).toBe(true);

    const listed = await personalizedLandingsRepo.listLandings(deps.db);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe(body.id);
  });

  it('supports Anthropic and Gemini multi-pass LLM generation, Pass 2 polish, and secret-leak rejection', async () => {
    // Direct unit checks on callLandingProviderModel headers & secret guard
    const anthropicKey = 'sk-ant-synthetic-test-key-0123456789';
    const geminiKey = 'AIzaSySyntheticTestKey0123456789ABCDEF';
    let seenAnthropicHeaders = new Headers();
    const anthropicText = await callLandingProviderModel({
      provider: 'anthropic',
      apiKey: anthropicKey,
      prompt: { system: 'Return JSON', user: 'Brief' },
      fetchImpl: async (_url, init) => {
        seenAnthropicHeaders = new Headers(init?.headers);
        return new Response(
          JSON.stringify({ content: [{ text: '{"headline":"Refined Mantu Brief"}' }] }),
          { status: 200 },
        );
      },
    });
    expect(anthropicText).toBe('{"headline":"Refined Mantu Brief"}');
    expect(seenAnthropicHeaders.get('x-api-key')).toBe(anthropicKey);

    let seenGeminiUrl = '';
    let seenGeminiHeaders = new Headers();
    const geminiText = await callLandingProviderModel({
      provider: 'gemini',
      apiKey: geminiKey,
      prompt: { system: 'Return JSON', user: 'Brief' },
      fetchImpl: async (url, init) => {
        seenGeminiUrl = String(url);
        seenGeminiHeaders = new Headers(init?.headers);
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"headline":"Refined Gemini Brief"}' }] } }],
          }),
          { status: 200 },
        );
      },
    });
    expect(geminiText).toBe('{"headline":"Refined Gemini Brief"}');
    expect(seenGeminiUrl).not.toContain(geminiKey);
    expect(seenGeminiHeaders.get('x-goog-api-key')).toBe(geminiKey);

    const leaked = await callLandingProviderModel({
      provider: 'anthropic',
      apiKey: anthropicKey,
      prompt: { system: 'Return JSON', user: 'Brief' },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ content: [{ text: `{"headline":"Leak ${anthropicKey}"}` }] }),
          { status: 200 },
        ),
    });
    expect(leaked).toBeNull();

    // End-to-end Pass 1 + Pass 2 refinement via /api/landing-pages/studio/generate
    const config = testConfig();
    config.secrets = { ...config.secrets, mcpCredentialKey: 'm'.repeat(32) };
    const deps = testDeps({ config });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');

    const saveAnthropic = await call(app, 'PUT', '/api/landing-pages/studio/model-key', {
      cookie: admin.cookie,
      json: { provider: 'anthropic', key: anthropicKey },
    });
    expect(saveAnthropic.status).toBe(200);
    expect(await saveAnthropic.json()).toEqual({
      saved: true,
      provider: 'anthropic',
      source: 'landing',
    });

    const storedRow = JSON.stringify(await settingsRepo.get(deps.db, 'landing-model-key'));
    expect(storedRow).not.toContain(anthropicKey);

    // Pass 1 returns a generic CTA ("Click here"), triggering Pass 2 polish call
    let callCount = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            content: [
              {
                text: JSON.stringify({
                  headline: 'Pass One Strategic Transformation Brief',
                  ctaLabel: 'Click here',
                }),
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          content: [
            {
              text: JSON.stringify({
                headline: 'Polished Pass Two Executive Brief',
                ctaLabel: 'Review the transformation roadmap',
              }),
            },
          ],
        }),
        { status: 200 },
      );
    });

    const genAnthropic = await call(app, 'POST', '/api/landing-pages/studio/generate', {
      cookie: admin.cookie,
      json: {
        customer: 'mantu',
        recipientCompany: 'Vanguard Retail',
        context: 'AI merchandising platform rollout across 120 stores.',
        save: false,
      },
    });
    expect(genAnthropic.status).toBe(200);
    const anthropicBody = (await genAnthropic.json()) as {
      engine: string;
      spec: PersonalizedLandingSpec;
      quality: { passed: boolean };
    };
    expect(callCount).toBe(2);
    expect(anthropicBody.engine).toBe('anthropic');
    expect(anthropicBody.spec.headline).toBe('Polished Pass Two Executive Brief');
    expect(anthropicBody.spec.ctaLabel).toBe('Review the transformation roadmap');
    expect(anthropicBody.quality.passed).toBe(true);
    expect(JSON.stringify(anthropicBody)).not.toContain(anthropicKey);
    fetchSpy.mockRestore();

    // Switch to Gemini key and verify Gemini end-to-end generation + secret-leak fallback
    const saveGemini = await call(app, 'PUT', '/api/landing-pages/studio/model-key', {
      cookie: admin.cookie,
      json: { provider: 'gemini', key: geminiKey },
    });
    expect(await saveGemini.json()).toEqual({
      saved: true,
      provider: 'gemini',
      source: 'landing',
    });

    const geminiOkSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      headline: 'Gemini Executive Briefing for Vanguard Retail',
                      ctaLabel: 'Explore the rollout brief',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    });
    const genGemini = await call(app, 'POST', '/api/landing-pages/studio/generate', {
      cookie: admin.cookie,
      json: {
        customer: 'mantu',
        recipientCompany: 'Vanguard Retail',
        context: 'AI merchandising platform rollout across 120 stores.',
        save: false,
      },
    });
    expect(genGemini.status).toBe(200);
    const geminiBody = (await genGemini.json()) as {
      engine: string;
      spec: PersonalizedLandingSpec;
    };
    expect(geminiBody.engine).toBe('gemini');
    expect(geminiBody.spec.headline).toBe('Gemini Executive Briefing for Vanguard Retail');
    geminiOkSpy.mockRestore();

    // Secret-leak safety rejection falls back to deterministic engine without leaking secret
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ headline: `Bad echo ${geminiKey}` }) }],
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const leakedFallback = await call(app, 'POST', '/api/landing-pages/studio/generate', {
      cookie: admin.cookie,
      json: {
        customer: 'mantu',
        recipientCompany: 'Vanguard Retail',
        context: 'AI merchandising platform rollout across 120 stores.',
        save: false,
      },
    });
    expect(leakedFallback.status).toBe(200);
    const fallbackBody = (await leakedFallback.json()) as {
      engine: string;
      spec: PersonalizedLandingSpec;
    };
    expect(fallbackBody.engine).toBe('deterministic');
    expect(JSON.stringify(fallbackBody)).not.toContain(geminiKey);

    // Clear studio key and verify fallback to bid-model-key
    await call(app, 'PUT', '/api/landing-pages/studio/model-key', {
      cookie: admin.cookie,
      json: { key: '' },
    });
    await call(app, 'PUT', '/api/bids/model-key', {
      cookie: admin.cookie,
      json: { provider: 'gemini', key: geminiKey },
    });
    const inherited = await call(app, 'GET', '/api/landing-pages/studio/model-key', {
      cookie: admin.cookie,
    });
    expect(await inherited.json()).toEqual({
      saved: true,
      provider: 'gemini',
      source: 'bid',
    });
  });

  it('enforces full lifecycle, revocable public HLS playback grants, story-rights revocation, anonymization, rate limits, and office exports', async () => {
    const clock = { t: NOW, now: () => clock.t };
    const deps = testDeps({ clock });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');

    const attachedVideo = await seedPublishedVideo(deps, admin.user.id, {
      title: 'Helios Fleet Optimization Film',
      section: 'customers',
      customerName: 'Helios Logistics',
      summary: 'Fleet dispatch savings of 19% across European corridors.',
      chapters: [{ startMs: 0, title: 'Dispatch architecture' }],
    });
    const unattachedVideo = await seedPublishedVideo(deps, admin.user.id, {
      title: 'Unattached Library Film',
      section: 'customers',
    });
    const anonVideo = await seedPublishedVideo(deps, admin.user.id, {
      title: 'Fleet Telemetry Architecture Overview',
      section: 'anonymised',
      summary: 'Anonymised routing optimization walkthrough.',
    });

    // 1. Generate draft landing page with attached Vision video
    const created = await call(app, 'POST', '/api/landing-pages/studio/generate', {
      cookie: admin.cookie,
      json: {
        customer: 'mantu',
        recipientCompany: 'Helios Logistics',
        context: 'Dedicated fleet optimization room for Helios Logistics.',
        videoIds: [attachedVideo.videoId],
      },
    });
    expect(created.status).toBe(201);
    const draft = (await created.json()) as { id: string; slug: string; status: string };
    expect(draft.status).toBe('draft');

    // Draft is NOT publicly visible
    expect((await call(app, 'GET', `/api/public/p/${draft.slug}`)).status).toBe(404);
    expect(
      (
        await call(
          app,
          'POST',
          `/api/public/p/${draft.slug}/videos/${attachedVideo.videoId}/playback-grant`,
        )
      ).status,
    ).toBe(404);

    // 2. Publish via PATCH
    const published = await call(app, 'PATCH', `/api/landing-pages/personalized/${draft.id}`, {
      cookie: admin.cookie,
      json: {
        status: 'published',
        title: 'Helios Fleet Optimization Room',
      },
    });
    expect(published.status).toBe(200);
    const pubDetail = (await published.json()) as { status: string; publicUrl: string | null };
    expect(pubDetail.status).toBe('published');
    expect(pubDetail.publicUrl).toBe(`${deps.config.appOrigin}/p/${draft.slug}`);

    // 3. Public GET returns visitor-facing payload only (no pack, quality, createdBy)
    const publicView = await call(app, 'GET', `/api/public/p/${draft.slug}`);
    expect(publicView.status).toBe(200);
    expect(publicView.headers.get('cache-control')).toBe('no-store');
    const viewBody = (await publicView.json()) as {
      slug: string;
      spec: PersonalizedLandingSpec;
      page: { videos: { id: string; poster?: string }[] };
      pack?: unknown;
      quality?: unknown;
      createdBy?: unknown;
    };
    expect(viewBody.slug).toBe(draft.slug);
    expect(viewBody.pack).toBeUndefined();
    expect(viewBody.quality).toBeUndefined();
    expect(viewBody.createdBy).toBeUndefined();
    const publicVid = viewBody.spec.videos.find((v) => v.id === attachedVideo.videoId);
    expect(publicVid?.poster).toBe(
      `/api/public/p/${draft.slug}/videos/${attachedVideo.videoId}/poster`,
    );

    // 4. Public poster works for attached video, 404 for unattached
    const publicPoster = await call(
      app,
      'GET',
      `/api/public/p/${draft.slug}/videos/${attachedVideo.videoId}/poster`,
    );
    expect(publicPoster.status).toBe(200);
    expect(new TextDecoder().decode(await publicPoster.arrayBuffer())).toBe(
      `JPEG-POSTER-${attachedVideo.videoId}`,
    );
    expect(
      (
        await call(
          app,
          'GET',
          `/api/public/p/${draft.slug}/videos/${unattachedVideo.videoId}/poster`,
        )
      ).status,
    ).toBe(404);

    // 5. Public HLS playback grant minting + manifest/segment playback
    const grantRes = await call(
      app,
      'POST',
      `/api/public/p/${draft.slug}/videos/${attachedVideo.videoId}/playback-grant`,
    );
    expect(grantRes.status).toBe(200);
    expect(grantRes.headers.get('cache-control')).toBe('private, no-store');
    const grantBody = (await grantRes.json()) as { grant: string; base: string; exp: number };
    const verifiedClaims = await verifyGrant(
      grantBody.grant,
      deps.config.secrets.playbackSecret,
      clock.now(),
    );
    expect(verifiedClaims?.sub).toBe(`landing:${draft.id}`);
    expect(verifiedClaims?.videoId).toBe(attachedVideo.videoId);

    // Unattached video is refused
    expect(
      (
        await call(
          app,
          'POST',
          `/api/public/p/${draft.slug}/videos/${unattachedVideo.videoId}/playback-grant`,
        )
      ).status,
    ).toBe(404);

    const master = await call(app, 'GET', `${grantBody.base}master.m3u8`);
    expect(master.status).toBe(200);
    expect(new TextDecoder().decode(await master.arrayBuffer())).toContain(
      `/api/play/${grantBody.grant}/720p/index.m3u8`,
    );
    const variant = await call(app, 'GET', `${grantBody.base}720p/index.m3u8`);
    expect(variant.status).toBe(200);
    expect(new TextDecoder().decode(await variant.arrayBuffer())).toContain(
      `/api/play/${grantBody.grant}/720p/seg_00001.ts`,
    );
    const segment = await call(app, 'GET', `${grantBody.base}720p/seg_00001.ts`);
    expect(segment.status).toBe(200);
    expect(new Uint8Array(await segment.arrayBuffer())).toEqual(SEGMENT_BYTES);

    // 6. Archiving landing page IMMEDIATELY revokes the already-minted HLS grant!
    const archived = await call(app, 'PATCH', `/api/landing-pages/personalized/${draft.id}`, {
      cookie: admin.cookie,
      json: { status: 'archived' },
    });
    expect(archived.status).toBe(200);
    expect((await call(app, 'GET', `/api/public/p/${draft.slug}`)).status).toBe(404);
    expect((await call(app, 'GET', `${grantBody.base}master.m3u8`)).status).toBe(403);
    expect((await call(app, 'GET', `${grantBody.base}720p/seg_00001.ts`)).status).toBe(403);

    // 7. Re-publish, then revoke video story rights -> segment stops immediately & public view drops video
    await call(app, 'PATCH', `/api/landing-pages/personalized/${draft.id}`, {
      cookie: admin.cookie,
      json: { status: 'published' },
    });
    expect((await call(app, 'GET', `${grantBody.base}720p/seg_00001.ts`)).status).toBe(200);

    await rooms.putRights(deps.db, {
      videoId: attachedVideo.videoId,
      rights: {
        status: 'revoked',
        audience: 'external',
        channels: ['link'],
        evidenceSource: 'Client withdrawal',
        evidenceDate: clock.now(),
        caveats: null,
        approvedVersionId: attachedVideo.versionId,
        reviewDueAt: null,
        expiresAt: null,
        ownerRole: null,
      },
      by: admin.user.id,
      at: clock.now(),
      audit: {
        actorType: 'user',
        actorId: admin.user.id,
        action: 'video.rights_update',
        targetType: 'video',
        targetId: attachedVideo.videoId,
        at: clock.now(),
      },
    });

    expect((await call(app, 'GET', `${grantBody.base}720p/seg_00001.ts`)).status).toBe(403);
    expect(
      (
        await call(
          app,
          'POST',
          `/api/public/p/${draft.slug}/videos/${attachedVideo.videoId}/playback-grant`,
        )
      ).status,
    ).toBe(404);
    const afterRevokeView = await call(app, 'GET', `/api/public/p/${draft.slug}`);
    expect(afterRevokeView.status).toBe(200);
    const afterRevokeBody = (await afterRevokeView.json()) as {
      spec: PersonalizedLandingSpec;
      page: { videos: { id: string }[] };
    };
    expect(afterRevokeBody.spec.videos.some((v) => v.id === attachedVideo.videoId)).toBe(false);
    expect(afterRevokeBody.page.videos.some((v) => v.id === attachedVideo.videoId)).toBe(false);

    // 8. Export personalized landing to PPTX, DOCX, TXT
    const pptx = await call(app, 'GET', `/api/landing-pages/personalized/${draft.id}/pptx`, {
      cookie: admin.cookie,
    });
    expect(pptx.status).toBe(200);
    expect(pptx.headers.get('content-type')).toBe(PPTX);
    expect((await pptx.arrayBuffer()).byteLength).toBeGreaterThan(500);

    const docx = await call(app, 'GET', `/api/landing-pages/personalized/${draft.id}/docx`, {
      cookie: admin.cookie,
    });
    expect(docx.status).toBe(200);
    expect(docx.headers.get('content-type')).toBe(DOCX);
    expect(await parseDocument(new Uint8Array(await docx.arrayBuffer()), DOCX)).toContain(
      'Helios Fleet Optimization Room',
    );

    const txt = await call(app, 'GET', `/api/landing-pages/personalized/${draft.id}/txt`, {
      cookie: admin.cookie,
    });
    expect(txt.status).toBe(200);
    expect(txt.headers.get('content-type')).toContain('text/plain');
    const txtContent = await txt.text();
    expect(txtContent).toContain('Helios Fleet Optimization Room');
    expect(txtContent).not.toContain('<');

    // 9. Strict anonymization enforcement on generation, publishing, public view & playback
    const rejectedNamedVideo = await call(app, 'POST', '/api/landing-pages/studio/generate', {
      cookie: admin.cookie,
      json: {
        customer: 'mantu',
        recipientCompany: 'Helios Logistics',
        anonymized: true,
        videoIds: [unattachedVideo.videoId],
      },
    });
    expect(rejectedNamedVideo.status).toBe(400);

    const anonGen = await call(app, 'POST', '/api/landing-pages/studio/generate', {
      cookie: admin.cookie,
      json: {
        customer: 'mantu',
        recipientCompany: 'Helios Logistics',
        recipientName: 'Claire Martin',
        context: 'Mantu prepared a fleet routing blueprint for Helios Logistics.',
        anonymized: true,
        videoIds: [anonVideo.videoId],
      },
    });
    expect(anonGen.status).toBe(201);
    const anonDraft = (await anonGen.json()) as { id: string; slug: string };
    expect(anonDraft.slug.toLowerCase()).not.toContain('mantu');
    expect(anonDraft.slug.toLowerCase()).not.toContain('helios');

    await call(app, 'PATCH', `/api/landing-pages/personalized/${anonDraft.id}`, {
      cookie: admin.cookie,
      json: { status: 'published' },
    });

    const anonPublic = await call(app, 'GET', `/api/public/p/${anonDraft.slug}`);
    expect(anonPublic.status).toBe(200);
    const anonPayload = JSON.stringify(await anonPublic.json()).toLowerCase();
    expect(anonPayload).not.toContain('mantu');
    expect(anonPayload).not.toContain('amaris');
    expect(anonPayload).not.toContain('montu');
    expect(anonPayload).not.toContain('helios');
    expect(anonPayload).not.toContain('claire martin');

    // Public playback works for anonymised video on anonymized landing
    const anonGrant = await call(
      app,
      'POST',
      `/api/public/p/${anonDraft.slug}/videos/${anonVideo.videoId}/playback-grant`,
      { headers: { 'CF-Connecting-IP': '198.51.100.42' } },
    );
    expect(anonGrant.status).toBe(200);

    // Rate limit enforcement on public playback grant endpoint (60/min -> 61st is 429)
    for (let i = 1; i < SEARCH_PER_MINUTE; i += 1) {
      const ok = await call(
        app,
        'POST',
        `/api/public/p/${anonDraft.slug}/videos/${anonVideo.videoId}/playback-grant`,
        { headers: { 'CF-Connecting-IP': '198.51.100.42' } },
      );
      expect(ok.status).toBe(200);
    }
    const throttled = await call(
      app,
      'POST',
      `/api/public/p/${anonDraft.slug}/videos/${anonVideo.videoId}/playback-grant`,
      { headers: { 'CF-Connecting-IP': '198.51.100.42' } },
    );
    expect(throttled.status).toBe(429);

    // If the video is later reclassified from anonymised to customers, public grant immediately refuses it
    await env.DB.prepare(`UPDATE videos SET section = 'customers' WHERE id = ?`)
      .bind(anonVideo.videoId)
      .run();
    const reclassified = await call(
      app,
      'POST',
      `/api/public/p/${anonDraft.slug}/videos/${anonVideo.videoId}/playback-grant`,
      { headers: { 'CF-Connecting-IP': '203.0.113.99' } },
    );
    expect(reclassified.status).toBe(404);

    // 10. List and Delete personalized landing
    const listRes = await call(app, 'GET', '/api/landing-pages/personalized', {
      cookie: admin.cookie,
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: { id: string }[] };
    expect(listBody.items.map((item) => item.id)).toContain(draft.id);

    const del = await call(app, 'DELETE', `/api/landing-pages/personalized/${draft.id}`, {
      cookie: admin.cookie,
    });
    expect(del.status).toBe(204);
    expect(
      (
        await call(app, 'GET', `/api/landing-pages/personalized/${draft.id}`, {
          cookie: admin.cookie,
        })
      ).status,
    ).toBe(404);
  }, 20_000);

  it('keeps legacy /api/landing-pages/model-key response shape exact while supporting optional provider', async () => {
    const config = testConfig();
    config.secrets = { ...config.secrets, mcpCredentialKey: 'p'.repeat(32) };
    const deps = testDeps({ config });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');

    const savedGemini = await call(app, 'PUT', '/api/landing-pages/model-key', {
      cookie: admin.cookie,
      json: { provider: 'gemini', key: 'AIzaSyLegacyProviderTest01234567890' },
    });
    expect(savedGemini.status).toBe(200);
    expect(JSON.stringify(await savedGemini.json())).toBe('{"saved":true}');

    const studioStatus = await call(app, 'GET', '/api/landing-pages/studio/model-key', {
      cookie: admin.cookie,
    });
    expect(await studioStatus.json()).toEqual({
      saved: true,
      provider: 'gemini',
      source: 'landing',
    });

    const badProvider = await call(app, 'PUT', '/api/landing-pages/model-key', {
      cookie: admin.cookie,
      json: { provider: 'unknown-llm', key: 'some-key' },
    });
    expect(badProvider.status).toBe(400);
  });

  it('rejects missing CSRF header on state-changing studio/public POST routes', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const res = await app.request(
      `${ORIGIN}/api/public/p/some-slug/videos/${newId(NOW)}/playback-grant`,
      {
        method: 'POST',
        headers: { Origin: ORIGIN },
      },
    );
    expect(res.status).toBe(403);
  });
});
