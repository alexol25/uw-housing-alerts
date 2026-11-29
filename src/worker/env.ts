import type { EmailProviderMode } from '../shared/types';

export interface ScrapeQueueMessage {
  sourceId: string;
  triggeredBy: 'cron' | 'manual';
  requestedAt: string;
}

export interface Env {
  DB: D1Database;
  SCRAPE_QUEUE?: Queue<ScrapeQueueMessage>;
  ASSETS?: Fetcher;

  // Vars (non-secret configuration in wrangler.jsonc)
  APP_NAME?: string;
  APP_URL?: string;
  EMAIL_PROVIDER?: EmailProviderMode | 'auto';
  ENABLE_TEST_CONTROLS?: string;
  FROM_EMAIL?: string;
  EMAIL_FROM?: string;
  BREVO_SENDER_NAME?: string;
  ENVIRONMENT?: string;

  // Secrets (configured via `wrangler secret put` or `.dev.vars` locally — NEVER hardcoded)
  APP_SECRET?: string;
  BREVO_API_KEY?: string;
  BREVO_SENDER_EMAIL?: string;
  RESEND_API_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;

  // Optional V1 Cloudflare Email Sending binding (disabled until custom domain is added)
  EMAIL?: {
    send(message: unknown): Promise<void>;
  };
}

let ephemeralSecretCache: string | null = null;

/**
 * Resolves the application HMAC secret safely.
 * Fails closed in production if APP_SECRET is missing.
 * In local dev/test environments, falls back to an ephemeral cryptographically random secret
 * (never a hardcoded literal) and logs a warning.
 */
export function resolveAppSecret(env: Env): string {
  if (env.APP_SECRET && env.APP_SECRET.length >= 16) {
    return env.APP_SECRET;
  }

  const isProd = env.ENVIRONMENT === 'production';
  if (isProd) {
    throw new Error('APP_SECRET is required in production');
  }

  if (!ephemeralSecretCache) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    ephemeralSecretCache = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    console.warn(
      '[security] APP_SECRET not set; generated ephemeral per-isolate secret. Configure via `wrangler secret put APP_SECRET` for persistence across isolates.',
    );
  }
  return ephemeralSecretCache;
}

export function resolveEmailProviderMode(env: Env): EmailProviderMode {
  const configured = env.EMAIL_PROVIDER ?? 'auto';
  const hasBrevo = Boolean(env.BREVO_API_KEY && env.BREVO_API_KEY.trim().length > 0);
  const hasResend = Boolean(env.RESEND_API_KEY && env.RESEND_API_KEY.trim().length > 0);

  if (configured === 'outbox_only') {
    return 'outbox_only';
  }
  if (configured === 'brevo') {
    return hasBrevo ? 'brevo' : 'outbox_only';
  }
  if (configured === 'resend') {
    return hasResend ? 'resend' : 'outbox_only';
  }
  if (configured === 'cloudflare') {
    return env.EMAIL ? 'cloudflare' : 'outbox_only';
  }
  // 'auto' precedence: brevo > resend > cloudflare > outbox_only
  if (hasBrevo) return 'brevo';
  if (hasResend) return 'resend';
  if (env.EMAIL) return 'cloudflare';
  return 'outbox_only';
}

export function isTestControlsEnabled(env: Env): boolean {
  return env.ENABLE_TEST_CONTROLS !== 'false';
}
