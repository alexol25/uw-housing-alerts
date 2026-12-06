import type { Context, Hono } from 'hono';
import { type Env, isMapTilesConfigured } from '../env';
import { createRateLimiter } from '../security/rateLimit';
import type { AppVariables } from './session';

const CARTO_VOYAGER_ORIGIN = 'https://basemaps.cartocdn.com';
const CARTO_VOYAGER_PATH_PREFIX = '/rastertiles/voyager';
const TILE_CACHE_CONTROL = 'public, max-age=86400, s-maxage=604800';
const MAX_TILE_ZOOM = 20;
const UPSTREAM_TIMEOUT_MS = 8_000;

export interface TileProxyOptions {
  fetchImpl?: typeof fetch;
}

interface ParsedTileParams {
  z: number;
  x: number;
  y: number;
  retina: '' | '@2x';
}

function parseTileParams(
  zRaw: string | undefined,
  xRaw: string | undefined,
  yFileRaw: string | undefined,
): ParsedTileParams | null {
  if (!zRaw || !xRaw || !yFileRaw) return null;
  if (!/^(0|[1-9]\d?)$/.test(zRaw)) return null;
  if (!/^(0|[1-9]\d*)$/.test(xRaw)) return null;

  const yMatch = /^(0|[1-9]\d*)(@2x)?\.png$/.exec(yFileRaw);
  if (!yMatch?.[1]) return null;

  const z = Number.parseInt(zRaw, 10);
  if (!Number.isSafeInteger(z) || z < 0 || z > MAX_TILE_ZOOM) return null;

  const maxCoord = 2 ** z;
  const x = Number.parseInt(xRaw, 10);
  const y = Number.parseInt(yMatch[1], 10);

  if (!Number.isSafeInteger(x) || x < 0 || x >= maxCoord) return null;
  if (!Number.isSafeInteger(y) || y < 0 || y >= maxCoord) return null;

  const retina: '' | '@2x' = yMatch[2] === '@2x' ? '@2x' : '';
  return { z, x, y, retina };
}

function isCartoWatermarkEtag(etagHeader: string | null): boolean {
  const etag = (etagHeader ?? '').trim().toLowerCase();
  return (
    etag.startsWith('"wm-') ||
    etag.startsWith('w/"wm-') ||
    etag.startsWith('wm-')
  );
}

function getDefaultCache(): Cache | null {
  try {
    const globalCaches = (globalThis as { caches?: { default?: Cache } }).caches;
    if (
      globalCaches?.default &&
      typeof globalCaches.default.match === 'function' &&
      typeof globalCaches.default.put === 'function'
    ) {
      return globalCaches.default;
    }
  } catch {
    // Cache API unavailable in this runtime (e.g. Node/Vitest)
  }
  return null;
}

function safeWaitUntil(
  c: Context<{ Bindings: Env; Variables: AppVariables }>,
  promise: Promise<unknown>,
): void {
  try {
    c.executionCtx.waitUntil(promise);
  } catch {
    void promise.catch(() => {});
  }
}

function noStoreJson(
  c: Context<{ Bindings: Env; Variables: AppVariables }>,
  payload: Record<string, unknown>,
  status: 400 | 502 | 503,
): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(payload, status);
}

/**
 * Registers the same-origin CARTO Voyager raster tile proxy at `/api/tiles/:z/:x/:yFile`.
 * Must be mounted BEFORE `attachSession` so map tile requests never query D1.
 * The CARTO API key is injected strictly server-side from `env.CARTO_API_KEY` and never
 * enters client bundles, cache keys, logs, or responses.
 */
