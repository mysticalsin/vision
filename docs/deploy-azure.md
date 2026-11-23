# Deploy to Azure (later phase)

**Status: planned, not built.** The ports, the Cloudflare adapters and a Node entry point that compiles exist. The Azure adapters do not. They arrive when Mantu has an Azure subscription and an Entra app registration, so they can be tested for real instead of shipped untested. `apps/api/src/node.ts` fails on purpose, with a message pointing here, until they exist.

Read [architecture.md](architecture.md) first.

## Service mapping

| Concern | Cloudflare today | Azure |
|---|---|---|
| API and SPA | Worker with static assets | Azure Container Apps running the Hono app on Node (`@hono/node-server`), SPA served by the same app or by Static Web Apps / Blob static site |
| Database | D1 (`eu`) | Azure Database for PostgreSQL, Flexible Server, EU region |
| Vector search | Vectorize | `pgvector` in the same PostgreSQL (simplest), or Azure AI Search |
| Keyword search | SQLite FTS5 | PostgreSQL full-text search (`tsvector`, GIN index) |
| Object storage | R2 (`eu`) | Blob Storage, EU region, private containers |
| Media processing | Cloudflare Containers | Container Apps Jobs (same Docker image) |
| Orchestration | Workflows | Durable Functions, or Service Bus plus a worker |
| AI | Workers AI (demo only) | Azure OpenAI in an EU Data Zone deployment (transcription, chat with vision, embeddings) |
| Email | Cloudflare Email Service | Azure Communication Services Email |
| Rate limits | D1 counters | PostgreSQL counters |
| Sign-in | Email code | Email code plus Entra ID ([entra-id.md](entra-id.md)) |
| Secrets | Worker secrets | Key Vault, referenced from Container Apps secrets |
| Scheduling | Cron trigger | Container Apps Job on a cron schedule, or a timer-triggered function |
| Logs | `wrangler tail` | Log Analytics, Application Insights |

Azure OpenAI in an EU Data Zone is what removes the "demo content only" limit. The Workers AI banner in admin settings is driven by `AI_PROVIDER=workers-ai` (`demoAiBanner` in `admin-settings.ts`). With the Azure adapter that value changes and the banner goes away.

## Adapters to implement

All behind the interfaces in `packages/core/src/ports.ts`. Each needs its own unit tests and an integration run against a real Azure resource.

| Adapter | Port | Notes |
|---|---|---|
| Postgres `Db` and repositories | `Db` plus `OtpStore`, `SessionStore`, `PipelineStore`, `RetentionStore`, `RateLimiter` | Biggest piece. See the migration below. |
| `BlobStorage` | `Storage` | Multipart maps to Blob block uploads (stage block, commit block list). Ranged reads and `deletePrefix` via list plus delete. Keep key layout unchanged. |
| `PgvectorSearchIndex` | `SearchIndex` | `upsert`, cosine `query`, `deleteByIds`. 1024 dimensions with `text-embedding-3-large` reduced to 1024, or a native 1024-d model. |
| `AzureOpenAiAi` | `Ai` | `transcribe` (Whisper deployment), `analyze` (vision chat model with JSON schema output), `embed`. Output must meet the same validators as `WorkersAi`. |
| `AcsEmailMailer` | `Mailer` | Straight send. Needs a verified ACS email domain. |
| `ContainerAppsMediaJobs` | `MediaJobs` | Start a Container Apps Job execution per version, poll its status. The container needs no change: it already talks to the app over HTTP with a scoped token. |
| `DurableWorkflow` or Service Bus runner | `Workflow` | Drive `runPipeline` from `packages/core/src/pipeline.ts`. Needs a `StepRunner` that persists step results and retries. Every step is already idempotent. |
| `EntraOidc` sign-in | Identity (design boundary) | See [entra-id.md](entra-id.md). |
| Node composition | n/a | `createNodeDeps()` in `apps/api/src/node.ts`. Reads config with `loadConfig(process.env)`. |

What does not change: `packages/core`, the Hono routes, the React SPA, the media container.

## Moving the database: D1 to PostgreSQL

The repository layer keeps SQL out of the routes, so the change is contained. It is still a real migration, because the repositories use SQLite and D1 specifics.

### Steps

1. **Re-declare the schema in Drizzle `pg-core`.** Port `packages/db/src/schema.ts` table by table. Mappings:
   - `integer` epoch milliseconds: use `bigint` (mode `number`). Do not use `integer`: 32 bits overflow.
   - `integer(..., { mode: 'boolean' })`: `boolean`.
   - `text(..., { mode: 'json' })`: `jsonb`.
   - IDs are ULID text. Keep `text` or `char(26)`.
   - Foreign keys, unique and secondary indexes carry over unchanged.
