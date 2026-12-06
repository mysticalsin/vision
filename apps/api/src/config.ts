import { z } from 'zod';

const secret = z.string().min(32, 'must be at least 32 characters');

const envSchema = z
  .object({
    ENVIRONMENT: z.enum(['production', 'development', 'e2e']),
    APP_ORIGIN: z
      .url()
      .refine((v) => /^https?:\/\//.test(v), 'must be an http(s) URL')
      .transform((v) => new URL(v).origin),
    /** Where viewers send privacy requests; shown on the screening pages. */
    PRIVACY_CONTACT_EMAIL: z
      .email()
      .transform((v) => v.toLowerCase())
      .default('privacy@mantu.com'),
    PLAYBACK_GRANT_TTL_SECONDS: z.coerce.number().int().min(5).max(3600).default(300),
    AI_PROVIDER: z.enum(['workers-ai', 'fake']),
    DECISION_PROVIDER: z.enum(['workers-ai', 'kev', 'fake', 'off']).optional(),
    DECISION_ENDPOINT: z
      .url()
      .refine((v) => /^https?:\/\//.test(v), 'must be an http(s) URL')
      .optional(),
    DECISION_API_KEY: z.string().trim().min(16, 'must be at least 16 characters').optional(),
    DECISION_MODEL: z.string().trim().min(1).max(120).default('kev-latest'),
    EXTRACTION_PROVIDER: z.enum(['workers-ai', 'fake', 'off']).optional(),
    MAILER: z.enum(['dev-outbox', 'cloudflare', 'disabled']),
    MEDIA_PROVIDER: z.enum(['container', 'fake']),
    /** How staff and viewers receive their sign-in code: our own email OTP, or Cloudflare Access One-time PIN. */
    AUTH_PROVIDER: z.enum(['otp', 'cloudflare-access']).default('otp'),
    /** Zero Trust team domain, e.g. `acme.cloudflareaccess.com`. */
    ACCESS_TEAM_DOMAIN: z
      .string()
      .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i, 'must be a hostname like acme.cloudflareaccess.com')
      .transform((v) => v.toLowerCase())
      .optional(),
    /** Application Audience (AUD) tags of the two Access applications. Not secrets. */
    ACCESS_AUD_STAFF: z.string().min(16).optional(),
    ACCESS_AUD_VIEWER: z.string().min(16).optional(),
    OTP_PEPPER: secret,
    SESSION_PEPPER: secret,
    PLAYBACK_SECRET: secret,
    MEDIA_SECRET: secret,
    MEDIA_TOKEN_SECRET: secret,
    SHARE_LINK_KEY: secret,
    /**
     * Seals MCP connection tokens at rest. Optional at boot: only MCP routes need it.
     * Losing it makes stored tokens unreadable. Not a token.
     */
    MCP_CREDENTIAL_KEY: z.string().optional(),
    /** Optional Higgsfield Key ID. The secret never reaches the browser. */
    HIGGSFIELD_KEY_ID: z.string().optional(),
    HIGGSFIELD_KEY_SECRET: z.string().optional(),
    BOOTSTRAP_ADMIN_EMAIL: z.email().transform((v) => v.toLowerCase()),
    /** Optional R2 S3 credentials enabling direct browser-to-R2 presigned multipart uploads. */
    R2_ACCOUNT_ID: z
      .string()
      .trim()
      .regex(/^[a-f0-9]{16,64}$/i, 'must be a Cloudflare account id')
      .optional(),
    R2_BUCKET_NAME: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9-]{1,62}$/, 'must be a valid R2 bucket name')
      .default('vision-media'),
    R2_JURISDICTION: z.enum(['eu', 'default']).default('eu'),
    R2_ACCESS_KEY_ID: z.string().trim().min(16).optional(),
    R2_SECRET_ACCESS_KEY: z.string().trim().min(32).optional(),
  })
  .superRefine((v, ctx) => {
    const decisionProvider =
      v.DECISION_PROVIDER ?? (v.AI_PROVIDER === 'workers-ai' ? 'workers-ai' : 'fake');
    if (decisionProvider === 'kev' && v.DECISION_ENDPOINT === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['DECISION_ENDPOINT'],
        message: 'is required when DECISION_PROVIDER=kev',
      });
    }
    if (v.AUTH_PROVIDER === 'cloudflare-access') {
      for (const name of ['ACCESS_TEAM_DOMAIN', 'ACCESS_AUD_STAFF', 'ACCESS_AUD_VIEWER'] as const) {
        if (v[name] === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: 'is required when AUTH_PROVIDER=cloudflare-access',
          });
        }
      }
    }
    // Only the e2e environment may run very short grants (it exercises refresh constantly).
    if (v.ENVIRONMENT !== 'e2e' && v.PLAYBACK_GRANT_TTL_SECONDS < 30) {
      ctx.addIssue({
        code: 'custom',
        path: ['PLAYBACK_GRANT_TTL_SECONDS'],
        message: 'must be at least 30 outside the e2e environment',
      });
    }
  });

