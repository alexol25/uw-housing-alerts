import { describe, expect, it } from 'vitest';
import {
  parseCloudflareFromAddress,
  sanitizeCloudflareHeaders,
  sendAndLogEmail,
} from '../src/worker/email/provider';
import {
  type CloudflareEmailMessageBuilder,
  type Env,
  resolveEmailProviderMode,
} from '../src/worker/env';
import { isUrlAllowed } from '../src/worker/security/safeFetch';
import { createTestD1 } from './helpers/sqliteD1';

describe('EmailProvider & Brevo Transactional Email Support', () => {
  it('enforces EMAIL_PROVIDER="auto" precedence: brevo > resend > cloudflare > outbox_only', () => {
    const base = { DB: {} as D1Database } as Env;
    const cfBinding = { send: async () => {} };

    expect(resolveEmailProviderMode({ ...base, EMAIL_PROVIDER: 'auto' })).toBe('outbox_only');
    expect(
      resolveEmailProviderMode({ ...base, EMAIL_PROVIDER: 'auto', EMAIL: cfBinding }),
    ).toBe('cloudflare');
    expect(
      resolveEmailProviderMode({
        ...base,
        EMAIL_PROVIDER: 'auto',
        RESEND_API_KEY: 're_test',
        EMAIL: cfBinding,
      }),
    ).toBe('resend');
    expect(
      resolveEmailProviderMode({
        ...base,
        EMAIL_PROVIDER: 'auto',
        BREVO_API_KEY: 'xkeysib-test',
        RESEND_API_KEY: 're_test',
        EMAIL: cfBinding,
      }),
    ).toBe('brevo');

    // Explicit provider selection
    expect(
      resolveEmailProviderMode({
        ...base,
        EMAIL_PROVIDER: 'brevo',
        BREVO_API_KEY: 'xkeysib-test',
      }),
    ).toBe('brevo');
    expect(
      resolveEmailProviderMode({
        ...base,
        EMAIL_PROVIDER: 'outbox_only',
        BREVO_API_KEY: 'xkeysib-test',
      }),
    ).toBe('outbox_only');
  });

  it('allowlists api.brevo.com for email fetches', () => {
    expect(isUrlAllowed('https://api.brevo.com/v3/smtp/email', 'email')).toBe(true);
    expect(isUrlAllowed('http://api.brevo.com/v3/smtp/email', 'email')).toBe(false);
    expect(isUrlAllowed('https://api.brevo.com/v3/smtp/email', 'scrape')).toBe(false);
  });

  it('sends Brevo JSON payload with api-key header and archives messageId to D1 email_outbox_log', async () => {
    const { db } = createTestD1();
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = typeof input === 'string' ? input : input.toString();
      const hdrs = new Headers(init?.headers);
      capturedHeaders = Object.fromEntries(hdrs.entries());
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({ messageId: '<20261129.brevo@smtp-relay.mailin.fr>' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const env: Env = {
      DB: db,
      EMAIL_PROVIDER: 'auto',
      BREVO_API_KEY: 'xkeysib-live-test-key',
      BREVO_SENDER_EMAIL: 'verified.sender@gmail.com',
      BREVO_SENDER_NAME: 'UW Housing Alerts',
    };

    const result = await sendAndLogEmail(
      env,
      {
        userId: null,
        recipientEmail: 'dogfood.tester@uw.edu',
        emailType: 'daily_digest',
        subject: '[UW Housing] 3 new matches near UW Red Square',
        htmlBody: '<p>Hello UW</p>',
        textBody: 'Hello UW',
        headers: {
          'List-Unsubscribe': '<https://uw-housing.test/api/unsubscribe?token=abc>',
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        matchCount: 3,
        heldBackCount: 5,
      },
      { fetchImpl: mockFetch },
    );

    expect(capturedUrl).toBe('https://api.brevo.com/v3/smtp/email');
    expect(capturedHeaders['api-key']).toBe('xkeysib-live-test-key');
    expect(capturedHeaders['content-type']).toBe('application/json');
    expect(capturedHeaders['accept']).toBe('application/json');
    expect(capturedBody).toEqual({
      sender: { name: 'UW Housing Alerts', email: 'verified.sender@gmail.com' },
      to: [{ email: 'dogfood.tester@uw.edu' }],
      subject: '[UW Housing] 3 new matches near UW Red Square',
      htmlContent: '<p>Hello UW</p>',
      textContent: 'Hello UW',
      headers: {
        'List-Unsubscribe': '<https://uw-housing.test/api/unsubscribe?token=abc>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    });

    expect(result.deliveryMode).toBe('brevo');
    expect(result.deliveryStatus).toBe('sent');
    expect(result.providerMessageId).toBe('<20261129.brevo@smtp-relay.mailin.fr>');
    expect(result.errorMsg).toBeNull();

    // Verify D1 email_outbox_log row persisted cleanly with delivery_mode = 'brevo'
    const row = await db
      .prepare('SELECT delivery_mode, delivery_status, provider_message_id FROM email_outbox_log WHERE id = ?')
      .bind(result.outboxId)
      .first<{ delivery_mode: string; delivery_status: string; provider_message_id: string }>();
    expect(row).toEqual({
      delivery_mode: 'brevo',
      delivery_status: 'sent',
      provider_message_id: '<20261129.brevo@smtp-relay.mailin.fr>',
    });
  });

  it('fails cleanly with actionable error when BREVO_SENDER_EMAIL is missing (ignoring onboarding@resend.dev)', async () => {
    const { db } = createTestD1();
    let fetchCalled = false;
    const mockFetch: typeof fetch = async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    };

    const env: Env = {
      DB: db,
      EMAIL_PROVIDER: 'auto',
      BREVO_API_KEY: 'xkeysib-live-test-key',
      FROM_EMAIL: 'UW Housing Alert <onboarding@resend.dev>',
    };

    const result = await sendAndLogEmail(
      env,
      {
        userId: null,
        recipientEmail: 'dogfood.tester@uw.edu',
        emailType: 'magic_link',
        subject: 'Sign in',
        htmlBody: '<p>Sign in</p>',
        textBody: 'Sign in',
        headers: {},
      },
      { fetchImpl: mockFetch },
    );

    expect(fetchCalled).toBe(false);
    expect(result.deliveryMode).toBe('brevo');
    expect(result.deliveryStatus).toBe('failed');
    expect(result.errorMsg).toBe(
      'Missing BREVO_SENDER_EMAIL secret (must match a verified Brevo sender)',
    );

    // Still archived to D1 outbox log with the actionable error
    const row = await db
      .prepare('SELECT delivery_mode, delivery_status, error_msg FROM email_outbox_log WHERE id = ?')
      .bind(result.outboxId)
      .first<{ delivery_mode: string; delivery_status: string; error_msg: string }>();
    expect(row?.delivery_mode).toBe('brevo');
    expect(row?.delivery_status).toBe('failed');
    expect(row?.error_msg).toBe(
      'Missing BREVO_SENDER_EMAIL secret (must match a verified Brevo sender)',
    );
  });

  it('falls back to non-resend EMAIL_FROM when BREVO_SENDER_EMAIL is unset', async () => {
    const { db } = createTestD1();
    let capturedSender: unknown = null;
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { sender?: unknown };
      capturedSender = body.sender;
      return new Response(JSON.stringify({ messageId: 'msg_123' }), { status: 201 });
    };

    const env: Env = {
      DB: db,
      EMAIL_PROVIDER: 'brevo',
      BREVO_API_KEY: 'xkeysib-live-test-key',
      EMAIL_FROM: 'UW Alerts <alerts@myverifieddomain.org>',
    };

    const result = await sendAndLogEmail(
      env,
      {
        userId: null,
        recipientEmail: 'tester@uw.edu',
        emailType: 'magic_link',
        subject: 'Sign in',
        htmlBody: '<p>Sign in</p>',
        textBody: 'Sign in',
        headers: {},
      },
      { fetchImpl: mockFetch },
    );

    expect(result.deliveryStatus).toBe('sent');
    expect(capturedSender).toEqual({
      name: 'UW Housing Alerts',
      email: 'alerts@myverifieddomain.org',
    });
  });
});

describe('Cloudflare Email Service (send_email binding)', () => {
  it('selects explicit EMAIL_PROVIDER="cloudflare" even when BREVO_API_KEY is present (zero-downtime rollback)', () => {
    const base = { DB: {} as D1Database } as Env;
    const cfBinding = { send: async () => ({ messageId: 'cf-msg-1' }) };

    expect(
      resolveEmailProviderMode({
        ...base,
        EMAIL_PROVIDER: 'cloudflare',
        BREVO_API_KEY: 'xkeysib-rollback-ready',
        RESEND_API_KEY: 're_rollback',
        EMAIL: cfBinding,
      }),
    ).toBe('cloudflare');

    // Without EMAIL binding, fails safely back to outbox_only
    expect(
      resolveEmailProviderMode({
        ...base,
        EMAIL_PROVIDER: 'cloudflare',
        BREVO_API_KEY: 'xkeysib-rollback-ready',
      }),
    ).toBe('outbox_only');
  });

  it('parses FROM_EMAIL into structured { email, name } or bare email and defaults safely to alerts@uw-housing.org', () => {
    const base = { DB: {} as D1Database } as Env;

    expect(
      parseCloudflareFromAddress({
        ...base,
        FROM_EMAIL: 'UW Housing Alerts <alerts@uw-housing.org>',
      }),
    ).toEqual({ email: 'alerts@uw-housing.org', name: 'UW Housing Alerts' });

    expect(
      parseCloudflareFromAddress({
        ...base,
        FROM_EMAIL: 'alerts@uw-housing.org',
      }),
    ).toBe('alerts@uw-housing.org');

    // Ignores onboarding@resend.dev & example.com, defaulting to uw-housing.org
    expect(
      parseCloudflareFromAddress({
        ...base,
        FROM_EMAIL: 'UW Housing Alert <onboarding@resend.dev>',
      }),
    ).toEqual({ email: 'alerts@uw-housing.org', name: 'UW Housing Alerts' });

    expect(
      parseCloudflareFromAddress({
        ...base,
        FROM_EMAIL: 'alerts@example.com',
      }),
    ).toEqual({ email: 'alerts@uw-housing.org', name: 'UW Housing Alerts' });

    expect(parseCloudflareFromAddress(base)).toEqual({
      email: 'alerts@uw-housing.org',
      name: 'UW Housing Alerts',
    });
  });

  it('preserves https:// RFC 8058 headers and X-* headers while stripping http:// unsubscribe URIs', () => {
    // Valid https:// + mailto: + One-Click + X-* header preserved; arbitrary header dropped
    expect(
      sanitizeCloudflareHeaders({
        'List-Unsubscribe':
          '<https://uw-housing.org/api/unsubscribe?token=abc>, <mailto:unsub@uw-housing.org>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        'X-UW-Batch': '1',
        'Return-Path': 'bounce@evil.test',
      }),
    ).toEqual({
      'List-Unsubscribe':
        '<https://uw-housing.org/api/unsubscribe?token=abc>, <mailto:unsub@uw-housing.org>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      'X-UW-Batch': '1',
    });

    // http:// List-Unsubscribe is stripped (prevents E_HEADER_VALUE_INVALID) AND drops List-Unsubscribe-Post
    expect(
      sanitizeCloudflareHeaders({
        'List-Unsubscribe': '<http://127.0.0.1:8787/api/unsubscribe?token=abc>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      }),
    ).toBeUndefined();

    // Empty headers object -> undefined (omitted from payload)
    expect(sanitizeCloudflareHeaders({})).toBeUndefined();
  });

  it('sends via env.EMAIL.send(), captures real messageId, and logs to D1 email_outbox_log', async () => {
    const { db } = createTestD1();
    let capturedPayload: CloudflareEmailMessageBuilder | null = null;

    const env: Env = {
      DB: db,
      EMAIL_PROVIDER: 'cloudflare',
      BREVO_API_KEY: 'xkeysib-kept-for-rollback',
      FROM_EMAIL: 'UW Housing Alerts <alerts@uw-housing.org>',
      EMAIL: {
        async send(message) {
          capturedPayload = message;
          return { messageId: 'cf-live-msg-998877' };
        },
      },
    };

    const result = await sendAndLogEmail(env, {
      userId: null,
      recipientEmail: 'student@uw.edu',
      emailType: 'daily_digest',
      subject: '[UW Housing] 3 new matches near UW Red Square',
      htmlBody: '<p>Matches</p>',
      textBody: 'Matches',
      headers: {
        'List-Unsubscribe': '<https://uw-housing.org/api/unsubscribe?token=tok1>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      matchCount: 3,
      heldBackCount: 4,
    });

    expect(capturedPayload).toEqual({
      from: { email: 'alerts@uw-housing.org', name: 'UW Housing Alerts' },
      to: 'student@uw.edu',
      subject: '[UW Housing] 3 new matches near UW Red Square',
      html: '<p>Matches</p>',
      text: 'Matches',
      headers: {
        'List-Unsubscribe': '<https://uw-housing.org/api/unsubscribe?token=tok1>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    });

    expect(result.deliveryMode).toBe('cloudflare');
    expect(result.deliveryStatus).toBe('sent');
    expect(result.providerMessageId).toBe('cf-live-msg-998877');
    expect(result.errorMsg).toBeNull();

    const row = await db
      .prepare(
        'SELECT delivery_mode, delivery_status, provider_message_id, error_msg FROM email_outbox_log WHERE id = ?',
      )
      .bind(result.outboxId)
      .first<{
        delivery_mode: string;
        delivery_status: string;
        provider_message_id: string | null;
        error_msg: string | null;
      }>();
    expect(row).toEqual({
      delivery_mode: 'cloudflare',
      delivery_status: 'sent',
      provider_message_id: 'cf-live-msg-998877',
      error_msg: null,
    });
  });

  it('preserves structured Cloudflare error .code in email_outbox_log.error_msg on send failure', async () => {
    const { db } = createTestD1();
    const env: Env = {
      DB: db,
      EMAIL_PROVIDER: 'cloudflare',
      FROM_EMAIL: 'UW Housing Alerts <alerts@uw-housing.org>',
      EMAIL: {
        async send() {
          const err = new Error('Sender domain uw-housing.org is not onboarded') as Error & {
            code?: string;
          };
          err.code = 'E_SENDER_DOMAIN_NOT_CONFIGURED';
          throw err;
        },
      },
    };

    const result = await sendAndLogEmail(env, {
      userId: null,
      recipientEmail: 'student@uw.edu',
      emailType: 'magic_link',
      subject: 'Sign in',
      htmlBody: '<p>Sign in</p>',
      textBody: 'Sign in',
      headers: {},
    });

    expect(result.deliveryMode).toBe('cloudflare');
    expect(result.deliveryStatus).toBe('failed');
    expect(result.providerMessageId).toBeNull();
    expect(result.errorMsg).toBe(
      '[E_SENDER_DOMAIN_NOT_CONFIGURED] Sender domain uw-housing.org is not onboarded',
    );

    const row = await db
      .prepare('SELECT delivery_mode, delivery_status, error_msg FROM email_outbox_log WHERE id = ?')
      .bind(result.outboxId)
      .first<{ delivery_mode: string; delivery_status: string; error_msg: string }>();
    expect(row).toEqual({
      delivery_mode: 'cloudflare',
      delivery_status: 'failed',
      error_msg: '[E_SENDER_DOMAIN_NOT_CONFIGURED] Sender domain uw-housing.org is not onboarded',
    });
  });
});