2. **Replace the client.** `packages/db/src/client.ts` types `Db` as `DrizzleD1Database`. Change it to the node-postgres or postgres-js Drizzle type, built from a pooled connection string.
3. **Port the SQLite-specific code.** Find it with `grep -rn "rowid\|strftime\|instr(\|INSERT OR IGNORE\|search_fts\|db.batch\|db.run\|db.all" packages/db/src`. Known cases:
   - `db.batch([...])` (atomic in D1): wrap in `db.transaction(async (tx) => ...)`.
   - `db.run(...).meta.changes` in `retention-store.ts`: use the driver's affected-row count. `DELETE ... WHERE rowid IN (SELECT rowid ... LIMIT n)` becomes `DELETE ... WHERE ctid IN (SELECT ctid ... LIMIT n)` or a primary-key subquery.
   - `INSERT OR IGNORE` (migration `0003`): `INSERT ... ON CONFLICT DO NOTHING`.
   - `strftime('%s','now')` in seeds: `(extract(epoch from now()) * 1000)::bigint`.
   - `instr(lower(col), email)` in `privacy.ts`: `position(email in lower(col)) > 0` or `ILIKE`. The JSON text columns become `jsonb`, so the erase's redaction should read and write `jsonb` values.
   - The 100-bound-parameter workarounds for D1 (`inArray` batches of 90, 500-row delete batches) can stay or go. They do no harm.
