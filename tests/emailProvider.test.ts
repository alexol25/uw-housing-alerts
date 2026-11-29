import { describe, expect, it } from 'vitest';
import { sendAndLogEmail } from '../src/worker/email/provider';
import { type Env, resolveEmailProviderMode } from '../src/worker/env';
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
