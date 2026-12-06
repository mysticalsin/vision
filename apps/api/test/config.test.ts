import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const VALID = {
  ENVIRONMENT: 'development',
  APP_ORIGIN: 'http://localhost:8787',
  AI_PROVIDER: 'fake',
  MAILER: 'dev-outbox',
  MEDIA_PROVIDER: 'fake',
  OTP_PEPPER: 'o'.repeat(32),
  SESSION_PEPPER: 's'.repeat(32),
  PLAYBACK_SECRET: 'p'.repeat(32),
  MEDIA_SECRET: 'm'.repeat(32),
  MEDIA_TOKEN_SECRET: 't'.repeat(32),
  SHARE_LINK_KEY: 'l'.repeat(32),
  MCP_CREDENTIAL_KEY: 'k'.repeat(32),
  BOOTSTRAP_ADMIN_EMAIL: 'Admin@Mantu.com',
};

describe('loadConfig', () => {
  it('builds a typed config and applies defaults', () => {
    const config = loadConfig(VALID);
    expect(config).toEqual({
      environment: 'development',
      appOrigin: 'http://localhost:8787',
      playbackGrantTtlSeconds: 300,
      privacyContactEmail: 'privacy@mantu.com',
      aiProvider: 'fake',
      decision: { provider: 'fake' },
      extractionProvider: 'fake',
      mailer: 'dev-outbox',
      mediaProvider: 'fake',
      auth: { provider: 'otp' },
      directUpload: null,
      secrets: {
        otpPepper: 'o'.repeat(32),
        sessionPepper: 's'.repeat(32),
        playbackSecret: 'p'.repeat(32),
        mediaSecret: 'm'.repeat(32),
        mediaTokenSecret: 't'.repeat(32),
        shareLinkKey: 'l'.repeat(32),
        mcpCredentialKey: 'k'.repeat(32),
        higgsfieldKeyId: null,
        higgsfieldKeySecret: null,
        bootstrapAdminEmail: 'admin@mantu.com',
      },
    });
  });

  it('builds directUpload config when all three R2 S3 credentials are provided', () => {
    const config = loadConfig({
      ...VALID,
      R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
      R2_ACCESS_KEY_ID: 'access-key-1234567890',
      R2_SECRET_ACCESS_KEY: 's'.repeat(40),
    });
    expect(config.directUpload).toEqual({
      accountId: '0123456789abcdef0123456789abcdef',
      bucket: 'vision-media',
      jurisdiction: 'eu',
      accessKeyId: 'access-key-1234567890',
      secretAccessKey: 's'.repeat(40),
    });
  });

  it('reads the playback grant TTL from a string var', () => {
    expect(
      loadConfig({ ...VALID, PLAYBACK_GRANT_TTL_SECONDS: '120' }).playbackGrantTtlSeconds,
    ).toBe(120);
  });

  it('reads the privacy contact from PRIVACY_CONTACT_EMAIL and rejects a non-address', () => {
    expect(
      loadConfig({ ...VALID, PRIVACY_CONTACT_EMAIL: 'DPO@Mantu.com' }).privacyContactEmail,
    ).toBe('dpo@mantu.com');
    expect(() => loadConfig({ ...VALID, PRIVACY_CONTACT_EMAIL: 'nope' })).toThrow(
      /PRIVACY_CONTACT_EMAIL/,
    );
  });

  it('allows a grant TTL under 30 seconds only in the e2e environment, and never under 5', () => {
    const short = { ...VALID, PLAYBACK_GRANT_TTL_SECONDS: '10' };
    expect(() => loadConfig(short)).toThrow(/PLAYBACK_GRANT_TTL_SECONDS/);
    expect(() => loadConfig({ ...short, ENVIRONMENT: 'production' })).toThrow(
      /PLAYBACK_GRANT_TTL_SECONDS/,
    );
    expect(loadConfig({ ...short, ENVIRONMENT: 'e2e' }).playbackGrantTtlSeconds).toBe(10);
    expect(() =>
      loadConfig({ ...VALID, ENVIRONMENT: 'e2e', PLAYBACK_GRANT_TTL_SECONDS: '4' }),
    ).toThrow(/PLAYBACK_GRANT_TTL_SECONDS/);
    expect(loadConfig({ ...VALID, PLAYBACK_GRANT_TTL_SECONDS: '30' }).playbackGrantTtlSeconds).toBe(
      30,
    );
  });

  it('normalises APP_ORIGIN to an origin', () => {
    expect(loadConfig({ ...VALID, APP_ORIGIN: 'http://localhost:8787/' }).appOrigin).toBe(
      'http://localhost:8787',
    );
  });

  it('boots without MCP_CREDENTIAL_KEY and treats a short one like a missing key', () => {
    const rest: Record<string, string> = { ...VALID };
    delete rest['MCP_CREDENTIAL_KEY'];
    expect(loadConfig(rest).secrets.mcpCredentialKey).toBeNull();
    const short = 'too-short';
    const loaded = loadConfig({ ...VALID, MCP_CREDENTIAL_KEY: short });
    expect(loaded.secrets.mcpCredentialKey).toBeNull();
    expect(JSON.stringify(loaded)).not.toContain(short);
  });

  it('treats MCP_CREDENTIAL_KEY equal to SHARE_LINK_KEY as a missing key, without echoing either', () => {
    const shared = 'same-key-value-0123456789abcdef0';
    const loaded = loadConfig({ ...VALID, MCP_CREDENTIAL_KEY: shared, SHARE_LINK_KEY: shared });
    expect(loaded.secrets.mcpCredentialKey).toBeNull();
    expect(loaded.secrets.shareLinkKey).toBe(shared);
  });

  it('treats whitespace and encoding variants of the other secrets as a missing MCP key', () => {
    const share = 'l'.repeat(32);
    const padded = loadConfig({ ...VALID, MCP_CREDENTIAL_KEY: ` \n${share} ` });
    expect(padded.secrets.mcpCredentialKey).toBeNull();
    expect(JSON.stringify(padded)).not.toContain(` \n${share} `);
    const pepper = 'o'.repeat(32);
    const samePepper = loadConfig({ ...VALID, MCP_CREDENTIAL_KEY: pepper });
    expect(samePepper.secrets.mcpCredentialKey).toBeNull();
    const encoded = btoa(share);
    const asEncoded = loadConfig({ ...VALID, MCP_CREDENTIAL_KEY: encoded });
    expect(asEncoded.secrets.mcpCredentialKey).toBeNull();
    expect(JSON.stringify(asEncoded)).not.toContain(encoded);
    const spacedDistinct = loadConfig({ ...VALID, MCP_CREDENTIAL_KEY: `  ${'k'.repeat(32)}\n` });
    expect(spacedDistinct.secrets.mcpCredentialKey).toBe('k'.repeat(32));
  });

  it('fails loudly naming every missing secret, never a value', () => {
    const rest: Record<string, string> = { ...VALID };
    delete rest['OTP_PEPPER'];
    delete rest['PLAYBACK_SECRET'];
    const attempt = () => loadConfig(rest);
    expect(attempt).toThrow(/OTP_PEPPER/);
    expect(attempt).toThrow(/PLAYBACK_SECRET/);
  });

  it('rejects short secrets without echoing them', () => {
    const attempt = () => loadConfig({ ...VALID, SESSION_PEPPER: 'short-secret' });
    expect(attempt).toThrow(/SESSION_PEPPER/);
    expect(attempt).not.toThrow(/short-secret/);
  });

  it.each([
    ['ENVIRONMENT', 'staging'],
    ['AI_PROVIDER', 'openai'],
    ['MAILER', 'smtp'],
    ['MEDIA_PROVIDER', 'lambda'],
    ['APP_ORIGIN', 'not a url'],
    ['APP_ORIGIN', 'ftp://example.com'],
    ['BOOTSTRAP_ADMIN_EMAIL', 'not-an-email'],
    ['PLAYBACK_GRANT_TTL_SECONDS', '0'],
    ['PLAYBACK_GRANT_TTL_SECONDS', 'abc'],
  ])('rejects an invalid %s (%s)', (key, value) => {
    expect(() => loadConfig({ ...VALID, [key]: value })).toThrow(new RegExp(key));
  });

  describe('production safety', () => {
    const PROD = {
      ...VALID,
      ENVIRONMENT: 'production',
      APP_ORIGIN: 'https://vision.mantu.example',
      MAILER: 'cloudflare',
      AI_PROVIDER: 'workers-ai',
      MEDIA_PROVIDER: 'container',
    };

    it('accepts a complete production config', () => {
      expect(loadConfig(PROD).environment).toBe('production');
    });

    it('requires an https origin', () => {
      expect(() => loadConfig({ ...PROD, APP_ORIGIN: 'http://vision.mantu.example' })).toThrow(
        /APP_ORIGIN/,
      );
    });

    it('refuses fake providers', () => {
      expect(() => loadConfig({ ...PROD, MEDIA_PROVIDER: 'fake' })).toThrow(/MEDIA_PROVIDER/);
      expect(() => loadConfig({ ...PROD, AI_PROVIDER: 'fake' })).toThrow(/AI_PROVIDER/);
    });

    it('requires a Worker-only media token secret of at least 32 characters', () => {
      const without: Record<string, string> = { ...PROD };
      delete without['MEDIA_TOKEN_SECRET'];
      expect(() => loadConfig(without)).toThrow(/MEDIA_TOKEN_SECRET/);
      expect(() => loadConfig({ ...PROD, MEDIA_TOKEN_SECRET: 'short' })).toThrow(
        /MEDIA_TOKEN_SECRET/,
      );
    });

    it('refuses the dev outbox mailer, which would expose sign-in codes', () => {
      expect(() => loadConfig({ ...PROD, MAILER: 'dev-outbox' })).toThrow(/MAILER/);
    });
  });
});