4. **Full-text search.** Replace the `search_fts` FTS5 table and its three triggers (`0002_fts.sql`) with a generated `tsvector` column on `search_chunks` and a GIN index. Query with `websearch_to_tsquery` or `plainto_tsquery`. The query builder currently tokenises user input and quotes each term for FTS5 (so no raw `MATCH` syntax reaches the engine): keep that principle and build a `tsquery` from the same tokens. Choose the text-search configuration per language (`english`, `french`), or `simple` to match the current behaviour.
5. **Vectors.** Create `search_vectors (id text primary key, video_id text, embedding vector(1024))` with an HNSW index (`vector_cosine_ops`). Re-embed everything with the new provider (see below). Never mix vectors from two models in one index.
6. **Migrations tooling.** Generate Postgres migrations with `drizzle-kit` into a new `packages/db/migrations-pg`. Keep the D1 folder until cut-over.
7. **Export from D1.** `cd apps/api && npx wrangler d1 export vision --remote --output vision-export.sql --no-schema`. For a large database export per table (`--table`). Treat the file as personal data: store it encrypted, delete it afterwards.
8. **Import script.** Write a one-off script (`scripts/migrate-d1-to-pg.ts`) that reads the export, converts types (booleans, JSON text to `jsonb`), inserts in dependency order (users, allowed domains, taxonomy, customers, videos, versions, analysis, detections, shares, viewers, events, stats, audit, settings), and then compares row counts per table. Skip `search_fts` internals, `otp_challenges`, `rate_limits`, `sessions`, `viewer_sessions` and `dev_outbox`: they are short-lived. Everyone signs in again at cut-over.
9. **Copy objects.** R2 to Blob with `azcopy` or `rclone` (R2 speaks the S3 API). Keep key names identical: `videos/<videoId>/versions/<versionId>/...`.
10. **Re-embed.** Rebuild `search_chunks` vectors: for each video, read `search_chunks.text`, call the new `embed`, upsert. Re-run relevance calibration (it is also a pending item for `bge-m3` itself, see the verification list in [deploy-cloudflare.md](deploy-cloudflare.md#verification-filled-during-first-deployment)): cosine scores differ between models, so any cut-off in the hybrid search merge must be re-tuned.
11. **Cut over.** Freeze writes (maintenance page or read-only), take a final export and import, switch DNS or the Entra redirect URI, then smoke test with [deploy-cloudflare.md](deploy-cloudflare.md#smoke-checks) adapted to the new origin.
12. **Keep D1 and R2 for a rollback window**, then delete them. Cloudflare Time Travel keeps 30 days of D1 history.

### Verify the migration

- Row counts match per table.
- Sample 20 videos: transcript, chapters, detections and customer links are identical.
- `view_stats` totals per share match.
- A search for an exact customer name and a meaning-based query both find the right video.
- A fresh upload goes through the whole pipeline on Container Apps Jobs.
- The privacy export for a known viewer address returns the same data on both sides.

## Node-specific notes from the code review

These matter the moment the app leaves Workers.

1. **Client IP.** Rate limits and `ipPrefix` read `CF-Connecting-IP` (`middleware/context.ts`, `routes/auth.ts`, `routes/public-share.ts`). On Container Apps that header does not exist, so every client lands in one `unknown` bucket: the per-network limits would throttle everyone together. Add one helper that resolves the client address. Behind Container Apps ingress, use `X-Forwarded-For` and trust it **only** because the ingress sets it; never trust it when the app is reachable directly. Take the right-most address that is not one of your own proxies, not the left-most (the client controls the left).
2. **Origin check.** `middleware/csrf.ts` compares the `Origin` header to `new URL(c.req.url).origin`. On Workers that is the public URL. On Node behind TLS termination the request URL is `http://<internal host>`, so every state-changing request would be refused. Compare against `config.appOrigin` instead (it is already validated and normalised), or rebuild the URL from the forwarded proto and host. Keep the `X-Vision-Request: 1` header requirement.
3. **Secure cookies.** The `__Host-` cookies need `Secure`. The browser sees https at the ingress, but the app sees http. Hono's cookie helper sets the flag regardless, so check nothing downgrades it, and that the ingress does not rewrite `Set-Cookie`.
4. **HTTPS and HSTS.** Terminate TLS at the ingress, disable plain http, keep the `Strict-Transport-Security` header the app sets.
5. **`afterResponse`.** On Workers it uses `waitUntil` so sends cannot be told apart by response timing. On Node it runs inline (`apps/api/src/after-response.ts`), which makes timing observable: a request for a known address would take longer than one for an unknown address. Fix by firing the work without awaiting it and catching errors, or by queueing the send.
6. **Streaming and ranges.** Segment and poster routes stream `Storage` bodies as web streams (`ReadableStream`). `@hono/node-server` supports that, but test `Range` requests and back-pressure on large segments.
7. **Web Crypto.** Core uses `crypto.subtle` and `crypto.getRandomValues`, which exist on Node 22. The constant-time comparison is pure JavaScript on purpose.
8. **Body limits.** Part uploads are 50 MiB, container writes up to 100 MiB. Raise the ingress and server limits to match, and keep `Content-Length` mandatory (uploads without it return 411).
9. **Scheduled work.** `scheduled.ts` is a plain function over `RetentionDeps`. Run it from a Container Apps Job that calls a small entry script (daily, 03:00 UTC to match the Workers cron).
10. **Logging.** Handlers log route patterns and error class names so share tokens and addresses stay out of logs. Keep that rule when moving logs into Application Insights, and set a retention that matches [gdpr/retention.md](gdpr/retention.md).
11. **Secrets.** Same eight names (`OTP_PEPPER`, `SESSION_PEPPER`, `PLAYBACK_SECRET`, `MEDIA_SECRET`, `MEDIA_TOKEN_SECRET`, `SHARE_LINK_KEY`, `MCP_CREDENTIAL_KEY`, `BOOTSTRAP_ADMIN_EMAIL`), from Key Vault into environment variables. `loadConfig` already reads `process.env`. Copy `SHARE_LINK_KEY` across unchanged, or stored share links break. Copy `MCP_CREDENTIAL_KEY` across unchanged, or stored MCP tokens cannot be opened.
12. **Container callback.** The media job calls the app's `/internal/storage/*` over `APP_ORIGIN`. On Azure, make sure the Job can reach the app (same Container Apps environment, internal ingress is fine).

## Effort estimate

Rough, for one engineer who knows the codebase, with an Azure subscription and a test tenant ready. The adapters are the bulk; each is small, and testing against real services is where time goes.

| Work | Estimate |
|---|---|
| Postgres schema, repositories, FTS, pgvector, tests | 5 to 8 days |
| Blob storage adapter (multipart, ranges, prefix delete) | 1 to 2 days |
| Azure OpenAI adapter, prompt and schema tuning, relevance calibration | 3 to 4 days |
| ACS Email adapter and domain verification | 1 day |
| Media jobs on Container Apps Jobs, workflow runner | 3 to 4 days |
| Node composition, client IP, Origin check, `afterResponse`, cron job | 1 to 2 days |
| Entra OIDC ([entra-id.md](entra-id.md)) | 2 to 3 days |
| Infrastructure as code, Key Vault, networking, logging | 2 to 3 days |
| D1 export, import script, object copy, re-embed, rehearsal, cut-over | 3 to 4 days |
| **Total** | **about 4 to 6 weeks elapsed**, 21 to 31 working days |

The estimate is a judgement, not a measurement. Revisit it after the first adapter is done.
