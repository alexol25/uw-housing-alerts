import type { Hono } from 'hono';
import {
  resetAlertsRequestSchema,
  runScrapeRequestSchema,
  stagedBatchRequestSchema,
  stagedSettingsRequestSchema,
} from '../../shared/schemas';
import type {
  OutboxEmailDetail,
  OutboxEmailSummary,
  ScrapeRunSummary,
  SourceHealthItem,
  SourceRecord,
} from '../../shared/types';
import {
  type Env,
  isTestControlsEnabled,
  resolveEmailProviderMode,
} from '../env';
import {
  computeCriteriaPreview,
  dispatchAlertForUser,
} from '../pipeline/digestRunner';
import {
  runAllEnabledSourcesScrape,
  runSingleSourceScrape,
} from '../pipeline/scrapeRunner';
import { createRateLimiter } from '../security/rateLimit';
import {
  type AppVariables,
  ensureUserCriteria,
  getBaseUrl,
  requireAuth,
  requireCsrf,
} from './session';

export function registerTestLabAndOutboxRoutes(
  app: Hono<{ Bindings: Env; Variables: AppVariables }>,
): void {
  const scrapeRateLimit = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    keyPrefix: 'test_scrape',
  });

  // GET /api/sources/health — Scrape health across all 9 direct sources
  app.get('/api/sources/health', requireAuth, async (c) => {
    const sourcesRes = await c.env.DB.prepare(
      'SELECT * FROM sources ORDER BY id ASC',
    ).all<SourceRecord>();

    const countsRes = await c.env.DB.prepare(
      `SELECT primary_source_id, COUNT(*) AS cnt
       FROM canonical_listings
       WHERE status = 'active'
       GROUP BY primary_source_id`,
    ).all<{ primary_source_id: string; cnt: number }>();

    const countBySource = new Map(
      countsRes.results.map((r) => [r.primary_source_id, r.cnt]),
    );

    const items: SourceHealthItem[] = [];
    for (const s of sourcesRes.results) {
      const recentRun = await c.env.DB.prepare(
        `SELECT * FROM scrape_runs WHERE source_id = ? ORDER BY started_at DESC LIMIT 1`,
      )
        .bind(s.id)
        .first<ScrapeRunSummary>();

      items.push({
        id: s.id,
        name: s.name,
        adapter_type: s.adapter_type,
        enabled: s.enabled === 1,
        last_run_at: s.last_run_at,
        last_success_at: s.last_success_at,
        last_valid_count: s.last_valid_count,
        consecutive_failures: s.consecutive_failures,
        consecutive_zero_runs: s.consecutive_zero_runs,
        active_listings_count: countBySource.get(s.id) ?? 0,
        recent_run: recentRun ?? null,
      });
    }

    const totalsRes = await c.env.DB.prepare(
      `SELECT pricing_basis, COUNT(*) AS cnt
       FROM canonical_listings
       WHERE status = 'active'
       GROUP BY pricing_basis`,
    ).all<{ pricing_basis: string; cnt: number }>();

    let wholeUnit = 0;
    let perBed = 0;
    let unknown = 0;
    for (const r of totalsRes.results) {
      if (r.pricing_basis === 'whole_unit') wholeUnit = r.cnt;
      else if (r.pricing_basis === 'per_bed') perBed = r.cnt;
      else unknown += r.cnt;
    }

    return c.json({
      sources: items,
      totals: {
        activeListings: wholeUnit + perBed + unknown,
        wholeUnit,
        perBed,
      },
    });
  });

  // GET /api/outbox — Current user's archived email outbox list (strictly user-scoped)
  app.get('/api/outbox', requireAuth, async (c) => {
    const user = c.get('user')!;
    const rows = await c.env.DB.prepare(
      `SELECT
        id, user_id, recipient_email, email_type, subject,
        match_count, held_back_count, delivery_mode, delivery_status,
        provider_message_id, error_msg, created_at
       FROM email_outbox_log
       WHERE user_id = ? OR recipient_email = ?
       ORDER BY created_at DESC
       LIMIT 50`,
    )
      .bind(user.id, user.email)
      .all<OutboxEmailSummary>();

    return c.json({
      emails: rows.results,
      emailProviderMode: resolveEmailProviderMode(c.env),
    });
  });

  // GET /api/outbox/:id — Single email detail (HTML, plain text, RFC 8058 headers)
  app.get('/api/outbox/:id', requireAuth, async (c) => {
    const user = c.get('user')!;
    const id = c.req.param('id');

    const row = await c.env.DB.prepare(
      `SELECT * FROM email_outbox_log
       WHERE id = ? AND (user_id = ? OR recipient_email = ?)`,
    )
      .bind(id, user.id, user.email)
      .first<
        OutboxEmailSummary & {
          html_body: string;
          text_body: string;
          headers_json: string;
        }
      >();

    if (!row) {
      return c.json({ error: 'Email not found' }, 404);
    }

    let headers: Record<string, string> = {};
    try {
      headers = JSON.parse(row.headers_json || '{}') as Record<string, string>;
    } catch {
      headers = {};
    }

    const detail: OutboxEmailDetail = {
      id: row.id,
      user_id: row.user_id,
      recipient_email: row.recipient_email,
      email_type: row.email_type,
      subject: row.subject,
      match_count: row.match_count,
      held_back_count: row.held_back_count,
      delivery_mode: row.delivery_mode,
      delivery_status: row.delivery_status,
      provider_message_id: row.provider_message_id,
      error_msg: row.error_msg,
      created_at: row.created_at,
      html_body: row.html_body,
      text_body: row.text_body,
      headers,
    };

    return c.json({ email: detail });
  });

  // Guard helper for Staged Testing Lab endpoints
  const ensureTestControls = (env: Env): boolean => isTestControlsEnabled(env);

  // GET /api/test/status — Staged testing pool telemetry for current user
  app.get('/api/test/status', requireAuth, async (c) => {
    if (!ensureTestControls(c.env)) {
      return c.json({ error: 'Testing controls are disabled' }, 403);
    }
    const user = c.get('user')!;
    const criteria = await ensureUserCriteria(c.env.DB, user.id);
    const preview = await computeCriteriaPreview(c.env.DB, criteria, user);

    const outboxCountRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM email_outbox_log WHERE user_id = ? OR recipient_email = ?`,
    )
      .bind(user.id, user.email)
      .first<{ cnt: number }>();

    const lastScrapeRow = await c.env.DB.prepare(
      `SELECT MAX(started_at) AS last_started FROM scrape_runs`,
    ).first<{ last_started: string | null }>();

    return c.json({
      stagedTestingEnabled: user.staged_testing_enabled === 1,
      stagedBatchSize: user.staged_batch_size,
      stagedBaselineAt: user.staged_baseline_at,
      emailProviderMode: resolveEmailProviderMode(c.env),
      outboxCount: outboxCountRow?.cnt ?? 0,
      lastScrapeAt: lastScrapeRow?.last_started ?? null,
      pool: preview,
    });
  });

  // POST /api/test/settings — Toggle staged mode or update batch size
  app.post('/api/test/settings', requireAuth, requireCsrf, async (c) => {
    if (!ensureTestControls(c.env)) {
      return c.json({ error: 'Testing controls are disabled' }, 403);
    }
    const user = c.get('user')!;
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const parsed = stagedSettingsRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid settings' }, 400);
    }

    const nextEnabled =
      parsed.data.staged_testing_enabled !== undefined
        ? parsed.data.staged_testing_enabled
          ? 1
          : 0
        : user.staged_testing_enabled;
    const nextBatch = parsed.data.staged_batch_size ?? user.staged_batch_size;

    await c.env.DB.prepare(
      'UPDATE users SET staged_testing_enabled = ?, staged_batch_size = ?, updated_at = ? WHERE id = ?',
    )
      .bind(nextEnabled, nextBatch, new Date().toISOString(), user.id)
      .run();

    const criteria = await ensureUserCriteria(c.env.DB, user.id);
    const preview = await computeCriteriaPreview(c.env.DB, criteria, {
      id: user.id,
      staged_testing_enabled: nextEnabled,
      staged_batch_size: nextBatch,
    });

    return c.json({
      ok: true,
      stagedTestingEnabled: nextEnabled === 1,
      stagedBatchSize: nextBatch,
      pool: preview,
    });
  });

  // POST /api/test/send-initial-alert — Sends first staged_batch_size (3) real matching listings
  app.post('/api/test/send-initial-alert', requireAuth, requireCsrf, async (c) => {
    if (!ensureTestControls(c.env)) {
      return c.json({ error: 'Testing controls are disabled' }, 403);
    }
    const user = c.get('user')!;
    const criteria = await ensureUserCriteria(c.env.DB, user.id);

    let batchSizeOverride: number | undefined;
    try {
      const rawText = await c.req.text();
      if (rawText.trim()) {
        const parsed = stagedBatchRequestSchema.safeParse(JSON.parse(rawText));
        if (parsed.success) batchSizeOverride = parsed.data.batchSize;
      }
    } catch {
      // Optional body
    }

    const result = await dispatchAlertForUser(c.env, user, criteria, {
      mode: 'initial',
      baseUrl: getBaseUrl(c),
      batchSizeOverride,
    });

    return c.json({
      ok: true,
      ...result,
      message: result.sent
        ? `Sent Initial Alert with ${result.sentCount} real matches (${result.heldBackCount} held back for simulation).`
        : 'No matching listings available yet. Run a live scrape or broaden your criteria.',
    });
  });

  // POST /api/test/simulate-new-listings — Promotes next N held-back real listings & sends incremental alert
  app.post('/api/test/simulate-new-listings', requireAuth, requireCsrf, async (c) => {
    if (!ensureTestControls(c.env)) {
      return c.json({ error: 'Testing controls are disabled' }, 403);
    }
    const user = c.get('user')!;
    const criteria = await ensureUserCriteria(c.env.DB, user.id);

    let batchSizeOverride: number | undefined;
    try {
      const rawText = await c.req.text();
      if (rawText.trim()) {
        const parsed = stagedBatchRequestSchema.safeParse(JSON.parse(rawText));
        if (parsed.success) batchSizeOverride = parsed.data.batchSize;
      }
    } catch {
      // Optional body
    }

    const result = await dispatchAlertForUser(c.env, user, criteria, {
      mode: 'simulate',
      baseUrl: getBaseUrl(c),
      batchSizeOverride,
    });

    return c.json({
      ok: true,
      ...result,
      message: result.sent
        ? `Simulated ${result.sentCount} newly discovered matches (0 duplicates; ${result.heldBackCount} remaining in pool).`
        : 'No more held-back matching properties left — Zero-Match Rule suppressed email cleanly.',
    });
  });

  // POST /api/test/run-scrape — On-demand live scrape (single source or all enabled sources)
  app.post('/api/test/run-scrape', requireAuth, requireCsrf, scrapeRateLimit, async (c) => {
    if (!ensureTestControls(c.env)) {
      return c.json({ error: 'Testing controls are disabled' }, 403);
    }

    let body: unknown = {};
    try {
      const text = await c.req.text();
      if (text.trim()) body = JSON.parse(text);
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const parsed = runScrapeRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid request' }, 400);
    }

    const { sourceId, mode } = parsed.data;

    if (sourceId) {
      const exists = await c.env.DB.prepare('SELECT id FROM sources WHERE id = ?')
        .bind(sourceId)
        .first<{ id: string }>();
      if (!exists) {
        return c.json({ error: `Unknown sourceId: ${sourceId}` }, 404);
      }

      if (mode === 'queue' && c.env.SCRAPE_QUEUE) {
        await c.env.SCRAPE_QUEUE.send({
          sourceId,
          triggeredBy: 'manual',
          requestedAt: new Date().toISOString(),
        });
        return c.json({ ok: true, queued: [sourceId], results: [] });
      }

      const outcome = await runSingleSourceScrape(c.env.DB, sourceId);
      return c.json({ ok: true, queued: [], results: [outcome] });
    }

    // All enabled sources
    if (mode === 'queue' && c.env.SCRAPE_QUEUE) {
      const enabled = await c.env.DB.prepare(
        'SELECT id FROM sources WHERE enabled = 1 ORDER BY id ASC',
      ).all<{ id: string }>();
      const nowIso = new Date().toISOString();
      for (const row of enabled.results) {
        await c.env.SCRAPE_QUEUE.send({
          sourceId: row.id,
          triggeredBy: 'manual',
          requestedAt: nowIso,
        });
      }
      return c.json({
        ok: true,
        queued: enabled.results.map((r) => r.id),
        results: [],
      });
    }

    const outcomes = await runAllEnabledSourcesScrape(c.env.DB);
    return c.json({ ok: true, queued: [], results: outcomes });
  });

  // POST /api/test/reset-alerts — Clears current user's notifications_sent (and optionally outbox)
  app.post('/api/test/reset-alerts', requireAuth, requireCsrf, async (c) => {
    if (!ensureTestControls(c.env)) {
      return c.json({ error: 'Testing controls are disabled' }, 403);
    }
    const user = c.get('user')!;

    let clearOutbox = false;
    try {
      const text = await c.req.text();
      if (text.trim()) {
        const parsed = resetAlertsRequestSchema.safeParse(JSON.parse(text));
        if (parsed.success) clearOutbox = parsed.data.clearOutbox;
      }
    } catch {
      // Optional body
    }

    const delNotif = await c.env.DB.prepare(
      'DELETE FROM notifications_sent WHERE user_id = ?',
    )
      .bind(user.id)
      .run();

    let clearedOutboxCount = 0;
    if (clearOutbox) {
      const delOutbox = await c.env.DB.prepare(
        `DELETE FROM email_outbox_log WHERE user_id = ? AND email_type != 'magic_link'`,
      )
        .bind(user.id)
        .run();
      clearedOutboxCount = delOutbox.meta?.changes ?? 0;
    }

    await c.env.DB.prepare(
      'UPDATE users SET staged_baseline_at = NULL, updated_at = ? WHERE id = ?',
    )
      .bind(new Date().toISOString(), user.id)
      .run();

    const criteria = await ensureUserCriteria(c.env.DB, user.id);
    const preview = await computeCriteriaPreview(c.env.DB, criteria, user);

    return c.json({
      ok: true,
      clearedNotifications: delNotif.meta?.changes ?? 0,
      clearedOutbox: clearedOutboxCount,
      pool: preview,
    });
  });
}