export type DecisionConfig =
  | { provider: 'workers-ai' }
  | { provider: 'fake' }
  | { provider: 'off' }
  | { provider: 'kev'; endpoint: string; apiKey?: string; model: string };

export type AuthConfig =
  | { provider: 'otp' }
  | { provider: 'cloudflare-access'; teamDomain: string; audStaff: string; audViewer: string };

export interface DirectUploadConfig {
  accountId: string;
  bucket: string;
  jurisdiction: 'eu' | 'default';
  accessKeyId: string;
  secretAccessKey: string;
}

export interface AppConfig {
  environment: 'production' | 'development' | 'e2e';
  appOrigin: string;
  playbackGrantTtlSeconds: number;
  privacyContactEmail: string;
  aiProvider: 'workers-ai' | 'fake';
  decision: DecisionConfig;
  extractionProvider: 'workers-ai' | 'fake' | 'off';
  mailer: 'dev-outbox' | 'cloudflare' | 'disabled';
  mediaProvider: 'container' | 'fake';
  auth: AuthConfig;
  /** Present when R2 S3 presign secrets are configured; null falls back to Worker-proxied uploads. */
  directUpload?: DirectUploadConfig | null;
  secrets: {
    otpPepper: string;
    sessionPepper: string;
    playbackSecret: string;
    /** Shared with the media container (X-Media-Secret and its env). Never signs anything. */
    mediaSecret: string;
    /** Worker-only: signs and verifies the storage tokens handed to the container. */
    mediaTokenSecret: string;
    /** Seals share tokens at rest so their creators can copy a link again. Losing it makes old links unrecoverable. */
    shareLinkKey: string;
    /** Seals MCP connection tokens at rest (AES-GCM). Losing it makes stored tokens unreadable. */
    /** Null when the secret is absent. MCP routes then fail closed; the rest of the API still boots. */
    mcpCredentialKey: string | null;
    /** Present together when the Worker env supplies a Higgsfield key. */
    higgsfieldKeyId: string | null;
    higgsfieldKeySecret: string | null;
    bootstrapAdminEmail: string;
  };
}

/**
 * A missing, empty, short, or colliding MCP key is absent. The value is never returned.
 * Collision is the trimmed, Unicode-normalised bytes, or a base64 or percent-encoding of them,
 * against the share-link key and the other secrets. MCP routes then fail closed; the rest of the API still boots.
 */
function usableMcpKey(key: string | undefined, others: readonly string[]): string | null {
  if (key === undefined) return null;
  const canonical = canonicalSecret(key);
  if (canonical === null || canonical.length < 32) return null;
  const mine = secretForms(canonical);
  for (const other of others) {
    const otherCanonical = canonicalSecret(other);
    if (otherCanonical === null) continue;
    for (const form of secretForms(otherCanonical)) {
      for (const mineForm of mine) {
        if (sameBytes(mineForm, form)) return null;
      }
    }
  }
  return canonical;
}

function presentSecret(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function canonicalSecret(value: string): string | null {
  const trimmed = value
    .trim()
    .replace(/^\uFEFF/u, '')
    .normalize('NFC');
  return trimmed === '' ? null : trimmed;
}

function secretForms(value: string): Uint8Array<ArrayBufferLike>[] {
  const forms: Uint8Array<ArrayBufferLike>[] = [new TextEncoder().encode(value)];
  const decoded = decodeBase64(value);
  if (decoded) forms.push(decoded);
  if (value.includes('%')) {
    try {
      const text = decodeURIComponent(value).normalize('NFC');
      if (text !== value) forms.push(new TextEncoder().encode(text));
    } catch {
      // Not a percent-encoding of a secret. Ignore it.
    }
  }
  return forms;
}

function decodeBase64(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(value) || value.length < 4) return null;
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const remainder = padded.length % 4;
  const body = remainder === 0 ? padded : padded + '='.repeat(4 - remainder);
  try {
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes.length > 0 ? bytes : null;
  } catch {
    return null;
  }
}