describe('loadConfig: AUTH_PROVIDER', () => {
  const ACCESS = {
    AUTH_PROVIDER: 'cloudflare-access',
    ACCESS_TEAM_DOMAIN: 'Acme.CloudflareAccess.com',
    ACCESS_AUD_STAFF: 'a'.repeat(64),
    ACCESS_AUD_VIEWER: 'b'.repeat(64),
  };

  it('reads the Access team and both audiences', () => {
    expect(loadConfig({ ...VALID, ...ACCESS }).auth).toEqual({
      provider: 'cloudflare-access',
      teamDomain: 'acme.cloudflareaccess.com',
      audStaff: 'a'.repeat(64),
      audViewer: 'b'.repeat(64),
    });
  });

  it('names every missing ACCESS_* variable when cloudflare-access is chosen', () => {
    expect(() => loadConfig({ ...VALID, AUTH_PROVIDER: 'cloudflare-access' })).toThrow(
      /ACCESS_TEAM_DOMAIN: is required.*ACCESS_AUD_STAFF: is required.*ACCESS_AUD_VIEWER: is required/,
    );
  });

  it('rejects an unknown provider and a malformed team domain', () => {
    expect(() => loadConfig({ ...VALID, AUTH_PROVIDER: 'magic' })).toThrow(/AUTH_PROVIDER/);
    expect(() =>
      loadConfig({ ...VALID, ...ACCESS, ACCESS_TEAM_DOMAIN: 'https://acme.cloudflareaccess.com/' }),
    ).toThrow(/ACCESS_TEAM_DOMAIN/);
  });
});

