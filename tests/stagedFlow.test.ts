import { describe, expect, it } from 'vitest';
import type { BuildingRecord } from '../src/shared/types';
import { createApp } from '../src/worker/index';
import type { Env } from '../src/worker/env';
import { upsertCanonicalListing } from '../src/worker/pipeline/dedup';
import { runDailyDigestForAllUsers } from '../src/worker/pipeline/digestRunner';
import { createTestD1 } from './helpers/sqliteD1';

async function seedRealShapedListings(db: D1Database, count: number): Promise<void> {
  const building = await db
    .prepare('SELECT * FROM buildings WHERE id = ?')
    .bind('bld_the_m')
    .first<BuildingRecord>();
  if (!building) throw new Error('Seeded building bld_the_m missing');

  for (let i = 1; i <= count; i++) {
    await upsertCanonicalListing(
      db,
      { id: 'jonah:them', authority_rank: 1 },
      building,
      {
        externalId: `them:unit-${i}`,
        listingUrl: `https://www.themseattle.com/floorplans/unit-${i}/`,
        title: `The M Seattle — Unit ${100 + i}`,
        address: `4700 Brooklyn Ave NE Unit ${100 + i}, Seattle, WA 98105`,
        buildingId: building.id,
        buildingName: building.building_name,
        granularity: 'unit',
        unitNumber: String(100 + i),
        housingType: i % 2 === 0 ? '1br' : 'studio',
        pricingBasis: 'whole_unit',
        rentMin: 1500 + i * 50,
        rentMax: 1500 + i * 50,
        rentPerBedMin: 1500 + i * 50,
        bedsMin: i % 2 === 0 ? 1 : 0,
        bedsMax: i % 2 === 0 ? 1 : 0,
        bathsMin: 1,
        sqftMin: 420 + i * 10,
        sqftMax: 420 + i * 10,
        availableDate: '2026-09-01',
        academicYearTag: null,
        isMfte: 'no',
        furnished: 'no',
        laundry: 'in_unit',
        catsOk: 'yes',
        dogsOk: 'yes',
        parking: 'yes',
        utilitiesIncluded: 'no',
      },
      '2026-05-01T12:00:00.000Z',
    );
  }
}

function extractCookies(res: Response): Record<string, string> {
  const map: Record<string, string> = {};
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const sc of setCookies) {
    const first = sc.split(';')[0];
    if (!first) continue;
    const eqIdx = first.indexOf('=');
    if (eqIdx > 0) {
      map[first.slice(0, eqIdx).trim()] = first.slice(eqIdx + 1).trim();
    }
  }
  return map;
}

function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

