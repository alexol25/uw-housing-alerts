import { Hono } from 'hono';
import { createAuthRoutes, registerMeRoute } from './api/auth';
import { createCriteriaRoutes } from './api/criteria';
import { registerPublicListingsRoutes } from './api/listings';
import { type AppVariables, attachSession } from './api/session';
import { registerTestLabAndOutboxRoutes } from './api/testLab';
import { registerTileProxyRoutes } from './api/tiles';
import { registerUnsubscribeRoutes } from './api/unsubscribe';
import {
  type Env,
  type ScrapeQueueMessage,
  isMapTilesConfigured,
  resolveEmailProviderMode,
} from './env';
import { runDailyDigestForAllUsers } from './pipeline/digestRunner';
import { runAllEnabledSourcesScrape, runSingleSourceScrape } from './pipeline/scrapeRunner';

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']);

export interface CreateAppOptions {
  tileFetchImpl?: typeof fetch;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

  // Global security headers & method allow-list
  app.use('*', async (c, next) => {
    if (!ALLOWED_METHODS.has(c.req.method)) {
      return c.json({ error: 'Method Not Allowed' }, 405);
    }

    await next();

    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    if (
      c.req.path.startsWith('/api/') &&
      !(c.req.path.startsWith('/api/tiles/') && c.res.status === 200)
    ) {
      c.header('Cache-Control', 'no-store');
    }
  });

  // Strict same-origin check on state-changing requests (never wildcard CORS)
  app.use('/api/*', async (c, next) => {
    const origin = c.req.header('Origin');
    if (origin) {
      const reqOrigin = new URL(c.req.url).origin;
      if (origin !== reqOrigin) {
        return c.json({ error: 'Cross-origin request forbidden' }, 403);
      }
      c.header('Access-Control-Allow-Origin', reqOrigin);
      c.header('Access-Control-Allow-Credentials', 'true');
      c.header('Vary', 'Origin');
    }
    if (c.req.method === 'OPTIONS') {
      c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      c.header('Access-Control-Allow-Headers', 'Content-Type, X-CSRF-Token');
      return c.body(null, 204);
    }
    await next();
  });

  // Register CARTO map tile proxy BEFORE attachSession so tile loads never query D1
  registerTileProxyRoutes(app, { fetchImpl: options.tileFetchImpl });

  // Attach user session on remaining /api/* routes
  app.use('/api/*', attachSession);

  // Public health check
  app.get('/api/health', (c) =>
    c.json({
      ok: true,
      service: 'uw-housing',
      emailProviderMode: resolveEmailProviderMode(c.env),
      mapTilesConfigured: isMapTilesConfigured(c.env),
    }),
  );

  // Register route modules
  app.route('/api/auth', createAuthRoutes());
  registerMeRoute(app);
  registerPublicListingsRoutes(app);
  app.route('/api/criteria', createCriteriaRoutes());
  registerUnsubscribeRoutes(app);
  registerTestLabAndOutboxRoutes(app);

  // Error boundary: never leak SQL/stack errors to clients
  app.onError((err, c) => {
    console.error('[api] unhandled error:', err instanceof Error ? err.message : 'unknown');
    return c.json({ error: 'Internal server error' }, 500);
  });

  app.notFound((c) => c.json({ error: 'Not found' }, 404));

  return app;
}

const app = createApp();

/**
 * Returns the current hour (0-23) in America/Los_Angeles (DST-safe).
 */
export function getPacificHour(date: Date = new Date()): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hour: 'numeric',
    hour12: false,
  });
  const hourStr = formatter.format(date);
  const parsed = Number.parseInt(hourStr, 10);
  return parsed === 24 ? 0 : parsed;
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return app.fetch(request, env, ctx);
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not Found', { status: 404 });
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    const now = new Date(controller.scheduledTime || Date.now());
    const ptHour = getPacificHour(now);

    if (ptHour === 7) {
      // 7:00 AM PT — Enqueue all enabled UW sources to scrape-queue
      ctx.waitUntil(
        (async () => {
          const sources = await env.DB.prepare(
            'SELECT id FROM sources WHERE enabled = 1 ORDER BY id ASC',
          ).all<{ id: string }>();

          if (env.SCRAPE_QUEUE) {
            const requestedAt = now.toISOString();
            for (const s of sources.results) {
              await env.SCRAPE_QUEUE.send({
                sourceId: s.id,
                triggeredBy: 'cron',
                requestedAt,
              });
            }
          } else {
            await runAllEnabledSourcesScrape(env.DB);
          }
        })(),
      );
    } else if (ptHour === 8) {
      // 8:00 AM PT — Dispatch daily digests (staged-aware + 5x blast guard)
      const baseUrl = env.APP_URL || 'https://uw-housing.org';
      ctx.waitUntil(runDailyDigestForAllUsers(env, baseUrl));
    }
  },

  async queue(
    batch: MessageBatch<ScrapeQueueMessage>,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    for (const msg of batch.messages) {
      try {
        const outcome = await runSingleSourceScrape(env.DB, msg.body.sourceId);
        if (outcome.status === 'error') {
          msg.retry({ delaySeconds: 60 });
        } else {
          msg.ack();
        }
      } catch (err) {
        console.error(
          `[queue] scrape failed for ${msg.body.sourceId}:`,
          err instanceof Error ? err.message : 'unknown',
        );
        msg.retry({ delaySeconds: 60 });
      }
    }
  },
};
