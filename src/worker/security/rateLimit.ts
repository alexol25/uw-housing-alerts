import type { MiddlewareHandler } from 'hono';

interface RateBucket {
  count: number;
  resetAt: number;
}

/**
 * Lightweight per-isolate rate limiter for MVP (5-10 internal testers).
 * TODO(security): For public scale beyond internal beta, enforce global rate limiting
 * via Cloudflare WAF Rate Limiting Rules at the edge so limits span all Worker isolates.
 */
export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}): MiddlewareHandler {
  const buckets = new Map<string, RateBucket>();

  return async (c, next) => {
    const now = Date.now();
    const clientIp =
      c.req.header('CF-Connecting-IP') ||
      c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ||
      'local';
    const key = `${options.keyPrefix}:${clientIp}`;

    // Periodic lazy eviction to keep memory bounded
    if (buckets.size > 500) {
      for (const [k, b] of buckets.entries()) {
        if (b.resetAt <= now) buckets.delete(k);
      }
    }

    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    if (bucket.count > options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      c.header('Retry-After', String(retryAfterSec));
      return c.json(
        {
          error: 'Too many requests. Please wait a moment and try again.',
          retryAfterSec,
        },
        429,
      );
    }

    await next();
  };
}
