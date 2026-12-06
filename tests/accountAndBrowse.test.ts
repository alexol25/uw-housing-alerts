import { describe, expect, it, vi } from 'vitest';
import type { BuildingRecord, PublicListingItem, PublicListingsResponse } from '../src/shared/types';
import { pacificDayBoundaryMs, sortPublicListings } from '../src/worker/api/listings';
import type { Env } from '../src/worker/env';
import { createApp } from '../src/worker/index';
import { upsertCanonicalListing } from '../src/worker/pipeline/dedup';
import { runDailyDigestForAllUsers } from '../src/worker/pipeline/digestRunner';
import { createTestD1 } from './helpers/sqliteD1';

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

async function seedMixedListings(db: D1Database): Promise<void> {
  const theM = (await db
    .prepare('SELECT * FROM buildings WHERE id = ?')
    .bind('bld_the_m')
    .first<BuildingRecord>())!;
  const theory = (await db
    .prepare('SELECT * FROM buildings WHERE id = ?')
    .bind('bld_theory_udistrict')
    .first<BuildingRecord>())!;
  const trailside = (await db
    .prepare('SELECT * FROM buildings WHERE id = ?')
    .bind('bld_trailside')
    .first<BuildingRecord>())!;

  // 1. Whole-unit studio at The M (in_unit laundry, cats/dogs, parking, unfurnished, $1850)
  await upsertCanonicalListing(
    db,
    { id: 'jonah:them', authority_rank: 1 },
    theM,
    {
      externalId: 'them:s1',
      listingUrl: 'https://www.themseattle.com/floorplans/s1/',
      title: 'The M — Studio A1',
      address: theM.normalized_address,
      buildingId: theM.id,
      buildingName: theM.building_name,
      granularity: 'unit',
      unitNumber: '401',
      housingType: 'studio',
      pricingBasis: 'whole_unit',
      rentMin: 1850,
      rentMax: 1850,
      rentPerBedMin: 1850,
      bedsMin: 0,
      bedsMax: 0,
      bathsMin: 1,
      sqftMin: 420,
      sqftMax: 420,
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
    '2026-05-01T10:00:00.000Z',
  );

  // 2. Whole-unit 1BR MFTE at The M ($1550)
  await upsertCanonicalListing(
    db,
    { id: 'jonah:them', authority_rank: 1 },
    theM,
    {
      externalId: 'them:mfte1',
      listingUrl: 'https://www.themseattle.com/floorplans/mfte1/',
      title: 'The M — 1BR MFTE',
      address: theM.normalized_address,
      buildingId: theM.id,
      buildingName: theM.building_name,
      granularity: 'unit',
      unitNumber: '502',
      housingType: '1br',
      pricingBasis: 'whole_unit',
      rentMin: 1550,
      rentMax: 1550,
      rentPerBedMin: 1550,
      bedsMin: 1,
      bedsMax: 1,
      bathsMin: 1,
      sqftMin: 560,
      sqftMax: 560,
      availableDate: '2026-09-05',
      academicYearTag: null,
      isMfte: 'yes',
      furnished: 'no',
      laundry: 'in_building',
      catsOk: 'yes',
      dogsOk: 'no',
      parking: 'no',
      utilitiesIncluded: 'no',
    },
    '2026-05-02T10:00:00.000Z',
  );

  // 3. Per-bed furnished suite at Theory ($1249/bed, very close to Red Square 0.14 mi)
  await upsertCanonicalListing(
    db,
    { id: 'entrata:theory', authority_rank: 1 },
    theory,
    {
      externalId: 'theory:d1',
      listingUrl: 'https://www.theoryudistrict.com/floor-plans/#unit_1',
      title: 'Theory U-District — D1 4x4 with AC',
      address: theory.normalized_address,
      buildingId: theory.id,
      buildingName: theory.building_name,
      granularity: 'floorplan',
      unitNumber: null,
      housingType: 'private_room_shared',
      pricingBasis: 'per_bed',
      rentMin: 1249,
      rentMax: 1399,
      rentPerBedMin: 1249,
      bedsMin: 4,
      bedsMax: 4,
      bathsMin: 4,
      sqftMin: 1280,
      sqftMax: 1280,
      availableDate: '2026-09-01',
      academicYearTag: null,
      isMfte: 'no',
      furnished: 'yes',
      laundry: 'in_unit',
      catsOk: 'yes',
      dogsOk: 'yes',
      parking: 'yes',
      utilitiesIncluded: 'yes',
    },
    '2026-05-03T10:00:00.000Z',
  );

  // 4. Per-bed Call-for-Price at Trailside (null rent, u_village zone, 0.66 mi)
  await upsertCanonicalListing(
    db,
    { id: 'entrata:trailside', authority_rank: 1 },
    trailside,
    {
      externalId: 'trailside:cfp',
      listingUrl: 'https://www.trailsidestudentliving.com/floor-plans/',
      title: 'Trailside — S2 Studio',
      address: trailside.normalized_address,
      buildingId: trailside.id,
      buildingName: trailside.building_name,
      granularity: 'floorplan',
      unitNumber: null,
      housingType: 'studio',
      pricingBasis: 'per_bed',
      rentMin: null,
      rentMax: null,
      rentPerBedMin: null,
      bedsMin: 0,
      bedsMax: 0,
      bathsMin: 1,
      sqftMin: 480,
      sqftMax: 480,
      availableDate: null,
      academicYearTag: null,
      isMfte: 'no',
      furnished: 'yes',
      laundry: 'in_unit',
      catsOk: 'no',
      dogsOk: 'no',
      parking: 'unknown',
      utilitiesIncluded: 'unknown',
    },
    '2026-05-04T10:00:00.000Z',
  );
}

describe('In-App Subscription Cancellation & Account Deletion', () => {
  it('supports POST /api/account/unsubscribe (blocks digests), resubscribe, and FK-safe DELETE /api/account', async () => {
    const { db } = createTestD1();
    await seedMixedListings(db);

    const env: Env = {
      DB: db,
      APP_SECRET: 'test-secret-key-for-vitest-32-bytes-minimum-length',
      APP_URL: 'https://uw-housing.test',
      EMAIL_PROVIDER: 'outbox_only',
      ENABLE_TEST_CONTROLS: 'true',
      TEST_ALERTS_ALLOWED_EMAILS: 'cancel.tester@uw.edu',
    };
    const app = createApp();

    // Sign in user
    const magicRes = await app.request(
      'https://uw-housing.test/api/auth/magic-link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'cancel.tester@uw.edu' }),
      },
      env,
    );
    const { devVerifyUrl } = (await magicRes.json()) as { devVerifyUrl: string };
    const verifyRes = await app.request(`${devVerifyUrl}&format=json`, { method: 'GET' }, env);
    const cookies = extractCookies(verifyRes);
    const authHeaders = {
      Cookie: cookieHeader(cookies),
      'X-CSRF-Token': cookies['uw_csrf']!,
      'Content-Type': 'application/json',
    };

    // Send an initial alert first so notifications_sent & email_outbox_log have child rows
    const initRes = await app.request(
      'https://uw-housing.test/api/test/send-initial-alert',
      { method: 'POST', headers: authHeaders },
      env,
    );
    expect(((await initRes.json()) as { sent: boolean }).sent).toBe(true);

    // Unsubscribe without CSRF -> 403
    const unsubNoCsrf = await app.request(
      'https://uw-housing.test/api/account/unsubscribe',
      { method: 'POST', headers: { Cookie: cookieHeader(cookies) } },
      env,
    );
    expect(unsubNoCsrf.status).toBe(403);

    // Unsubscribe with CSRF -> 200, keeps session alive, marks unsubscribed
    const unsubRes = await app.request(
      'https://uw-housing.test/api/account/unsubscribe',
      { method: 'POST', headers: authHeaders },
      env,
    );
    expect(unsubRes.status).toBe(200);
    const unsubJson = (await unsubRes.json()) as {
      ok: boolean;
      user: { status: string; unsubscribed: boolean; paused: boolean };
    };
    expect(unsubJson.ok).toBe(true);
    expect(unsubJson.user.status).toBe('unsubscribed');
    expect(unsubJson.user.unsubscribed).toBe(true);
    expect(unsubJson.user.paused).toBe(false);

    // Both daily cron and manual simulate alert skip canceled user
    const cronRes = await runDailyDigestForAllUsers(env, 'https://uw-housing.test');
    expect(cronRes.emailsSent).toBe(0);

    const simBlocked = (await (
      await app.request(
        'https://uw-housing.test/api/test/simulate-new-listings',
        { method: 'POST', headers: authHeaders },
        env,
      )
    ).json()) as { sent: boolean; reason: string };
    expect(simBlocked.sent).toBe(false);
    expect(simBlocked.reason).toBe('user_not_active');

    // Resubscribe restores active status
    const resubRes = await app.request(
      'https://uw-housing.test/api/account/resubscribe',
      { method: 'POST', headers: authHeaders },
      env,
    );
    expect(resubRes.status).toBe(200);
    const resubJson = (await resubRes.json()) as {
      ok: boolean;
      user: { status: string; unsubscribed: boolean; paused: boolean };
    };
    expect(resubJson.user.status).toBe('active');
    expect(resubJson.user.unsubscribed).toBe(false);

    // DELETE /api/account without CSRF -> 403
    const delNoCsrf = await app.request(
      'https://uw-housing.test/api/account',
      { method: 'DELETE', headers: { Cookie: cookieHeader(cookies) } },
      env,
    );
    expect(delNoCsrf.status).toBe(403);

    // DELETE /api/account with CSRF -> deletes user & all child tables cleanly + clears cookies
    const delRes = await app.request(
      'https://uw-housing.test/api/account',
      { method: 'DELETE', headers: authHeaders },
      env,
    );
    expect(delRes.status).toBe(200);
    expect(((await delRes.json()) as { ok: boolean }).ok).toBe(true);

    // Verify all tables are cleanly empty for that user
    const counts = {
      users: (await db.prepare('SELECT COUNT(*) AS c FROM users').first<{ c: number }>())?.c,
      criteria: (await db.prepare('SELECT COUNT(*) AS c FROM saved_criteria').first<{ c: number }>())?.c,
      sessions: (await db.prepare('SELECT COUNT(*) AS c FROM sessions').first<{ c: number }>())?.c,
      notifs: (await db.prepare('SELECT COUNT(*) AS c FROM notifications_sent').first<{ c: number }>())?.c,
      outbox: (await db.prepare('SELECT COUNT(*) AS c FROM email_outbox_log').first<{ c: number }>())?.c,
      tokens: (await db.prepare('SELECT COUNT(*) AS c FROM auth_tokens').first<{ c: number }>())?.c,
    };
    expect(counts).toEqual({
      users: 0,
      criteria: 0,
      sessions: 0,
      notifs: 0,
      outbox: 0,
      tokens: 0,
    });

    // Old cookie is now unauthenticated
    const meAfter = (await (
      await app.request(
        'https://uw-housing.test/api/me',
        { headers: { Cookie: cookieHeader(cookies) } },
        env,
      )
    ).json()) as { authenticated: boolean };
    expect(meAfter.authenticated).toBe(false);
  });
});