function sameBytes(left: Uint8Array<ArrayBufferLike>, right: Uint8Array<ArrayBufferLike>): boolean {
  if (left.byteLength !== right.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < left.byteLength; i += 1) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

/**
 * Builds the typed config from env vars and secrets (Worker `env` or `process.env`).
 * Throws one error naming every invalid variable; values are never included.
 */
export function loadConfig(source: object): AppConfig {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid configuration: ${describeIssues(parsed.error.issues)}`);
  }
  const v = parsed.data;

  const decisionProvider =
    v.DECISION_PROVIDER ?? (v.AI_PROVIDER === 'workers-ai' ? 'workers-ai' : 'fake');
  const extractionProvider =
    v.EXTRACTION_PROVIDER ?? (v.AI_PROVIDER === 'workers-ai' ? 'workers-ai' : 'fake');

  if (v.ENVIRONMENT === 'production') {
    const problems: string[] = [];
    if (!v.APP_ORIGIN.startsWith('https://'))
      problems.push('APP_ORIGIN: must be https in production');
    if (v.AI_PROVIDER === 'fake') problems.push('AI_PROVIDER: fake is not allowed in production');
    if (decisionProvider === 'fake')
      problems.push('DECISION_PROVIDER: fake is not allowed in production');
    if (extractionProvider === 'fake')
      problems.push('EXTRACTION_PROVIDER: fake is not allowed in production');
    if (decisionProvider === 'kev') {
      if (!v.DECISION_ENDPOINT?.startsWith('https://')) {
        problems.push('DECISION_ENDPOINT: must be https in production');
      }
      if (!v.DECISION_API_KEY) {
        problems.push('DECISION_API_KEY: is required when DECISION_PROVIDER=kev in production');
      }
    }
    if (v.MEDIA_PROVIDER === 'fake')
      problems.push('MEDIA_PROVIDER: fake is not allowed in production');
    if (v.MAILER === 'dev-outbox') problems.push('MAILER: dev-outbox is not allowed in production');
    if (problems.length > 0) throw new Error(`Invalid configuration: ${problems.join('; ')}`);
  }

  const decision: DecisionConfig =
    decisionProvider === 'kev'
      ? {
          provider: 'kev',
          // Present: superRefine refuses DECISION_PROVIDER=kev without DECISION_ENDPOINT.
          endpoint: v.DECISION_ENDPOINT ?? '',
          ...(v.DECISION_API_KEY ? { apiKey: v.DECISION_API_KEY } : {}),
          model: v.DECISION_MODEL,
        }
      : { provider: decisionProvider };

  return {
    environment: v.ENVIRONMENT,
    appOrigin: v.APP_ORIGIN,
    playbackGrantTtlSeconds: v.PLAYBACK_GRANT_TTL_SECONDS,
    privacyContactEmail: v.PRIVACY_CONTACT_EMAIL,
    aiProvider: v.AI_PROVIDER,
    decision,
    extractionProvider,
    mailer: v.MAILER,
    mediaProvider: v.MEDIA_PROVIDER,
    auth:
      v.AUTH_PROVIDER === 'cloudflare-access'
        ? {
            provider: 'cloudflare-access',
            // Present: the schema refuses the config otherwise.
            teamDomain: v.ACCESS_TEAM_DOMAIN ?? '',
            audStaff: v.ACCESS_AUD_STAFF ?? '',
            audViewer: v.ACCESS_AUD_VIEWER ?? '',
          }
        : { provider: 'otp' },
    directUpload:
      v.R2_ACCOUNT_ID && v.R2_ACCESS_KEY_ID && v.R2_SECRET_ACCESS_KEY
        ? {
            accountId: v.R2_ACCOUNT_ID,
            bucket: v.R2_BUCKET_NAME,
            jurisdiction: v.R2_JURISDICTION,
            accessKeyId: v.R2_ACCESS_KEY_ID,
            secretAccessKey: v.R2_SECRET_ACCESS_KEY,
          }
        : null,
    secrets: {
      otpPepper: v.OTP_PEPPER,
      sessionPepper: v.SESSION_PEPPER,
      playbackSecret: v.PLAYBACK_SECRET,
      mediaSecret: v.MEDIA_SECRET,
      mediaTokenSecret: v.MEDIA_TOKEN_SECRET,
      shareLinkKey: v.SHARE_LINK_KEY,
      // A missing, short, or colliding key leaves MCP routes closed. It does not stop boot.
      mcpCredentialKey: usableMcpKey(v.MCP_CREDENTIAL_KEY, [
        v.SHARE_LINK_KEY,
        v.OTP_PEPPER,
        v.SESSION_PEPPER,
        v.PLAYBACK_SECRET,
        v.MEDIA_SECRET,
        v.MEDIA_TOKEN_SECRET,
      ]),
      bootstrapAdminEmail: v.BOOTSTRAP_ADMIN_EMAIL,
      higgsfieldKeyId: presentSecret(v.HIGGSFIELD_KEY_ID),
      higgsfieldKeySecret: presentSecret(v.HIGGSFIELD_KEY_SECRET),
    },
  };
}

function describeIssues(issues: readonly z.core.$ZodIssue[]): string {
  return issues.map((i) => `${String(i.path[0] ?? '(config)')}: ${i.message}`).join('; ');
}
