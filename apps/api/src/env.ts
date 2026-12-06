import type { EmailSendBinding, ProcessVideoParams, VisionMedia } from '@vision/cf';

/** Cloudflare bindings, vars and secrets the Worker receives. Bindings that exist only in production are optional. */
export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  ASSETS: Fetcher;
  /** The video processing workflow (class ProcessVideoWorkflow). */
  PROCESS_VIDEO: Workflow<ProcessVideoParams>;
  /** Absent in the `dev` and `e2e` environments (fake providers are used instead). */
  VECTORS?: VectorizeIndex;
  AI?: Ai;
  /** The media container's Durable Object namespace; absent in the `dev` and `e2e` environments (MEDIA_PROVIDER=fake). */
  MEDIA?: DurableObjectNamespace<VisionMedia>;
  /** Cloudflare Email Service `send_email` binding; required when `MAILER=cloudflare`. */
  EMAIL?: EmailSendBinding;
  /** Verified sender address for `MAILER=cloudflare`; paired with `EMAIL`. */
  EMAIL_FROM?: string;

  ENVIRONMENT: string;
  APP_ORIGIN: string;
  AI_PROVIDER: string;
  /**
   * System One decision model provider: 'workers-ai' (Clef-omni + Clef-flash default when AI_PROVIDER=workers-ai),
   * 'kev' (self-hosted/Modal jaredpalmer/kev `/v1/systemone`), 'fake', or 'off'.
   */
  DECISION_PROVIDER?: string;
  /** Base URL for `DECISION_PROVIDER=kev` (e.g. `https://org--kev-serve.modal.run`). */
  DECISION_ENDPOINT?: string;
  /** Optional Bearer API key for `DECISION_PROVIDER=kev` (required in production). */
  DECISION_API_KEY?: string;
  /** Optional model id sent to `DECISION_PROVIDER=kev` (defaults to `kev-latest`). */
  DECISION_MODEL?: string;
  /**
   * System One extraction model provider: 'workers-ai' (Cloudflare Clairic / Clairic-flash, fail-soft preview,
   * default when AI_PROVIDER=workers-ai), 'fake', or 'off'.
   */
  EXTRACTION_PROVIDER?: string;
  MAILER: string;
  MEDIA_PROVIDER: string;
  PLAYBACK_GRANT_TTL_SECONDS?: string;
  /** 'otp' (default) or 'cloudflare-access'; the ACCESS_* vars are required for the latter. */
  AUTH_PROVIDER?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD_STAFF?: string;
  ACCESS_AUD_VIEWER?: string;

  OTP_PEPPER: string;
  SESSION_PEPPER: string;
  PLAYBACK_SECRET: string;
  MEDIA_SECRET: string;
  /** Worker-only; never passed to the container. */
  MEDIA_TOKEN_SECRET: string;
  /** Seals share tokens at rest (AES-GCM) so a screening's creator can copy its link later. */
  SHARE_LINK_KEY: string;
  /** Seals MCP connection tokens at rest (AES-GCM). The value is a Worker secret, never committed. */
  /** Absent until an admin sets it. The rest of the Worker still starts. */
  MCP_CREDENTIAL_KEY?: string;
  /** Optional. Bids Studio can also store a sealed Higgsfield key. Never commit a real value. */
  HIGGSFIELD_KEY_ID?: string;
  HIGGSFIELD_KEY_SECRET?: string;
  BOOTSTRAP_ADMIN_EMAIL: string;
  /**
   * Plain Worker var, not a binding. Unset runs the purge.
   * `off` skips the scheduled purge and logs. `dry-run` reports counts and deletes nothing.
   */
  RETENTION_PURGE?: string;
  /**
   * Optional R2 S3-compatible credentials for direct browser-to-R2 presigned multipart uploads.
   * When all three (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`) are set,
   * browsers PUT upload parts straight to R2 instead of proxying bytes through the Worker.
   */
  R2_ACCOUNT_ID?: string;
  R2_BUCKET_NAME?: string;
  R2_JURISDICTION?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
}