describe('Anonymous Public Property Browsing (GET /api/listings)', () => {
  it('returns all active listings unauthenticated with full filtering, sorting, pagination, and zero PII', async () => {
    const { db } = createTestD1();
    await seedMixedListings(db);

    const env: Env = {
      DB: db,
      APP_SECRET: 'test-secret-key-for-vitest-32-bytes-minimum-length',
      EMAIL_PROVIDER: 'outbox_only',
    };
    const app = createApp();

    // 1. Default anonymous load (no Cookie!) returns all 4 active listings + accurate facets
    const allRes = await app.request('https://uw-housing.test/api/listings', { method: 'GET' }, env);
    expect(allRes.status).toBe(200);
    const allData = (await allRes.json()) as PublicListingsResponse;
    expect(allData.total).toBe(4);
    expect(allData.totalActive).toBe(4);
    expect(allData.anchorId).toBe('red_square');
    expect(allData.facets).toEqual({ wholeUnitCount: 2, perBedCount: 2 });
    // price_asc puts $1249 -> $1550 -> $1850 -> null (call for price) last
    expect(allData.listings.map((l) => l.effective_rent)).toEqual([1249, 1550, 1850, null]);

    // Zero PII leaked
    const serialized = JSON.stringify(allData);
    expect(serialized).not.toContain('user_id');
    expect(serialized).not.toContain('token_hash');

    // Every listing exposes valid Seattle-area coordinates for map plotting
    for (const item of allData.listings) {
      expect(typeof item.lat).toBe('number');
      expect(typeof item.lng).toBe('number');
      expect(item.lat).toBeGreaterThan(47.4);
      expect(item.lat).toBeLessThan(47.85);
      expect(item.lng).toBeGreaterThan(-122.5);
      expect(item.lng).toBeLessThan(-122.1);
    }

    // Map batch limit up to 500 is accepted (e.g. limit=250); > 500 is rejected
    const largeLimitRes = await app.request(
      'https://uw-housing.test/api/listings?limit=250',
      { method: 'GET' },
      env,
    );
    expect(largeLimitRes.status).toBe(200);
    const largeLimitData = (await largeLimitRes.json()) as PublicListingsResponse;
    expect(largeLimitData.limit).toBe(250);
    expect(largeLimitData.listings.length).toBe(4);

    const overLimitRes = await app.request(
      'https://uw-housing.test/api/listings?limit=501',
      { method: 'GET' },
      env,
    );
    expect(overLimitRes.status).toBe(400);

    // mapTilesConfigured reflects CARTO_API_KEY presence on /api/health and /api/me (never exposing the key)
    const healthOff = (await (
      await app.request('https://uw-housing.test/api/health', { method: 'GET' }, env)
    ).json()) as { ok: boolean; mapTilesConfigured: boolean };
    expect(healthOff.ok).toBe(true);
    expect(healthOff.mapTilesConfigured).toBe(false);

    const meOff = (await (
      await app.request('https://uw-housing.test/api/me', { method: 'GET' }, env)
    ).json()) as { config: { mapTilesConfigured: boolean } };
    expect(meOff.config.mapTilesConfigured).toBe(false);

    const envWithTiles: Env = { ...env, CARTO_API_KEY: 'test_carto_key_flag_only' };
    const healthOn = (await (
      await app.request('https://uw-housing.test/api/health', { method: 'GET' }, envWithTiles)
    ).json()) as { mapTilesConfigured: boolean };
    expect(healthOn.mapTilesConfigured).toBe(true);

    const meOnRes = await app.request('https://uw-housing.test/api/me', { method: 'GET' }, envWithTiles);
    const meOnText = await meOnRes.text();
    expect(meOnText).not.toContain('test_carto_key_flag_only');
    expect((JSON.parse(meOnText) as { config: { mapTilesConfigured: boolean } }).config.mapTilesConfigured).toBe(true);

    // 2. Pricing mode filter + facets preserved
    const perBedRes = await app.request(
      'https://uw-housing.test/api/listings?pricing_mode=per_bed&include_call_for_price=false',
      { method: 'GET' },
      env,
    );
    const perBedData = (await perBedRes.json()) as PublicListingsResponse;
    expect(perBedData.total).toBe(1);
    expect(perBedData.listings[0]!.title).toContain('Theory');
    expect(perBedData.facets).toEqual({ wholeUnitCount: 2, perBedCount: 1 });

    // 3. Whole-unit + MFTE exclusion + laundry + cats/dogs + parking
    const wholeRes = await app.request(
      'https://uw-housing.test/api/listings?pricing_mode=whole_unit&include_mfte=false&laundry=in_unit&cats_ok=1&dogs_ok=true&parking_required=1',
      { method: 'GET' },
      env,
    );
    const wholeData = (await wholeRes.json()) as PublicListingsResponse;
    expect(wholeData.total).toBe(1);
    expect(wholeData.listings[0]!.unit_number).toBe('401');

    // 4. Distance + anchor alias (`uw_red_square`) + keyword search + AC filter
    const nearRes = await app.request(
      'https://uw-housing.test/api/listings?anchor_id=uw_red_square&max_distance_miles=0.3&ac_required=true&q=theory',
      { method: 'GET' },
      env,
    );
    const nearData = (await nearRes.json()) as PublicListingsResponse;
    expect(nearData.anchorId).toBe('red_square');
    expect(nearData.total).toBe(1);
    expect(nearData.listings[0]!.building_id).toBe('bld_theory_udistrict');

    // 5. Micro-zone exclusion + housing_types + sort=price_desc + pagination
    const pageRes = await app.request(
      'https://uw-housing.test/api/listings?excluded_micro_zones=u_village&housing_types=studio,1br&sort=price_desc&limit=1&offset=1',
      { method: 'GET' },
      env,
    );
    const pageData = (await pageRes.json()) as PublicListingsResponse;
    expect(pageData.total).toBe(2);
    expect(pageData.listings.length).toBe(1);
    expect(pageData.listings[0]!.effective_rent).toBe(1550);

    // 6. Invalid query rejected with 400
    const badRes = await app.request(
      'https://uw-housing.test/api/listings?min_rent=3000&max_rent=1000',
      { method: 'GET' },
      env,
    );
    expect(badRes.status).toBe(400);
  });

  it('filters GET /api/listings by published_preset (any, last_week, last_month, custom PT boundaries) and validates dates', async () => {
    const { db } = createTestD1();
    const theM = (await db
      .prepare('SELECT * FROM buildings WHERE id = ?')
      .bind('bld_the_m')
      .first<BuildingRecord>())!;

    // Pin "now" deterministically to 2026-12-06T20:00:00.000Z (12:00 PM PST on 2026-12-06)
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T20:00:00.000Z'));

    try {
      const seedWithSeenAt = async (unit: string, rent: number, firstSeenAt: string) => {
        await upsertCanonicalListing(
          db,
          { id: 'jonah:them', authority_rank: 1 },
          theM,
          {
            externalId: `them:pub-${unit}`,
            listingUrl: `https://www.themseattle.com/floorplans/${unit}/`,
            title: `Unit ${unit}`,
            address: `${theM.normalized_address}`,
            buildingId: theM.id,
            buildingName: theM.building_name,
            granularity: 'unit',
            unitNumber: unit,
            housingType: 'studio',
            pricingBasis: 'whole_unit',
            rentMin: rent,
            rentMax: rent,
            rentPerBedMin: rent,
            bedsMin: 0,
            bedsMax: 0,
            bathsMin: 1,
            sqftMin: 400,
            sqftMax: 400,
            availableDate: '2027-01-01',
            academicYearTag: null,
            isMfte: 'no',
            furnished: 'no',
            laundry: 'in_unit',
            catsOk: 'yes',
            dogsOk: 'yes',
            parking: 'yes',
            utilitiesIncluded: 'no',
          },
          firstSeenAt,
        );
      };

      // Unit A: 8:00 PM PST on Dec 5, 2026 (= 2026-12-06T04:00:00.000Z, within last 7d & on Dec 5 PT)
      await seedWithSeenAt('A', 1500, '2026-12-06T04:00:00.000Z');
      // Unit B: 11:59:59 PM PST on Dec 4, 2026 (= 2026-12-05T07:59:59.000Z, within last 7d, on Dec 4 PT)
      await seedWithSeenAt('B', 1600, '2026-12-05T07:59:59.000Z');
      // Unit C: 15 days ago (2026-11-21T18:00:00.000Z, outside 7d, within 30d)
      await seedWithSeenAt('C', 1700, '2026-11-21T18:00:00.000Z');
      // Unit D: 45 days ago (2026-10-22T18:00:00.000Z, outside 30d)
      await seedWithSeenAt('D', 1800, '2026-10-22T18:00:00.000Z');

      const env: Env = {
        DB: db,
        APP_SECRET: 'test-secret-key-for-vitest-32-bytes-minimum-length',
        EMAIL_PROVIDER: 'outbox_only',
      };
      const app = createApp();

      const getUnits = async (query: string) => {
        const res = await app.request(
          `https://uw-housing.test/api/listings?${query}`,
          { method: 'GET' },
          env,
        );
        expect(res.status).toBe(200);
        const data = (await res.json()) as PublicListingsResponse;
        for (const l of data.listings) {
          expect(typeof l.first_seen_at).toBe('string');
          expect(l.first_seen_at.length).toBeGreaterThan(10);
        }
        return data.listings.map((l) => l.unit_number);
      };

      // 1. published_preset=any returns all 4
      expect(await getUnits('published_preset=any')).toEqual(['A', 'B', 'C', 'D']);

      // 2. published_preset=last_week (rolling 7 * 24h) returns A and B
      expect(await getUnits('published_preset=last_week')).toEqual(['A', 'B']);

      // 3. published_preset=last_month (rolling 30 * 24h) returns A, B, and C
      expect(await getUnits('published_preset=last_month')).toEqual(['A', 'B', 'C']);

      // 4. Custom PT day boundary: Dec 5 PT = [2026-12-05T08:00:00.000Z, 2026-12-06T07:59:59.999Z]
      // Includes Unit A (8 PM PST Dec 5 = next day UTC!), excludes Unit B (11:59:59 PM PST Dec 4!)
      expect(
        await getUnits('published_preset=custom&published_from=2026-12-05&published_to=2026-12-05'),
      ).toEqual(['A']);

      // Verify PST (-08:00) & PDT (-07:00) helper boundaries directly
      expect(new Date(pacificDayBoundaryMs('2026-12-05', 'start')!).toISOString()).toBe(
        '2026-12-05T08:00:00.000Z',
      );
      expect(new Date(pacificDayBoundaryMs('2026-12-05', 'end')!).toISOString()).toBe(
        '2026-12-06T07:59:59.999Z',
      );
      expect(new Date(pacificDayBoundaryMs('2026-07-15', 'start')!).toISOString()).toBe(
        '2026-07-15T07:00:00.000Z',
      );
      expect(new Date(pacificDayBoundaryMs('2026-07-15', 'end')!).toISOString()).toBe(
        '2026-07-16T06:59:59.999Z',
      );

      // 5. Open-ended published_from only & published_to only (works with custom OR any)
      expect(
        await getUnits('published_preset=custom&published_from=2026-11-20'),
      ).toEqual(['A', 'B', 'C']);
      expect(
        await getUnits('published_preset=custom&published_to=2026-11-25'),
      ).toEqual(['C', 'D']);
      expect(await getUnits('published_preset=any&published_from=2026-12-05')).toEqual(['A']);

      // 6. 400 validation errors: invalid calendar date (Feb 30), malformed string, from > to
      for (const badQuery of [
        'published_preset=custom&published_from=2026-02-30',
        'published_preset=custom&published_to=not-a-date',
        'published_preset=custom&published_from=2026-12-10&published_to=2026-12-05',
      ]) {
        const badRes = await app.request(
          `https://uw-housing.test/api/listings?${badQuery}`,
          { method: 'GET' },
          env,
        );
        expect(badRes.status).toBe(400);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('sorts GET /api/listings asc & desc across price, distance, and published date with nulls always at bottom', async () => {
    const { db } = createTestD1();
    await seedMixedListings(db);

    const env: Env = {
      DB: db,
      APP_SECRET: 'test-secret-key-for-vitest-32-bytes-minimum-length',
      EMAIL_PROVIDER: 'outbox_only',
    };
    const app = createApp();

    const fetchSorted = async (sort: string) => {
      const res = await app.request(
        `https://uw-housing.test/api/listings?sort=${encodeURIComponent(sort)}`,
        { method: 'GET' },
        env,
      );
      expect(res.status).toBe(200);
      return (await res.json()) as PublicListingsResponse;
    };

    // Seeded items:
    // - Theory D1:    rent=1249, dist=0.14 mi, first_seen_at=2026-05-03
    // - The M 1BR:    rent=1550, dist=0.55 mi, first_seen_at=2026-05-02
    // - The M Studio: rent=1850, dist=0.55 mi, first_seen_at=2026-05-01
    // - Trailside:    rent=null, dist=0.66 mi, first_seen_at=2026-05-04

    // Price asc & desc (null/call-for-price stays at bottom in BOTH directions!)
    const priceAsc = await fetchSorted('price_asc');
    expect(priceAsc.listings.map((l) => l.effective_rent)).toEqual([1249, 1550, 1850, null]);

    const priceDesc = await fetchSorted('price_desc');
    expect(priceDesc.listings.map((l) => l.effective_rent)).toEqual([1850, 1550, 1249, null]);

    // Distance asc & desc
    const distAsc = await fetchSorted('distance_asc');
    expect(distAsc.listings.map((l) => l.distance_miles)).toEqual([0.14, 0.55, 0.55, 0.66]);
    // Tie-break at 0.55 mi is price_asc ($1550 before $1850)
    expect(distAsc.listings.slice(1, 3).map((l) => l.effective_rent)).toEqual([1550, 1850]);

    const distDesc = await fetchSorted('distance_desc');
    expect(distDesc.listings.map((l) => l.distance_miles)).toEqual([0.66, 0.55, 0.55, 0.14]);
    expect(distDesc.listings.slice(1, 3).map((l) => l.effective_rent)).toEqual([1550, 1850]);

    // Published desc & newest alias
    const pubDesc = await fetchSorted('published_desc');
    expect(pubDesc.listings.map((l) => l.first_seen_at.slice(0, 10))).toEqual([
      '2026-05-04',
      '2026-05-03',
      '2026-05-02',
      '2026-05-01',
    ]);
    const newestAlias = await fetchSorted('newest');
    expect(newestAlias.listings.map((l) => l.id)).toEqual(pubDesc.listings.map((l) => l.id));

    // Published asc & oldest alias
    const pubAsc = await fetchSorted('published_asc');
    expect(pubAsc.listings.map((l) => l.first_seen_at.slice(0, 10))).toEqual([
      '2026-05-01',
      '2026-05-02',
      '2026-05-03',
      '2026-05-04',
    ]);
    const oldestAlias = await fetchSorted('oldest');
    expect(oldestAlias.listings.map((l) => l.id)).toEqual(pubAsc.listings.map((l) => l.id));

    // Direct check: null/NaN distances stay at bottom in BOTH distance_asc & distance_desc
    const mk = (id: string, dist: number | null) =>
      ({
        id,
        distance_miles: dist as unknown as number,
        effective_rent: 1500,
        first_seen_at: '2026-05-01T00:00:00Z',
      }) as PublicListingItem;
    expect(
      sortPublicListings([mk('null_d', null), mk('far', 1.2), mk('near', 0.2)], 'distance_asc').map(
        (x) => x.id,
      ),
    ).toEqual(['near', 'far', 'null_d']);
    expect(
      sortPublicListings([mk('null_d', null), mk('near', 0.2), mk('far', 1.2)], 'distance_desc').map(
        (x) => x.id,
      ),
    ).toEqual(['far', 'near', 'null_d']);

    // Invalid sort value -> 400
    const badSortRes = await app.request(
      'https://uw-housing.test/api/listings?sort=random_invalid',
      { method: 'GET' },
      env,
    );
    expect(badSortRes.status).toBe(400);
  });
});