export function registerTileProxyRoutes(
  app: Hono<{ Bindings: Env; Variables: AppVariables }>,
  options: TileProxyOptions = {},
): void {
  const tileRateLimit = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 300,
    keyPrefix: 'map_tiles',
  });

  app.on(
    ['GET', 'HEAD'],
    '/api/tiles/:z/:x/:yFile',
    tileRateLimit,
    async (c) => {
      // 1. Validate tile coordinates strictly before any network call
      const parsed = parseTileParams(
        c.req.param('z'),
        c.req.param('x'),
        c.req.param('yFile'),
      );
      if (!parsed) {
        return noStoreJson(c, { error: 'Invalid tile coordinates' }, 400);
      }

      // 2. Fail closed if CARTO API key is not configured
      if (!isMapTilesConfigured(c.env)) {
        return noStoreJson(c, { error: 'Map tiles not configured' }, 503);
      }

      const { z, x, y, retina } = parsed;
      const isHead = c.req.method === 'HEAD';

      // 3. Check Cloudflare edge cache using a clean key containing NO API key
      const cache = getDefaultCache();
      const cacheKey = new Request(
        `https://tiles.uw-housing.internal/voyager/${z}/${x}/${y}${retina}.png`,
        { method: 'GET' },
      );

      if (cache) {
        try {
          const cached = await cache.match(cacheKey);
          if (cached) {
            const headers = new Headers(cached.headers);
            headers.set('Content-Type', 'image/png');
            headers.set('Cache-Control', TILE_CACHE_CONTROL);
            headers.set('X-Content-Type-Options', 'nosniff');
            return new Response(isHead ? null : cached.body, {
              status: cached.status,
              headers,
            });
          }
        } catch {
          // Proceed to upstream fetch on cache read error
        }
      }

      // 4. Fetch from hardcoded CARTO Voyager host only (no redirects, bounded timeout)
      const apiKey = c.env.CARTO_API_KEY!.trim();
      const upstreamUrl = `${CARTO_VOYAGER_ORIGIN}${CARTO_VOYAGER_PATH_PREFIX}/${z}/${x}/${y}${retina}.png?key=${encodeURIComponent(apiKey)}`;
      const fetchFn = options.fetchImpl ?? globalThis.fetch;

      let upstream: Response;
      try {
        const signal =
          typeof AbortSignal !== 'undefined' &&
          typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
            : undefined;

        upstream = await fetchFn(upstreamUrl, {
          method: 'GET',
          redirect: 'manual',
          signal,
        });
      } catch {
        // Never log upstreamUrl (contains query key)
        console.warn(`[tiles] upstream fetch failed for z=${z} x=${x} y=${y}`);
        return noStoreJson(c, { error: 'Map tile upstream unavailable' }, 502);
      }

      // 5. CARTO Watermark Guard: never serve or cache watermarked tiles
      if (isCartoWatermarkEtag(upstream.headers.get('etag'))) {
        console.warn(`[tiles] watermark response rejected for z=${z} x=${x} y=${y}`);
        return noStoreJson(c, { error: 'Map tile provider rejected request' }, 502);
      }

      // 6. Verify HTTP 2xx and image/* content type
      const upstreamContentType = (
        upstream.headers.get('content-type') ?? ''
      ).toLowerCase();
      if (!upstream.ok || !upstreamContentType.startsWith('image/')) {
        return noStoreJson(c, { error: 'Map tile upstream unavailable' }, 502);
      }

      const tileBytes = await upstream.arrayBuffer();
      if (tileBytes.byteLength === 0) {
        return noStoreJson(c, { error: 'Map tile upstream unavailable' }, 502);
      }

      const responseHeaders = new Headers({
        'Content-Type': 'image/png',
        'Cache-Control': TILE_CACHE_CONTROL,
        'X-Content-Type-Options': 'nosniff',
      });

      const cacheableResponse = new Response(tileBytes, {
        status: 200,
        headers: responseHeaders,
      });

      if (cache) {
        safeWaitUntil(c, cache.put(cacheKey, cacheableResponse.clone()));
      }

      if (isHead) {
        return new Response(null, {
          status: 200,
          headers: responseHeaders,
        });
      }

      return cacheableResponse;
    },
  );
}