describe('loadConfig: DECISION_PROVIDER', () => {
  const PROD = {
    ...VALID,
    ENVIRONMENT: 'production',
    APP_ORIGIN: 'https://vision.mantu.example',
    MAILER: 'cloudflare',
    AI_PROVIDER: 'workers-ai',
    MEDIA_PROVIDER: 'container',
  };

  it('defaults to workers-ai when AI_PROVIDER=workers-ai and fake when AI_PROVIDER=fake', () => {
    expect(loadConfig(PROD).decision).toEqual({ provider: 'workers-ai' });
    expect(loadConfig(VALID).decision).toEqual({ provider: 'fake' });
    expect(loadConfig({ ...PROD, DECISION_PROVIDER: 'off' }).decision).toEqual({ provider: 'off' });
  });

  it('accepts a fine-tuned Kev endpoint and requires endpoint + https + api key in production', () => {
    const kevProd = loadConfig({
      ...PROD,
      DECISION_PROVIDER: 'kev',
      DECISION_ENDPOINT: 'https://mantu--kev-serve.modal.run',
      DECISION_API_KEY: 'k'.repeat(24),
      DECISION_MODEL: 'kev-4b-v1',
    });
    expect(kevProd.decision).toEqual({
      provider: 'kev',
      endpoint: 'https://mantu--kev-serve.modal.run',
      apiKey: 'k'.repeat(24),
      model: 'kev-4b-v1',
    });

    expect(() => loadConfig({ ...VALID, DECISION_PROVIDER: 'kev' })).toThrow(/DECISION_ENDPOINT/);
    expect(() => loadConfig({ ...PROD, DECISION_PROVIDER: 'fake' })).toThrow(/DECISION_PROVIDER/);
    expect(() =>
      loadConfig({
        ...PROD,
        DECISION_PROVIDER: 'kev',
        DECISION_ENDPOINT: 'http://mantu--kev-serve.modal.run',
        DECISION_API_KEY: 'k'.repeat(24),
      }),
    ).toThrow(/DECISION_ENDPOINT/);
    expect(() =>
      loadConfig({
        ...PROD,
        DECISION_PROVIDER: 'kev',
        DECISION_ENDPOINT: 'https://mantu--kev-serve.modal.run',
      }),
    ).toThrow(/DECISION_API_KEY/);
  });

  it('defaults EXTRACTION_PROVIDER alongside AI_PROVIDER and refuses fake in production', () => {
    expect(loadConfig(PROD).extractionProvider).toBe('workers-ai');
    expect(loadConfig(VALID).extractionProvider).toBe('fake');
    expect(loadConfig({ ...PROD, EXTRACTION_PROVIDER: 'off' }).extractionProvider).toBe('off');
    expect(() => loadConfig({ ...PROD, EXTRACTION_PROVIDER: 'fake' })).toThrow(
      /EXTRACTION_PROVIDER/,
    );
  });
});
