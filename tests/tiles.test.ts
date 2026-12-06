import { describe, expect, it, vi } from 'vitest';
import {
  groupListingsByBuilding,
  isValidCoordinate,
  selectFitBoundsGroups,
} from '../src/client/components/mapHelpers';
import type { PublicListingItem } from '../src/shared/types';
import { UW_CAMPUS_ANCHORS } from '../src/shared/uwGeo';
import type { Env } from '../src/worker/env';
import { createApp } from '../src/worker/index';

const FAKE_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const TEST_SECRET_KEY = 'fake_carto_test_secret_987654321';

function createPoisonDb(): D1Database {
  return {
    prepare() {
      throw new Error('D1 MUST NOT be queried during /api/tiles requests');
    },
    dump() {
      throw new Error('D1 MUST NOT be queried during /api/tiles requests');
    },
    batch() {
      throw new Error('D1 MUST NOT be queried during /api/tiles requests');
    },
    exec() {
      throw new Error('D1 MUST NOT be queried during /api/tiles requests');
    },
  } as unknown as D1Database;
}

describe('CARTO Tile Proxy (GET /api/tiles/:z/:x/:yFile)', () => {
  it('returns 503 with Cache-Control: no-store when CARTO_API_KEY is unconfigured', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    const app = createApp({ tileFetchImpl: mockFetch });
    const env: Env = {
      DB: createPoisonDb(),
      APP_SECRET: 'test-secret-key-for-vitest-32-bytes-minimum-length',
    };

    const res = await app.request(
      'https://uw-housing.test/api/tiles/14/2626/5718.png',
      { method: 'GET' },
      env,
    );

    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(mockFetch).not.toHaveBeenCalled();
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe('Map tiles not configured');
  });

  it('rejects invalid coordinates and filenames with 400 before any upstream fetch', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    const app = createApp({ tileFetchImpl: mockFetch });
    const env: Env = {
      DB: createPoisonDb(),
      CARTO_API_KEY: TEST_SECRET_KEY,
    };

    const badPaths = [
      '/api/tiles/21/0/0.png', // zoom > 20
      '/api/tiles/-1/0/0.png', // negative zoom
      '/api/tiles/2/4/0.png', // x >= 2^2
      '/api/tiles/2/0/4.png', // y >= 2^2
      '/api/tiles/14/2626/5718.jpg', // wrong extension
      '/api/tiles/14/2626/5718@3x.png', // unsupported scale
      '/api/tiles/14/abc/5718.png', // non-numeric x
      '/api/tiles/14/00/5718.png', // leading zero alias
    ];

    for (const path of badPaths) {
      const res = await app.request(
        `https://uw-housing.test${path}`,
        { method: 'GET' },
        env,
      );
      expect(res.status, `expected 400 for ${path}`).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('proxies valid CARTO Voyager PNG tiles (1x and @2x) anonymously without querying D1 or leaking API key', async () => {
    const capturedUrls: string[] = [];
    const capturedInits: RequestInit[] = [];

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      capturedUrls.push(String(input));
      capturedInits.push(init ?? {});
      return new Response(FAKE_PNG_BYTES, {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          ETag: '"v1-clean-tile-etag"',
        },
      });
    });

    const app = createApp({ tileFetchImpl: mockFetch });
    const env: Env = {
      DB: createPoisonDb(),
      CARTO_API_KEY: TEST_SECRET_KEY,
    };

    // Standard 1x tile with a Cookie header present — must STILL NOT touch D1!
    const res = await app.request(
      'https://uw-housing.test/api/tiles/14/2626/5718.png',
      {
        method: 'GET',
        headers: { Cookie: '__Host-uw_session=fake-session-token' },
      },
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400, s-maxage=604800');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    const bodyBytes = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(bodyBytes)).toEqual(Array.from(FAKE_PNG_BYTES));

    // Verify upstream URL & security options
    expect(capturedUrls[0]).toBe(
      `https://basemaps.cartocdn.com/rastertiles/voyager/14/2626/5718.png?key=${encodeURIComponent(TEST_SECRET_KEY)}`,
    );
    expect(capturedInits[0]?.redirect).toBe('manual');

    // Verify zero API key leakage in headers
    const allHeaderValues = Array.from(res.headers.entries())
      .map(([k, v]) => `${k}:${v}`)
      .join('\n');
    expect(allHeaderValues).not.toContain(TEST_SECRET_KEY);

    // Verify @2x retina tile + HEAD support
    const headRes = await app.request(
      'https://uw-housing.test/api/tiles/14/2626/5718@2x.png',
      { method: 'HEAD' },
      env,
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('image/png');
    expect(headRes.headers.get('cache-control')).toBe('public, max-age=86400, s-maxage=604800');
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);
    expect(capturedUrls[1]).toBe(
      `https://basemaps.cartocdn.com/rastertiles/voyager/14/2626/5718@2x.png?key=${encodeURIComponent(TEST_SECRET_KEY)}`,
    );
  });

  it('rejects CARTO watermark ETags ("wm-, W/"wm-, wm-, case-insensitive) with 502 and Cache-Control: no-store', async () => {
    const watermarkEtags = ['"wm-invalid-key-123"', 'W/"wm-expired"', 'W/"WM-UPPER"', 'wm-raw'];

    for (const etag of watermarkEtags) {
      const mockFetch = vi.fn<typeof fetch>(async () => {
        return new Response(FAKE_PNG_BYTES, {
          status: 200,
          headers: {
            'Content-Type': 'image/png',
            ETag: etag,
          },
        });
      });

      const app = createApp({ tileFetchImpl: mockFetch });
      const env: Env = {
        DB: createPoisonDb(),
        CARTO_API_KEY: TEST_SECRET_KEY,
      };

      const res = await app.request(
        'https://uw-housing.test/api/tiles/14/2626/5718.png',
        { method: 'GET' },
        env,
      );

      expect(res.status, `expected 502 for watermark ETag ${etag}`).toBe(502);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const text = await res.text();
      expect(text).not.toContain(TEST_SECRET_KEY);
    }
  });

  it('returns 502 with Cache-Control: no-store when upstream returns non-image content or errors', async () => {
    const mockFetch = vi.fn<typeof fetch>(async () => {
      return new Response('<html>blocked</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    });

    const app = createApp({ tileFetchImpl: mockFetch });
    const env: Env = {
      DB: createPoisonDb(),
      CARTO_API_KEY: TEST_SECRET_KEY,
    };

    const res = await app.request(
      'https://uw-housing.test/api/tiles/14/2626/5718.png',
      { method: 'GET' },
      env,
    );

    expect(res.status).toBe(502);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('rejects empty 0-byte upstream tile responses with 502 no-store and sets no-store on /api/tiles 404s', async () => {
    const mockFetch = vi.fn<typeof fetch>(async () => {
      return new Response(new Uint8Array(0), {
        status: 200,
        headers: { 'Content-Type': 'image/png', ETag: '"clean-empty"' },
      });
    });

    const app = createApp({ tileFetchImpl: mockFetch });
    const env: Env = {
      DB: createPoisonDb(),
      CARTO_API_KEY: TEST_SECRET_KEY,
    };

    const emptyRes = await app.request(
      'https://uw-housing.test/api/tiles/14/2626/5718.png',
      { method: 'GET' },
      env,
    );
    expect(emptyRes.status).toBe(502);
    expect(emptyRes.headers.get('cache-control')).toBe('no-store');

    const notFoundRes = await app.request(
      'https://uw-housing.test/api/tiles/invalid-route',
      { method: 'GET' },
      env,
    );
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.headers.get('cache-control')).toBe('no-store');
  });
});

function makeListing(overrides: Partial<PublicListingItem> & { id: string }): PublicListingItem {
  return {
    building_id: 'bld_test',
    building_name: 'Test Building',
    title: 'Test Studio',
    address: '4500 Brooklyn Ave NE, Seattle, WA',
    lat: 47.6615,
    lng: -122.3143,
    micro_zone: 'u_district_ave',
    micro_zone_label: 'The Ave / U-District Core',
    crosses_i5: false,
    crosses_water: false,
    distance_miles: 0.4,
    walk_mins_est: 10,
    source_id: 'test',
    source_name: 'Test Source',
    listing_url: 'https://example.com/listing',
    granularity: 'unit',
    unit_number: '101',
    housing_type: 'studio',
    pricing_basis: 'whole_unit',
    effective_rent: 1500,
    rent_min: 1500,
    rent_max: 1500,
    rent_per_bed_min: null,
    beds_min: 0,
    beds_max: 0,
    baths_min: 1,
    sqft_min: 400,
    sqft_max: 400,
    available_date: '2026-09-01',
    academic_year_tag: null,
    is_mfte: 'no',
    furnished: 'no',
    laundry: 'in_unit',
    cats_ok: 'yes',
    dogs_ok: 'no',
    parking: 'no',
    utilities_included: 'no',
    first_seen_at: '2026-05-01T00:00:00.000Z',
    last_seen_at: '2026-05-02T00:00:00.000Z',
    ...overrides,
  };
}

describe('PropertyMap helpers (coordinates, multi-unit selection, UW fitBounds)', () => {
  it('guards against malformed or non-finite coordinates', () => {
    expect(isValidCoordinate(47.6559, -122.3095)).toBe(true);
    expect(isValidCoordinate(Number.NaN, -122.3095)).toBe(false);
    expect(isValidCoordinate(47.6559, Number.POSITIVE_INFINITY)).toBe(false);
    expect(isValidCoordinate(91, -122.3)).toBe(false);
    expect(isValidCoordinate(47.6, -181)).toBe(false);
  });

  it('preserves selected unit B in a 3-unit building and filters invalid coordinates', () => {
    const items: PublicListingItem[] = [
      makeListing({ id: 'u-a', building_id: 'bld_m', effective_rent: 1500, rent_min: 1500, unit_number: 'A' }),
      makeListing({ id: 'u-b', building_id: 'bld_m', effective_rent: 1750, rent_min: 1750, unit_number: 'B' }),
      makeListing({ id: 'u-c', building_id: 'bld_m', effective_rent: 1950, rent_min: 1950, unit_number: 'C' }),
      makeListing({ id: 'u-bad', building_id: 'bld_bad', lat: Number.NaN, lng: -122.3 }),
    ];

    // With no selection, lowest-priced unit A represents the building
    const defaultGroups = groupListingsByBuilding(items, null);
    expect(defaultGroups).toHaveLength(1);
    expect(defaultGroups[0]!.listings).toHaveLength(3);
    expect(defaultGroups[0]!.hasSelected).toBe(false);
    expect(defaultGroups[0]!.primaryListing.id).toBe('u-a');
    expect(defaultGroups[0]!.displayPrice).toBe('$1,500');

    // With unit B selected, clicking the building pin keeps unit B as primaryListing
    const selectedGroups = groupListingsByBuilding(items, 'u-b');
    expect(selectedGroups).toHaveLength(1);
    expect(selectedGroups[0]!.hasSelected).toBe(true);
    expect(selectedGroups[0]!.primaryListing.id).toBe('u-b');
    expect(selectedGroups[0]!.displayPrice).toBe('$1,750');
  });

  it('excludes far-away outlier coordinates from UW-area fitBounds when UW listings exist', () => {
    const anchor = UW_CAMPUS_ANCHORS.red_square;
    const items: PublicListingItem[] = [
      makeListing({ id: 'uw-1', building_id: 'bld_uw', lat: 47.6602, lng: -122.3135 }),
      makeListing({ id: 'outlier-1', building_id: 'bld_far', lat: 47.2529, lng: -122.4443 }), // Tacoma (~30 mi away)
    ];

    const groups = groupListingsByBuilding(items, null);
    const fitGroups = selectFitBoundsGroups(groups, anchor);
    expect(fitGroups.map((g) => g.key)).toEqual(['bld_uw']);
  });
});
