import type { Context, Hono } from 'hono';
import { muteBuildingSchema, unmuteBuildingSchema } from '../../shared/schemas';
import { constantTimeEqual, escapeHtml, verifyActionToken } from '../crypto';
import { type Env, resolveAppSecret } from '../env';
import { computeCriteriaPreview } from '../pipeline/digestRunner';
import {
  type AppVariables,
  clearAuthCookies,
  ensureUserCriteria,
  requireAuth,
  requireCsrf,
  resolveMutedBuildings,
} from './session';
import type { UserRecord } from '../../shared/types';

function serializeAccountUser(user: UserRecord, statusOverride?: UserRecord['status']) {
  const status = statusOverride ?? user.status;
  return {
    id: user.id,
    email: user.email,
    status,
    unsubscribed: status === 'unsubscribed',
    paused: status === 'paused',
    digest_hour_pt: user.digest_hour_pt,
    staged_testing_enabled: user.staged_testing_enabled === 1,
    staged_batch_size: user.staged_batch_size,
    staged_baseline_at: user.staged_baseline_at,
  };
}

function renderConfirmHtml(params: {
  title: string;
  description: string;
  actionPath: string;
  token: string;
  buttonLabel: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(params.title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 32px 16px; }
    .card { max-width: 460px; margin: 40px auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 28px; box-shadow: 0 1px 3px rgba(0,0,0,0.06); }
    h1 { margin: 0 0 10px; font-size: 20px; color: #4b2e83; }
    p { margin: 0 0 20px; font-size: 14px; line-height: 1.5; color: #334155; }
    button { background: #4b2e83; color: #fff; border: none; padding: 10px 18px; border-radius: 8px; font-weight: 600; font-size: 14px; cursor: pointer; }
    a { display: inline-block; margin-left: 12px; color: #64748b; font-size: 13px; text-decoration: none; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(params.title)}</h1>
    <p>${escapeHtml(params.description)}</p>
    <form method="POST" action="${escapeHtml(params.actionPath)}">
      <input type="hidden" name="token" value="${escapeHtml(params.token)}">
      <button type="submit">${escapeHtml(params.buttonLabel)}</button>
      <a href="/">Back to app</a>
    </form>
  </div>
</body>
</html>`;
}

function renderDoneHtml(title: string, description: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 32px 16px; }
    .card { max-width: 460px; margin: 40px auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 28px; }
    h1 { margin: 0 0 10px; font-size: 20px; color: #15803d; }
    p { margin: 0 0 20px; font-size: 14px; line-height: 1.5; color: #334155; }
    a { color: #4b2e83; font-weight: 600; text-decoration: none; font-size: 14px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(description)}</p>
    <a href="/">Return to UW Seattle Housing Alert</a>
  </div>
</body>
</html>`;
}

async function extractTokenFromRequest(c: Context): Promise<string | null> {
  const queryTok = c.req.query('token');
  if (queryTok) return queryTok;

  const contentType = c.req.header('Content-Type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      const body = (await c.req.json()) as { token?: unknown };
      if (typeof body.token === 'string') return body.token;
    } catch {
      return null;
    }
  } else if (contentType.includes('application/x-www-form-urlencoded')) {
    try {
      const form = await c.req.parseBody();
      if (typeof form.token === 'string') return form.token;
    } catch {
      return null;
    }
  }
  return null;
}

export function registerUnsubscribeRoutes(
  app: Hono<{ Bindings: Env; Variables: AppVariables }>,
): void {
  // GET /api/unsubscribe — Renders confirmation button (protects against mail-scanner prefetch)
  app.get('/api/unsubscribe', async (c) => {
    const token = c.req.query('token');
    if (!token) return c.json({ error: 'Missing token' }, 400);

    const payload = await verifyActionToken(
      token,
      resolveAppSecret(c.env),
      'unsubscribe',
    );
    if (!payload) {
      return c.json({ error: 'Invalid or expired unsubscribe token' }, 400);
    }

    c.header(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none';",
    );
    return c.html(
      renderConfirmHtml({
        title: 'Confirm Unsubscribe',
        description:
          'Stop receiving daily UW Seattle housing alert emails. You can re-enable alerts any time by signing back in.',
        actionPath: '/api/unsubscribe',
        token,
        buttonLabel: 'Unsubscribe Me',
      }),
    );
  });

  // POST /api/unsubscribe — RFC 8058 One-Click Unsubscribe & confirmation POST handler
  app.post('/api/unsubscribe', async (c) => {
    const token = await extractTokenFromRequest(c);
    if (!token) return c.json({ error: 'Missing token' }, 400);

    const payload = await verifyActionToken(
      token,
      resolveAppSecret(c.env),
      'unsubscribe',
    );
    if (!payload) {
      return c.json({ error: 'Invalid or expired unsubscribe token' }, 400);
    }

    const nowIso = new Date().toISOString();
    await c.env.DB.prepare(
      `UPDATE users SET status = 'unsubscribed', updated_at = ? WHERE id = ?`,
    )
      .bind(nowIso, payload.uid)
      .run();

    // Invalidate sessions when account is deactivated/unsubscribed
    await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?')
      .bind(payload.uid)
      .run();

    if ((c.req.header('Accept') ?? '').includes('text/html')) {
      return c.html(
        renderDoneHtml(
          'Unsubscribed',
          'You have been unsubscribed from UW Seattle Housing Alert emails.',
        ),
      );
    }
    return c.json({ ok: true, status: 'unsubscribed' });
  });

  // GET /api/pause — Confirmation page for pausing alerts
  app.get('/api/pause', async (c) => {
    const token = c.req.query('token');
    if (!token) return c.json({ error: 'Missing token' }, 400);

    const payload = await verifyActionToken(
      token,
      resolveAppSecret(c.env),
      'pause',
    );
    if (!payload) {
      return c.json({ error: 'Invalid or expired pause token' }, 400);
    }

    c.header(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none';",
    );
    return c.html(
      renderConfirmHtml({
        title: 'Pause Housing Alerts',
        description:
          'Temporarily pause your daily 8:00 AM PT UW Seattle housing digest without losing your saved criteria.',
        actionPath: '/api/pause',
        token,
        buttonLabel: 'Pause Alerts',
      }),
    );
  });

  // POST /api/pause — Executes pause (via HMAC token or authenticated session)
  app.post('/api/pause', async (c) => {
    const token = await extractTokenFromRequest(c);
    let targetUserId: string | null = null;
    let nextStatus: 'paused' | 'active' = 'paused';

    if (token) {
      const payload = await verifyActionToken(
        token,
        resolveAppSecret(c.env),
        'pause',
      );
      if (!payload) {
        return c.json({ error: 'Invalid or expired pause token' }, 400);
      }
      targetUserId = payload.uid;
    } else {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Authentication or valid token required' }, 401);
      // Enforce CSRF when using cookie auth
      const csrfCookie = c.req.header('Cookie')?.match(/(?:^|;\s*)uw_csrf=([^;]+)/)?.[1];
      const csrfHeader = c.req.header('X-CSRF-Token');
      if (
        !csrfCookie ||
        !csrfHeader ||
        !(await constantTimeEqual(decodeURIComponent(csrfCookie), csrfHeader))
      ) {
        return c.json({ error: 'Invalid CSRF token' }, 403);
      }
      targetUserId = user.id;
      if (c.req.query('resume') === '1') {
        nextStatus = 'active';
      }
    }

    const nowIso = new Date().toISOString();
    await c.env.DB.prepare(
      'UPDATE users SET status = ?, updated_at = ? WHERE id = ?',
    )
      .bind(nextStatus, nowIso, targetUserId)
      .run();

    if ((c.req.header('Accept') ?? '').includes('text/html') && token) {
      return c.html(
        renderDoneHtml(
          'Alerts Paused',
          'Your daily UW Seattle housing alerts are paused. Sign back in whenever you want to resume.',
        ),
      );
    }
    return c.json({ ok: true, status: nextStatus });
  });

  // GET /api/mute-building — Confirmation page from email link
  app.get('/api/mute-building', async (c) => {
    const token = c.req.query('token');
    if (!token) return c.json({ error: 'Missing token' }, 400);

    const payload = await verifyActionToken(
      token,
      resolveAppSecret(c.env),
      'mute_building',
    );
    if (!payload || !payload.bid) {
      return c.json({ error: 'Invalid or expired mute token' }, 400);
    }

    const bld = await c.env.DB.prepare(
      'SELECT building_name, normalized_address FROM buildings WHERE id = ?',
    )
      .bind(payload.bid)
      .first<{ building_name: string | null; normalized_address: string }>();

    const label = bld?.building_name || bld?.normalized_address || payload.bid;
    c.header(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none';",
    );
    return c.html(
      renderConfirmHtml({
        title: 'Mute This Building?',
        description: `Exclude future alerts from ${label}. You can unmute buildings anytime from your criteria settings.`,
        actionPath: '/api/mute-building',
        token,
        buttonLabel: 'Mute Building',
      }),
    );
  });

  // POST /api/mute-building — Supports signed email token OR authenticated session + CSRF
  app.post('/api/mute-building', async (c) => {
    const token = await extractTokenFromRequest(c);
    let userId: string | null = null;
    let buildingId: string | null = null;

    if (token) {
      const payload = await verifyActionToken(
        token,
        resolveAppSecret(c.env),
        'mute_building',
      );
      if (!payload || !payload.bid) {
        return c.json({ error: 'Invalid or expired mute token' }, 400);
      }
      userId = payload.uid;
      buildingId = payload.bid;
    } else {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Authentication required' }, 401);
      const csrfCookie = c.req.header('Cookie')?.match(/(?:^|;\s*)uw_csrf=([^;]+)/)?.[1];
      const csrfHeader = c.req.header('X-CSRF-Token');
      if (
        !csrfCookie ||
        !csrfHeader ||
        !(await constantTimeEqual(decodeURIComponent(csrfCookie), csrfHeader))
      ) {
        return c.json({ error: 'Invalid CSRF token' }, 403);
      }
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: 'Invalid JSON body' }, 400);
      }
      const parsed = muteBuildingSchema.safeParse(body);
      if (!parsed.success) {
        return c.json({ error: 'Invalid buildingId' }, 400);
      }
      userId = user.id;
      buildingId = parsed.data.buildingId;
    }

    const criteria = await ensureUserCriteria(c.env.DB, userId);
    const updatedMuted = criteria.muted_building_ids.includes(buildingId)
      ? criteria.muted_building_ids
      : [...criteria.muted_building_ids, buildingId];

    await c.env.DB.prepare(
      'UPDATE saved_criteria SET muted_building_ids_json = ?, updated_at = ? WHERE user_id = ?',
    )
      .bind(JSON.stringify(updatedMuted), new Date().toISOString(), userId)
      .run();

    if ((c.req.header('Accept') ?? '').includes('text/html') && token) {
      return c.html(
        renderDoneHtml(
          'Building Muted',
          'You will no longer receive alerts for units at this building.',
        ),
      );
    }
    const mutedBuildings = await resolveMutedBuildings(c.env.DB, updatedMuted);
    return c.json({
      ok: true,
      muted_building_ids: updatedMuted,
      mutedBuildingIds: updatedMuted,
      mutedBuildings,
    });
  });

  // POST /api/unmute-building — Authenticated + CSRF-protected instant 1-click unmute
  app.post('/api/unmute-building', requireAuth, requireCsrf, async (c) => {
    const user = c.get('user')!;
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const parsed = unmuteBuildingSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid buildingId' }, 400);
    }

    const criteria = await ensureUserCriteria(c.env.DB, user.id);
    const updatedMuted = criteria.muted_building_ids.filter(
      (id) => id !== parsed.data.buildingId,
    );

    await c.env.DB.prepare(
      'UPDATE saved_criteria SET muted_building_ids_json = ?, updated_at = ? WHERE user_id = ?',
    )
      .bind(JSON.stringify(updatedMuted), new Date().toISOString(), user.id)
      .run();

    const updatedCriteria = await ensureUserCriteria(c.env.DB, user.id);
    const [mutedBuildings, preview] = await Promise.all([
      resolveMutedBuildings(c.env.DB, updatedMuted),
      computeCriteriaPreview(c.env.DB, updatedCriteria, user),
    ]);

    return c.json({
      ok: true,
      mutedBuildingIds: updatedMuted,
      mutedBuildings,
      preview,
    });
  });

  // POST /api/account/unsubscribe — In-app subscription cancellation (keeps session so user can resubscribe or delete account)
  app.post('/api/account/unsubscribe', requireAuth, requireCsrf, async (c) => {
    const user = c.get('user')!;
    await c.env.DB.prepare(
      `UPDATE users SET status = 'unsubscribed', updated_at = ? WHERE id = ?`,
    )
      .bind(new Date().toISOString(), user.id)
      .run();
    return c.json({
      ok: true,
      status: 'unsubscribed',
      user: serializeAccountUser(user, 'unsubscribed'),
    });
  });

  // POST /api/account/resubscribe — Re-enables email alerts for a canceled or paused account
  app.post('/api/account/resubscribe', requireAuth, requireCsrf, async (c) => {
    const user = c.get('user')!;
    await c.env.DB.prepare(
      `UPDATE users SET status = 'active', updated_at = ? WHERE id = ?`,
    )
      .bind(new Date().toISOString(), user.id)
      .run();
    return c.json({
      ok: true,
      status: 'active',
      user: serializeAccountUser(user, 'active'),
    });
  });

  // POST /api/account/resume — Authenticated endpoint to resume paused/unsubscribed alerts
  app.post('/api/account/resume', requireAuth, requireCsrf, async (c) => {
    const user = c.get('user')!;
    await c.env.DB.prepare(
      `UPDATE users SET status = 'active', updated_at = ? WHERE id = ?`,
    )
      .bind(new Date().toISOString(), user.id)
      .run();
    return c.json({
      ok: true,
      status: 'active',
      user: serializeAccountUser(user, 'active'),
    });
  });

  // DELETE /api/account — Permanently deletes user and all child records in FK-safe order
  app.delete('/api/account', requireAuth, requireCsrf, async (c) => {
    const user = c.get('user')!;
    await c.env.DB.prepare('DELETE FROM notifications_sent WHERE user_id = ?')
      .bind(user.id)
      .run();
    await c.env.DB.prepare(
      'DELETE FROM email_outbox_log WHERE user_id = ? OR recipient_email = ?',
    )
      .bind(user.id, user.email)
      .run();
    await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?')
      .bind(user.id)
      .run();
    await c.env.DB.prepare('DELETE FROM saved_criteria WHERE user_id = ?')
      .bind(user.id)
      .run();
    await c.env.DB.prepare('DELETE FROM auth_tokens WHERE email = ?')
      .bind(user.email)
      .run();
    await c.env.DB.prepare('DELETE FROM users WHERE id = ?')
      .bind(user.id)
      .run();

    clearAuthCookies(c);
    return c.json({ ok: true });
  });
}
