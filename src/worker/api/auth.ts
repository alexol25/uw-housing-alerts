import { Hono } from 'hono';
import { setCookie } from 'hono/cookie';
import { magicLinkRequestSchema } from '../../shared/schemas';
import type { UserRecord } from '../../shared/types';
import { generateId, generateRandomToken, sha256Hex } from '../crypto';
import {
  type Env,
  isMapTilesConfigured,
  isTestAlertsAllowed,
  isTestControlsEnabled,
  resolveEmailProviderMode,
} from '../env';
import { sendAndLogEmail } from '../email/provider';
import { renderMagicLinkEmail } from '../email/template';
import { createRateLimiter } from '../security/rateLimit';
import {
  type AppVariables,
  CSRF_COOKIE,
  SESSION_TTL_SECONDS,
  clearAuthCookies,
  createSessionForUser,
  ensureUserCriteria,
  getBaseUrl,
  isHttpsRequest,
  requireAuth,
  requireCsrf,
  resolveMutedBuildings,
  setAuthCookies,
} from './session';

const MAGIC_LINK_TTL_MINUTES = 15;

export function createAuthRoutes() {
  const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

  const magicLinkRateLimit = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 10,
    keyPrefix: 'auth_magic',
  });

  // POST /api/auth/magic-link — Request passwordless sign-in / verification link
  app.post('/magic-link', magicLinkRateLimit, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body' }, 400);
    }

    const parsed = magicLinkRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid email' },
        400,
      );
    }

    const { email, turnstileToken } = parsed.data;

    // Optional Cloudflare Turnstile verification (enforced when TURNSTILE_SECRET_KEY is set)
    if (c.env.TURNSTILE_SECRET_KEY) {
      if (!turnstileToken) {
        return c.json({ error: 'Verification challenge required' }, 400);
      }
      const verifyRes = await fetch(
        'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            secret: c.env.TURNSTILE_SECRET_KEY,
            response: turnstileToken,
          }),
        },
      );
      const outcome = (await verifyRes.json()) as { success?: boolean };
      if (!outcome.success) {
        return c.json({ error: 'Bot verification failed' }, 403);
      }
    }

    const rawToken = generateRandomToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const expiresAt = new Date(
      Date.now() + MAGIC_LINK_TTL_MINUTES * 60_000,
    ).toISOString();

    await c.env.DB.prepare(
      'INSERT INTO auth_tokens (token_hash, email, expires_at) VALUES (?, ?, ?)',
    )
      .bind(tokenHash, email, expiresAt)
      .run();

    const baseUrl = getBaseUrl(c);
    const verifyUrl = `${baseUrl}/api/auth/verify?token=${encodeURIComponent(rawToken)}`;

    // Link outbox entry to existing user if present
    const existingUser = await c.env.DB.prepare(
      'SELECT id FROM users WHERE email = ?',
    )
      .bind(email)
      .first<{ id: string }>();

    const rendered = renderMagicLinkEmail({
      appName: c.env.APP_NAME || 'UW Seattle Housing Alert',
      verifyUrl,
      expiresMinutes: MAGIC_LINK_TTL_MINUTES,
    });

    const emailRes = await sendAndLogEmail(c.env, {
      userId: existingUser?.id ?? null,
      recipientEmail: email,
      emailType: 'magic_link',
      subject: rendered.subject,
      htmlBody: rendered.html,
      textBody: rendered.text,
      headers: rendered.headers,
    });

    const emailMode = resolveEmailProviderMode(c.env);
    const exposeDevLink =
      emailMode === 'outbox_only' && isTestControlsEnabled(c.env);

    return c.json({
      ok: true,
      message:
        emailMode === 'outbox_only'
          ? 'Sign-in link generated in Outbox Preview mode (no external email configured).'
          : 'Check your email for your sign-in link (valid for 15 minutes).',
      deliveryMode: emailRes.deliveryMode,
      deliveryStatus: emailRes.deliveryStatus,
      outboxId: emailRes.outboxId,
      // Only surfaced in internal beta outbox_only mode so testers aren't locked out without Resend
      ...(exposeDevLink ? { devVerifyUrl: verifyUrl } : {}),
    });
  });

  // GET /api/auth/verify?token=... — Single-use magic link consumption
  app.get('/verify', async (c) => {
    const rawToken = c.req.query('token');
    const wantsJson =
      c.req.query('format') === 'json' ||
      (c.req.header('Accept') ?? '').includes('application/json');

    if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
      return c.json({ error: 'Invalid or missing verification token' }, 400);
    }

    const tokenHash = await sha256Hex(rawToken);
    const nowIso = new Date().toISOString();

    const tokenRow = await c.env.DB.prepare(
      'SELECT token_hash, email, expires_at, consumed_at FROM auth_tokens WHERE token_hash = ?',
    )
      .bind(tokenHash)
      .first<{
        token_hash: string;
        email: string;
        expires_at: string;
        consumed_at: string | null;
      }>();

    if (!tokenRow || tokenRow.consumed_at || tokenRow.expires_at < nowIso) {
      return c.json(
        { error: 'This sign-in link has expired or was already used.' },
        400,
      );
    }

    // Consume atomically (single-use guard)
    const consumeRes = await c.env.DB.prepare(
      `UPDATE auth_tokens SET consumed_at = ? WHERE token_hash = ? AND consumed_at IS NULL`,
    )
      .bind(nowIso, tokenHash)
      .run();

    if ((consumeRes.meta?.changes ?? 0) === 0) {
      return c.json({ error: 'This sign-in link was already used.' }, 400);
    }

    // Upsert user account
    let user = await c.env.DB.prepare('SELECT * FROM users WHERE email = ?')
      .bind(tokenRow.email)
      .first<UserRecord>();

    if (!user) {
      const userId = generateId('usr');
      const unsubHash = await sha256Hex(generateRandomToken(32));
      const initialStaged = isTestAlertsAllowed(c.env, tokenRow.email) ? 1 : 0;
      await c.env.DB.prepare(
        `INSERT INTO users (
          id, email, email_verified_at, status, digest_hour_pt,
          staged_testing_enabled, staged_batch_size, staged_baseline_at,
          unsubscribe_token_hash, created_at, updated_at
        ) VALUES (?, ?, ?, 'active', 8, ?, 3, NULL, ?, ?, ?)`,
      )
        .bind(userId, tokenRow.email, nowIso, initialStaged, unsubHash, nowIso, nowIso)
        .run();

      // Backfill user_id on earlier magic_link outbox log for this email
      await c.env.DB.prepare(
        `UPDATE email_outbox_log SET user_id = ? WHERE recipient_email = ? AND user_id IS NULL`,
      )
        .bind(userId, tokenRow.email)
        .run();

      user = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?')
        .bind(userId)
        .first<UserRecord>();
    } else {
      await c.env.DB.prepare(
        `UPDATE users
         SET email_verified_at = COALESCE(email_verified_at, ?),
             status = CASE WHEN status IN ('pending_verify', 'unsubscribed') THEN 'active' ELSE status END,
             updated_at = ?
         WHERE id = ?`,
      )
        .bind(nowIso, nowIso, user.id)
        .run();

      user = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?')
        .bind(user.id)
        .first<UserRecord>();
    }

    if (!user) {
      return c.json({ error: 'Failed to load user account' }, 500);
    }

    const criteria = await ensureUserCriteria(c.env.DB, user.id);
    const { rawSessionToken, csrfToken } = await createSessionForUser(
      c.env.DB,
      user.id,
    );
    setAuthCookies(c, rawSessionToken, csrfToken);

    if (wantsJson) {
      const mutedBuildings = await resolveMutedBuildings(
        c.env.DB,
        criteria.muted_building_ids,
      );
      return c.json({
        ok: true,
        user: {
          id: user.id,
          email: user.email,
          status: user.status,
          unsubscribed: user.status === 'unsubscribed',
          paused: user.status === 'paused',
          staged_testing_enabled: user.staged_testing_enabled === 1,
          staged_batch_size: user.staged_batch_size,
          staged_baseline_at: user.staged_baseline_at,
        },
        criteria,
        mutedBuildings,
        csrfToken,
      });
    }

    return c.redirect('/?verified=1', 302);
  });

  // POST /api/auth/logout — Invalidates all sessions for the user
  app.post('/logout', requireAuth, requireCsrf, async (c) => {
    const user = c.get('user')!;
    await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?')
      .bind(user.id)
      .run();
    clearAuthCookies(c);
    return c.json({ ok: true });
  });

  return app;
}

