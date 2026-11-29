import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { MutedBuilding, SavedCriteria, UserRecord } from '../../shared/types';
import { constantTimeEqual, generateId, generateRandomToken, sha256Hex } from '../crypto';
import type { Env } from '../env';
import { loadUserCriteria } from '../pipeline/digestRunner';

export const HTTPS_SESSION_COOKIE = '__Host-uw_session';
export const DEV_SESSION_COOKIE = 'uw_session';
export const CSRF_COOKIE = 'uw_csrf';
export const SESSION_TTL_SECONDS = 14 * 86400;

export interface AppVariables {
  user: UserRecord | null;
  sessionTokenHash: string | null;
  csrfToken: string | null;
}

export type AppContext = Context<{ Bindings: Env; Variables: AppVariables }>;

export function isHttpsRequest(c: Context): boolean {
  const url = c.req.url;
  if (url.startsWith('https://')) return true;
  const proto = c.req.header('X-Forwarded-Proto');
  return proto === 'https';
}

export function getBaseUrl(c: { env: Env; req: { url: string } }): string {
  if (c.env.APP_URL) return c.env.APP_URL.replace(/\/$/, '');
  const u = new URL(c.req.url);
  return `${u.protocol}//${u.host}`;
}

export function setAuthCookies(
  c: Context,
  rawSessionToken: string,
  csrfToken: string,
): void {
  const secure = isHttpsRequest(c);
  const sessionCookieName = secure ? HTTPS_SESSION_COOKIE : DEV_SESSION_COOKIE;

  setCookie(c, sessionCookieName, rawSessionToken, {
    httpOnly: true,
    secure,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });

  // Double-submit CSRF cookie (readable by same-origin SPA to echo in X-CSRF-Token header)
  setCookie(c, CSRF_COOKIE, csrfToken, {
    httpOnly: false,
    secure,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearAuthCookies(c: Context): void {
  const secure = isHttpsRequest(c);
  deleteCookie(c, HTTPS_SESSION_COOKIE, { path: '/', secure: true });
  deleteCookie(c, DEV_SESSION_COOKIE, { path: '/' });
  deleteCookie(c, CSRF_COOKIE, { path: '/', secure });
}

export async function createSessionForUser(
  db: D1Database,
  userId: string,
): Promise<{ rawSessionToken: string; csrfToken: string; expiresAt: string }> {
  const rawSessionToken = generateRandomToken(32);
  const tokenHash = await sha256Hex(rawSessionToken);
  const csrfToken = generateRandomToken(24);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

  await db
    .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(tokenHash, userId, expiresAt)
    .run();

  return { rawSessionToken, csrfToken, expiresAt };
}

export async function ensureUserCriteria(
  db: D1Database,
  userId: string,
): Promise<SavedCriteria> {
  const existing = await loadUserCriteria(db, userId);
  if (existing) return existing;

  const id = generateId('crt');
  const nowIso = new Date().toISOString();

  await db
    .prepare(
      `INSERT OR IGNORE INTO saved_criteria (
        id, user_id, active, campus_anchor, max_distance_miles,
        excluded_micro_zones_json, pricing_mode, min_rent, max_rent, max_rent_per_bed,
        housing_types_json, move_in_earliest, move_in_latest, move_in_buffer_days,
        req_laundry, req_cats_ok, req_dogs_ok, req_furnished,
        include_mfte, include_call_for_price, strict_mode,
        muted_building_ids_json, excluded_keywords_json, updated_at
      ) VALUES (
        ?, ?, 1, 'red_square', 1.0,
        '[]', 'whole_unit', NULL, 2800, 1500,
        '["micro_studio","studio","1br","2br"]', NULL, NULL, 14,
        'any', 0, 0, 'any',
        1, 0, 0,
        '[]', '[]', ?
      )`,
    )
    .bind(id, userId, nowIso)
    .run();

  const created = await loadUserCriteria(db, userId);
  if (!created) {
    throw new Error('Failed to initialize user criteria');
  }
  return created;
}

/**
 * Resolves building metadata (name + normalized address) for a list of muted building IDs.
 * Uses strictly parameterized IN placeholders and falls back cleanly if a building row is missing.
 */
export async function resolveMutedBuildings(
  db: D1Database,
  buildingIds: string[],
): Promise<MutedBuilding[]> {
  const uniqueIds = [...new Set(buildingIds.filter((id) => typeof id === 'string' && id.length > 0))];
  if (uniqueIds.length === 0) return [];

  const placeholders = uniqueIds.map(() => '?').join(', ');
  const res = await db
    .prepare(
      `SELECT id, building_name, normalized_address
       FROM buildings
       WHERE id IN (${placeholders})`,
    )
    .bind(...uniqueIds)
    .all<{ id: string; building_name: string | null; normalized_address: string }>();

  const byId = new Map(res.results.map((r) => [r.id, r]));
  return uniqueIds.map((id) => {
    const row = byId.get(id);
    return {
      id,
      name: row?.building_name ?? null,
      address: row?.normalized_address ?? id,
    };
  });
}

/**
 * Loads the authenticated user (if any) from the session cookie without rejecting.
 */
export const attachSession: MiddlewareHandler<{
  Bindings: Env;
  Variables: AppVariables;
}> = async (c, next) => {
  c.set('user', null);
  c.set('sessionTokenHash', null);
  c.set('csrfToken', getCookie(c, CSRF_COOKIE) ?? null);

  const rawToken =
    getCookie(c, HTTPS_SESSION_COOKIE) ?? getCookie(c, DEV_SESSION_COOKIE);

  if (rawToken) {
    const tokenHash = await sha256Hex(rawToken);
    const row = await c.env.DB.prepare(
      `SELECT u.*, s.expires_at AS session_expires_at
       FROM sessions s
       JOIN users u ON s.user_id = u.id
       WHERE s.token_hash = ?`,
    )
      .bind(tokenHash)
      .first<UserRecord & { session_expires_at: string }>();

    if (row && row.session_expires_at > new Date().toISOString()) {
      const { session_expires_at: _exp, ...user } = row;
      c.set('user', user);
      c.set('sessionTokenHash', tokenHash);
    }
  }

  await next();
};

export const requireAuth: MiddlewareHandler<{
  Bindings: Env;
  Variables: AppVariables;
}> = async (c, next) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'Authentication required' }, 401);
  }
  await next();
};

/**
 * Double-Submit Cookie CSRF validator for state-changing authenticated API endpoints.
 */
export const requireCsrf: MiddlewareHandler<{
  Bindings: Env;
  Variables: AppVariables;
}> = async (c, next) => {
  const cookieToken = getCookie(c, CSRF_COOKIE);
  const headerToken = c.req.header('X-CSRF-Token');

  if (!cookieToken || !headerToken) {
    return c.json({ error: 'Missing CSRF token' }, 403);
  }

  const valid = await constantTimeEqual(cookieToken, headerToken);
  if (!valid) {
    return c.json({ error: 'Invalid CSRF token' }, 403);
  }

  await next();
};