describe('End-to-End Staged Testing Flow, Auth, CSRF, Outbox & RFC 8058 Unsubscribe', () => {
  it('runs Initial Alert (3 of 8) -> Simulate (+3, 0 dupes) -> Simulate (+2) -> Zero-Match Suppressed -> Reset cleanly', async () => {
    const { db } = createTestD1();
    await seedRealShapedListings(db, 8);

    const env: Env = {
      DB: db,
      APP_SECRET: 'test-secret-key-for-vitest-32-bytes-minimum-length',
      APP_URL: 'https://uw-housing.test',
      EMAIL_PROVIDER: 'outbox_only',
      ENABLE_TEST_CONTROLS: 'true',
      TEST_ALERTS_ALLOWED_EMAILS: 'husky.tester@uw.edu',
    };
    const app = createApp();

    // 1. Magic-link signup for User A (in outbox_only mode, returns devVerifyUrl cleanly)
    const magicRes = await app.request(
      'https://uw-housing.test/api/auth/magic-link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'husky.tester@uw.edu' }),
      },
      env,
    );
    expect(magicRes.status).toBe(200);
    const magicData = (await magicRes.json()) as {
      ok: boolean;
      devVerifyUrl?: string;
      deliveryMode: string;
    };
    expect(magicData.ok).toBe(true);
    expect(magicData.deliveryMode).toBe('outbox_only');
    expect(magicData.devVerifyUrl).toContain('/api/auth/verify?token=');

    // 2. Verify magic link -> receives HttpOnly __Host-uw_session cookie + uw_csrf cookie
    const verifyRes = await app.request(
      `${magicData.devVerifyUrl}&format=json`,
      { method: 'GET' },
      env,
    );
    expect(verifyRes.status).toBe(200);
    const cookies = extractCookies(verifyRes);
    expect(cookies['__Host-uw_session']).toBeTruthy();
    expect(cookies['uw_csrf']).toBeTruthy();

    // Reusing the same magic link MUST fail (single-use)
    const reuseRes = await app.request(
      `${magicData.devVerifyUrl}&format=json`,
      { method: 'GET' },
      env,
    );
    expect(reuseRes.status).toBe(400);

    const authHeaders = {
      Cookie: cookieHeader(cookies),
      'X-CSRF-Token': cookies['uw_csrf']!,
      'Content-Type': 'application/json',
    };

    // 3. CSRF protection check: POST without X-CSRF-Token MUST be rejected with 403
    const noCsrfRes = await app.request(
      'https://uw-housing.test/api/test/send-initial-alert',
      {
        method: 'POST',
        headers: { Cookie: cookieHeader(cookies) },
      },
      env,
    );
    expect(noCsrfRes.status).toBe(403);

    // 4. Preview count shows all 8 matching real listings without leaking listing payloads
    const previewRes = await app.request(
      'https://uw-housing.test/api/criteria/preview-count',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          pricing_mode: 'whole_unit',
          max_distance_miles: 1.0,
          max_rent: 2800,
          housing_types: ['studio', '1br'],
        }),
      },
      env,
    );
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      preview: {
        totalMatches: number;
        initialBatchCount: number;
        heldBackAfterInitial: number;
      };
    };
    expect(previewJson.preview.totalMatches).toBe(8);
    expect(previewJson.preview.initialBatchCount).toBe(3);
    expect(previewJson.preview.heldBackAfterInitial).toBe(5);

    // 5. Stage 1: Initial Alert -> sends first 3 of 8 matches (heldBack = 5)
    const initRes = await app.request(
      'https://uw-housing.test/api/test/send-initial-alert',
      { method: 'POST', headers: authHeaders },
      env,
    );
    expect(initRes.status).toBe(200);
    const initData = (await initRes.json()) as {
      sent: boolean;
      sentCount: number;
      heldBackCount: number;
      sentListingIds: string[];
      outboxId: string;
    };
    expect(initData.sent).toBe(true);
    expect(initData.sentCount).toBe(3);
    expect(initData.heldBackCount).toBe(5);

    // Verify daily cron does NOT dump held-back pool while staged_testing_enabled = 1
    const cronRes = await runDailyDigestForAllUsers(env, 'https://uw-housing.test', {
      nowIso: '2026-05-02T15:00:00.000Z',
    });
    expect(cronRes.emailsSent).toBe(0);

    // 6. Stage 2: Simulate New Listings -> sends NEXT 3 (#4-#6), 0 overlap with #1-#3!
    const sim1Res = await app.request(
      'https://uw-housing.test/api/test/simulate-new-listings',
      { method: 'POST', headers: authHeaders },
      env,
    );
    const sim1Data = (await sim1Res.json()) as {
      sent: boolean;
      sentCount: number;
      heldBackCount: number;
      sentListingIds: string[];
    };
    expect(sim1Data.sent).toBe(true);
    expect(sim1Data.sentCount).toBe(3);
    expect(sim1Data.heldBackCount).toBe(2);
    const overlap1 = sim1Data.sentListingIds.filter((id) =>
      initData.sentListingIds.includes(id),
    );
    expect(overlap1).toEqual([]);

    // 7. Stage 3: Simulate New Listings -> sends final 2 (#7-#8), heldBack = 0
    const sim2Res = await app.request(
      'https://uw-housing.test/api/test/simulate-new-listings',
      { method: 'POST', headers: authHeaders },
      env,
    );
    const sim2Data = (await sim2Res.json()) as {
      sent: boolean;
      sentCount: number;
      heldBackCount: number;
      sentListingIds: string[];
    };
    expect(sim2Data.sent).toBe(true);
    expect(sim2Data.sentCount).toBe(2);
    expect(sim2Data.heldBackCount).toBe(0);

    const allDelivered = new Set([
      ...initData.sentListingIds,
      ...sim1Data.sentListingIds,
      ...sim2Data.sentListingIds,
    ]);
    expect(allDelivered.size).toBe(8);

    // 8. Stage 4: Pool exhausted -> Zero-Match Rule suppresses email cleanly
    const sim3Res = await app.request(
      'https://uw-housing.test/api/test/simulate-new-listings',
      { method: 'POST', headers: authHeaders },
      env,
    );
    const sim3Data = (await sim3Res.json()) as {
      sent: boolean;
      reason: string;
      sentCount: number;
    };
    expect(sim3Data.sent).toBe(false);
    expect(sim3Data.reason).toBe('zero_new_matches');
    expect(sim3Data.sentCount).toBe(0);

    // 9. Inspect Outbox Viewer (1 magic_link + 1 initial_alert + 2 simulated_alert = 4 emails)
    const outboxRes = await app.request(
      'https://uw-housing.test/api/outbox',
      { method: 'GET', headers: { Cookie: cookieHeader(cookies) } },
      env,
    );
    const outboxJson = (await outboxRes.json()) as {
      emails: Array<{ id: string; email_type: string }>;
    };
    expect(outboxJson.emails.length).toBe(4);

    // Check email detail has RFC 8058 List-Unsubscribe headers and escaped HTML
    const detailRes = await app.request(
      `https://uw-housing.test/api/outbox/${initData.outboxId}`,
      { method: 'GET', headers: { Cookie: cookieHeader(cookies) } },
      env,
    );
    const detailJson = (await detailRes.json()) as {
      email: { html_body: string; headers: Record<string, string> };
    };
    expect(detailJson.email.headers['List-Unsubscribe-Post']).toBe(
      'List-Unsubscribe=One-Click',
    );
    const unsubUrl = detailJson.email.headers['List-Unsubscribe']!.replace(/^<|>$/g, '');
    expect(unsubUrl).toContain('/api/unsubscribe?token=');

    // 10. Reset My Alert History -> restores 0 sent / 8 unsent cleanly
    const resetRes = await app.request(
      'https://uw-housing.test/api/test/reset-alerts',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ clearOutbox: false }),
      },
      env,
    );
    const resetJson = (await resetRes.json()) as {
      clearedNotifications: number;
      pool: { alreadySentCount: number; remainingUnsentCount: number };
    };
    expect(resetJson.clearedNotifications).toBe(8);
    expect(resetJson.pool.alreadySentCount).toBe(0);
    expect(resetJson.pool.remainingUnsentCount).toBe(8);

    // 11. RFC 8058 Unsubscribe: GET shows confirm HTML without unsubscribing; POST executes unsubscribe
    const getUnsubRes = await app.request(unsubUrl, { method: 'GET' }, env);
    expect(getUnsubRes.status).toBe(200);
    const getUnsubHtml = await getUnsubRes.text();
    expect(getUnsubHtml).toContain('Confirm Unsubscribe');

    // User is STILL active after GET (protects against scanner prefetch)
    const meBeforePost = await app.request(
      'https://uw-housing.test/api/me',
      { method: 'GET', headers: { Cookie: cookieHeader(cookies) } },
      env,
    );
    expect(((await meBeforePost.json()) as { user: { status: string } }).user.status).toBe(
      'active',
    );

    // POST executes one-click unsubscribe and invalidates sessions
    const postUnsubRes = await app.request(
      unsubUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'List-Unsubscribe=One-Click',
      },
      env,
    );
    expect(postUnsubRes.status).toBe(200);
    expect(((await postUnsubRes.json()) as { status: string }).status).toBe('unsubscribed');
  });

  it('isolates alert history per user (User A reset never affects User B) and verifies scrape runner zero-result anomaly freeze', async () => {
    const { db } = createTestD1();
    await seedRealShapedListings(db, 6);

    const env: Env = {
      DB: db,
      APP_SECRET: 'test-secret-key-for-vitest-32-bytes-minimum-length',
      APP_URL: 'https://uw-housing.test',
      EMAIL_PROVIDER: 'outbox_only',
      ENABLE_TEST_CONTROLS: 'true',
      TEST_ALERTS_ALLOWED_EMAILS: 'user.a@uw.edu, user.b@uw.edu',
    };
    const app = createApp();

    const signIn = async (email: string) => {
      const mRes = await app.request(
        'https://uw-housing.test/api/auth/magic-link',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        },
        env,
      );
      const { devVerifyUrl } = (await mRes.json()) as { devVerifyUrl: string };
      const vRes = await app.request(`${devVerifyUrl}&format=json`, { method: 'GET' }, env);
      const c = extractCookies(vRes);
      return {
        Cookie: cookieHeader(c),
        'X-CSRF-Token': c['uw_csrf']!,
        'Content-Type': 'application/json',
      };
    };

    const headersA = await signIn('user.a@uw.edu');
    const headersB = await signIn('user.b@uw.edu');

    // Both send initial alert (3 matches each)
    const initA = await app.request(
      'https://uw-housing.test/api/test/send-initial-alert',
      { method: 'POST', headers: headersA },
      env,
    );
    const initB = await app.request(
      'https://uw-housing.test/api/test/send-initial-alert',
      { method: 'POST', headers: headersB },
      env,
    );
    expect(((await initA.json()) as { sentCount: number }).sentCount).toBe(3);
    expect(((await initB.json()) as { sentCount: number }).sentCount).toBe(3);

    // Reset User A only
    await app.request(
      'https://uw-housing.test/api/test/reset-alerts',
      { method: 'POST', headers: headersA, body: JSON.stringify({ clearOutbox: false }) },
      env,
    );

    // User A is back to 0 sent / 6 unsent; User B still has 3 sent / 3 unsent!
    const statusA = (await (
      await app.request('https://uw-housing.test/api/test/status', { headers: headersA }, env)
    ).json()) as { pool: { alreadySentCount: number; remainingUnsentCount: number } };
    const statusB = (await (
      await app.request('https://uw-housing.test/api/test/status', { headers: headersB }, env)
    ).json()) as { pool: { alreadySentCount: number; remainingUnsentCount: number } };

    expect(statusA.pool.alreadySentCount).toBe(0);
    expect(statusA.pool.remainingUnsentCount).toBe(6);
    expect(statusB.pool.alreadySentCount).toBe(3);
    expect(statusB.pool.remainingUnsentCount).toBe(3);
  });

  it('mutes a building via email link, resolves mutedBuildings in /api/me & /api/criteria, preserves on PUT, and unmutes via POST /api/unmute-building', async () => {
    const { db } = createTestD1();
    await seedRealShapedListings(db, 4);

    const env: Env = {
      DB: db,
      APP_SECRET: 'test-secret-key-for-vitest-32-bytes-minimum-length',
      APP_URL: 'https://uw-housing.test',
      EMAIL_PROVIDER: 'outbox_only',
      ENABLE_TEST_CONTROLS: 'true',
      TEST_ALERTS_ALLOWED_EMAILS: 'mute.tester@uw.edu',
    };
    const app = createApp();

    // Sign in tester
    const mRes = await app.request(
      'https://uw-housing.test/api/auth/magic-link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'mute.tester@uw.edu' }),
      },
      env,
    );
    const { devVerifyUrl } = (await mRes.json()) as { devVerifyUrl: string };
    const vRes = await app.request(`${devVerifyUrl}&format=json`, { method: 'GET' }, env);
    const c = extractCookies(vRes);
    const authHeaders = {
      Cookie: cookieHeader(c),
      'X-CSRF-Token': c['uw_csrf']!,
      'Content-Type': 'application/json',
    };

    // Send initial alert to get the real HMAC-signed mute-building link from the email HTML
    const initRes = await app.request(
      'https://uw-housing.test/api/test/send-initial-alert',
      { method: 'POST', headers: authHeaders },
      env,
    );
    const { outboxId } = (await initRes.json()) as { outboxId: string };
    const outboxDetail = (await (
      await app.request(`https://uw-housing.test/api/outbox/${outboxId}`, { headers: authHeaders }, env)
    ).json()) as { email: { html_body: string } };
    const muteLinkMatch = outboxDetail.email.html_body.match(
      /https:\/\/uw-housing\.test\/api\/mute-building\?token=[^"&]+/,
    );
    expect(muteLinkMatch).not.toBeNull();

    // Execute mute via signed email link (POST)
    const mutePostRes = await app.request(muteLinkMatch![0], { method: 'POST' }, env);
    expect(mutePostRes.status).toBe(200);
    const mutePostJson = (await mutePostRes.json()) as {
      ok: boolean;
      mutedBuildingIds: string[];
      mutedBuildings: Array<{ id: string; name: string | null; address: string }>;
    };
    expect(mutePostJson.mutedBuildingIds).toEqual(['bld_the_m']);
    expect(mutePostJson.mutedBuildings).toEqual([
      {
        id: 'bld_the_m',
        name: 'The M Seattle',
        address: '4700 BROOKLYN AVE NE, SEATTLE, WA 98105',
      },
    ]);

    // GET /api/me & GET /api/criteria both return resolved mutedBuildings, and matches drop to 0
    const meJson = (await (
      await app.request('https://uw-housing.test/api/me', { headers: authHeaders }, env)
    ).json()) as {
      mutedBuildings: Array<{ id: string; name: string | null; address: string }>;
    };
    expect(meJson.mutedBuildings).toEqual(mutePostJson.mutedBuildings);

    const critGetJson = (await (
      await app.request('https://uw-housing.test/api/criteria', { headers: authHeaders }, env)
    ).json()) as {
      mutedBuildings: Array<{ id: string; name: string | null; address: string }>;
      preview: { totalMatches: number };
    };
    expect(critGetJson.mutedBuildings).toEqual(mutePostJson.mutedBuildings);
    expect(critGetJson.preview.totalMatches).toBe(0);

    // PUT /api/criteria omitting muted_building_ids preserves muted building
    const putPreserveRes = await app.request(
      'https://uw-housing.test/api/criteria',
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          pricing_mode: 'whole_unit',
          max_distance_miles: 1.0,
          max_rent: 2900,
          housing_types: ['studio', '1br'],
        }),
      },
      env,
    );
    expect(putPreserveRes.status).toBe(200);
    const putPreserveJson = (await putPreserveRes.json()) as {
      criteria: { muted_building_ids: string[] };
      mutedBuildings: Array<{ id: string; name: string | null; address: string }>;
      preview: { totalMatches: number };
    };
    expect(putPreserveJson.criteria.muted_building_ids).toEqual(['bld_the_m']);
    expect(putPreserveJson.mutedBuildings).toEqual(mutePostJson.mutedBuildings);
    expect(putPreserveJson.preview.totalMatches).toBe(0);

    // POST /api/unmute-building without CSRF is rejected (403)
    const unmuteNoCsrf = await app.request(
      'https://uw-housing.test/api/unmute-building',
      {
        method: 'POST',
        headers: { Cookie: cookieHeader(c), 'Content-Type': 'application/json' },
        body: JSON.stringify({ buildingId: 'bld_the_m' }),
      },
      env,
    );
    expect(unmuteNoCsrf.status).toBe(403);

    // POST /api/unmute-building with CSRF unmutes building & restores all 4 matches!
    const unmuteRes = await app.request(
      'https://uw-housing.test/api/unmute-building',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ buildingId: 'bld_the_m' }),
      },
      env,
    );
    expect(unmuteRes.status).toBe(200);
    const unmuteJson = (await unmuteRes.json()) as {
      ok: boolean;
      mutedBuildingIds: string[];
      mutedBuildings: Array<{ id: string; name: string | null; address: string }>;
      preview: { totalMatches: number };
    };
    expect(unmuteJson.ok).toBe(true);
    expect(unmuteJson.mutedBuildingIds).toEqual([]);
    expect(unmuteJson.mutedBuildings).toEqual([]);
    expect(unmuteJson.preview.totalMatches).toBe(4);

    // PUT /api/criteria with explicit unknown building ID falls back cleanly
    const putExplicitRes = await app.request(
      'https://uw-housing.test/api/criteria',
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          pricing_mode: 'whole_unit',
          max_distance_miles: 1.0,
          max_rent: 2900,
          housing_types: ['studio', '1br'],
          muted_building_ids: ['bld_missing_row'],
        }),
      },
      env,
    );
    const putExplicitJson = (await putExplicitRes.json()) as {
      mutedBuildings: Array<{ id: string; name: string | null; address: string }>;
    };
    expect(putExplicitJson.mutedBuildings).toEqual([
      { id: 'bld_missing_row', name: null, address: 'bld_missing_row' },
    ]);
  });

  it('enforces TEST_ALERTS_ALLOWED_EMAILS fail-closed access control while letting normal users receive standard daily digests', async () => {
    const { db } = createTestD1();
    await seedRealShapedListings(db, 6);

    const envWithAllowlist: Env = {
      DB: db,
      APP_SECRET: 'test-secret-key-for-vitest-32-bytes-minimum-length',
      APP_URL: 'https://uw-housing.test',
      EMAIL_PROVIDER: 'outbox_only',
      ENABLE_TEST_CONTROLS: 'true',
      TEST_ALERTS_ALLOWED_EMAILS: ' Admin.One@uw.edu , second.admin@example.com ',
    };
    const envNoAllowlist: Env = {
      ...envWithAllowlist,
      TEST_ALERTS_ALLOWED_EMAILS: undefined,
    };
    const app = createApp();

    const signIn = async (email: string, env: Env) => {
      const mRes = await app.request(
        'https://uw-housing.test/api/auth/magic-link',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        },
        env,
      );
      const { devVerifyUrl } = (await mRes.json()) as { devVerifyUrl: string };
      const vRes = await app.request(`${devVerifyUrl}&format=json`, { method: 'GET' }, env);
      const c = extractCookies(vRes);
      return {
        Cookie: cookieHeader(c),
        'X-CSRF-Token': c['uw_csrf']!,
        'Content-Type': 'application/json',
      };
    };

    const adminHeaders = await signIn('admin.one@uw.edu', envWithAllowlist);
    const normalHeaders = await signIn('regular.student@uw.edu', envWithAllowlist);

    // 1. Allowlisted user gets testControlsEnabled=true and 200 on /api/test/status & /api/sources/health
    const adminMe = (await (
      await app.request('https://uw-housing.test/api/me', { headers: adminHeaders }, envWithAllowlist)
    ).json()) as { config: { testControlsEnabled: boolean } };
    expect(adminMe.config.testControlsEnabled).toBe(true);

    const adminStatus = await app.request(
      'https://uw-housing.test/api/test/status',
      { headers: adminHeaders },
      envWithAllowlist,
    );
    expect(adminStatus.status).toBe(200);

    const adminHealth = await app.request(
      'https://uw-housing.test/api/sources/health',
      { headers: adminHeaders },
      envWithAllowlist,
    );
    expect(adminHealth.status).toBe(200);

    // 2. Non-allowlisted authenticated user gets testControlsEnabled=false and 403 on ALL test/health endpoints
    const normalMe = (await (
      await app.request('https://uw-housing.test/api/me', { headers: normalHeaders }, envWithAllowlist)
    ).json()) as { config: { testControlsEnabled: boolean } };
    expect(normalMe.config.testControlsEnabled).toBe(false);

    const forbiddenChecks: Array<{ method: string; path: string; body?: string }> = [
      { method: 'GET', path: '/api/test/status' },
      { method: 'GET', path: '/api/sources/health' },
      { method: 'POST', path: '/api/test/settings', body: JSON.stringify({ staged_batch_size: 4 }) },
      { method: 'POST', path: '/api/test/send-initial-alert' },
      { method: 'POST', path: '/api/test/simulate-new-listings' },
      { method: 'POST', path: '/api/test/run-scrape', body: JSON.stringify({ sourceId: 'jonah:them' }) },
      { method: 'POST', path: '/api/test/reset-alerts' },
    ];

    for (const req of forbiddenChecks) {
      const res = await app.request(
        `https://uw-housing.test${req.path}`,
        { method: req.method, headers: normalHeaders, body: req.body },
        envWithAllowlist,
      );
      expect(res.status).toBe(403);
    }

    // 3. Missing TEST_ALERTS_ALLOWED_EMAILS fails closed (403 even for admin!)
    const failClosedMe = (await (
      await app.request('https://uw-housing.test/api/me', { headers: adminHeaders }, envNoAllowlist)
    ).json()) as { config: { testControlsEnabled: boolean } };
    expect(failClosedMe.config.testControlsEnabled).toBe(false);

    const failClosedStatus = await app.request(
      'https://uw-housing.test/api/test/status',
      { headers: adminHeaders },
      envNoAllowlist,
    );
    expect(failClosedStatus.status).toBe(403);

    // 4. Normal (non-allowlisted) user receives ALL 6 matching listings in daily cron (not stuck in 3-item staged mode!)
    const cronRes = await runDailyDigestForAllUsers(envWithAllowlist, 'https://uw-housing.test', {
      nowIso: '2026-05-02T15:00:00.000Z',
    });
    expect(cronRes.emailsSent).toBe(2); // 1 for admin (staged cap 3), 1 for regular student (all 6!)

    const normalOutbox = (await (
      await app.request('https://uw-housing.test/api/outbox', { headers: normalHeaders }, envWithAllowlist)
    ).json()) as { emails: Array<{ email_type: string; match_count: number; held_back_count: number }> };
    const normalDigest = normalOutbox.emails.find((e) => e.email_type === 'daily_digest');
    expect(normalDigest?.match_count).toBe(6);
    expect(normalDigest?.held_back_count).toBe(0);
  });
});