export function registerMeRoute(
  app: Hono<{ Bindings: Env; Variables: AppVariables }>,
): void {
  // GET /api/me
  app.get('/api/me', async (c) => {
    const user = c.get('user');
    const config = {
      appName: c.env.APP_NAME || 'UW Seattle Housing Alert',
      emailProviderMode: resolveEmailProviderMode(c.env),
      testControlsEnabled: isTestAlertsAllowed(c.env, user?.email),
      mapTilesConfigured: isMapTilesConfigured(c.env),
    };

    if (!user) {
      return c.json({
        authenticated: false,
        user: null,
        criteria: null,
        mutedBuildings: [],
        csrfToken: null,
        config,
      });
    }

    let csrfToken = c.get('csrfToken');
    if (!csrfToken) {
      csrfToken = generateRandomToken(24);
      setCookie(c, CSRF_COOKIE, csrfToken, {
        httpOnly: false,
        secure: isHttpsRequest(c),
        sameSite: 'Lax',
        path: '/',
        maxAge: SESSION_TTL_SECONDS,
      });
    }

    const criteria = await ensureUserCriteria(c.env.DB, user.id);
    const mutedBuildings = await resolveMutedBuildings(
      c.env.DB,
      criteria.muted_building_ids,
    );
    return c.json({
      authenticated: true,
      user: {
        id: user.id,
        email: user.email,
        status: user.status,
        unsubscribed: user.status === 'unsubscribed',
        paused: user.status === 'paused',
        digest_hour_pt: user.digest_hour_pt,
        staged_testing_enabled: user.staged_testing_enabled === 1,
        staged_batch_size: user.staged_batch_size,
        staged_baseline_at: user.staged_baseline_at,
      },
      criteria,
      mutedBuildings,
      csrfToken,
      config,
    });
  });
}
