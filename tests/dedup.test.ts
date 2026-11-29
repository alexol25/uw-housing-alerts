import { describe, expect, it } from 'vitest';
import type { ScrapedListing } from '../src/shared/schemas';
import type { BuildingRecord, CanonicalListingRecord } from '../src/shared/types';
import {
  reconcileStaleListings,
  upsertCanonicalListing,
} from '../src/worker/pipeline/dedup';
import { resolveOrCreateBuilding } from '../src/worker/pipeline/geocode';
import { runSingleSourceScrape } from '../src/worker/pipeline/scrapeRunner';
import {
  buildTier1DedupKey,
  normalizeAddressAndUnit,
} from '../src/worker/pipeline/normalize';
import { createTestD1 } from './helpers/sqliteD1';

const TEST_BUILDING: BuildingRecord = {
  id: 'bld_test_5030',
  normalized_address: '5030 19TH AVE NE, SEATTLE, WA 98105',
  building_name: '5030 19th House',
  lat: 47.6656,
  lng: -122.3075,
  micro_zone: 'greek_row',
  crosses_i5: 0,
  crosses_water: 0,
  dist_red_square_mi: 0.68,
  walk_mins_est: 14,
};

function makeScraped(overrides: Partial<ScrapedListing> = {}): ScrapedListing {
  return {
    externalId: 'uwrents:5030a',
    listingUrl: 'https://uwrents.com/portfolio-items/5030-19th-ave-ne-unit-a/',
    title: '5030 19th Ave NE Unit A',
    address: '5030 19th Ave NE Unit A, Seattle, WA 98105',
    granularity: 'unit',
    unitNumber: 'A',
    housingType: '4br_plus',
    pricingBasis: 'whole_unit',
    rentMin: 4200,
    rentMax: 4200,
    rentPerBedMin: 1050,
    bedsMin: 4,
    bedsMax: 4,
    bathsMin: 2,
    sqftMin: 1600,
    sqftMax: 1600,
    availableDate: '2026-09-01',
    academicYearTag: '2026-2027',
    isMfte: 'unknown',
    furnished: 'unknown',
    laundry: 'in_unit',
    catsOk: 'unknown',
    dogsOk: 'unknown',
    parking: 'yes',
    utilitiesIncluded: 'unknown',
    ...overrides,
  };
}

describe('Address Normalization, 3-Tier Dedup & 2-Miss Stale Reconciliation', () => {
  it('collapses "5030 19th Ave NE Unit A" and "5030 19TH AVE NE #A" to identical Tier-1 key', async () => {
    const a = normalizeAddressAndUnit('5030 19th Avenue Northeast Unit A, Seattle, WA 98105');
    const b = normalizeAddressAndUnit('5030 19TH AVE NE #A, Seattle, WA 98105');

    expect(a.normalizedAddress).toBe('5030 19TH AVE NE, SEATTLE, WA 98105');
    expect(b.normalizedAddress).toBe('5030 19TH AVE NE, SEATTLE, WA 98105');
    expect(a.unitNumber).toBe('A');
    expect(b.unitNumber).toBe('A');

    const keyA = await buildTier1DedupKey({
      normalizedAddress: a.normalizedAddress,
      unitNumber: a.unitNumber,
      pricingBasis: 'whole_unit',
    });
    const keyB = await buildTier1DedupKey({
      normalizedAddress: b.normalizedAddress,
      unitNumber: b.unitNumber,
      pricingBasis: 'whole_unit',
    });
    expect(keyA).toBe(keyB);
  });

  it('dedups Tier 1 exact units across sources and preserves Rank 1 authority rent while backfilling unknown metadata', async () => {
    const { db } = createTestD1();
    await db
      .prepare(
        `INSERT INTO buildings (id, normalized_address, building_name, lat, lng, micro_zone, crosses_i5, crosses_water, dist_red_square_mi, walk_mins_est)
         VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
      )
      .bind(
        TEST_BUILDING.id,
        TEST_BUILDING.normalized_address,
        TEST_BUILDING.building_name,
        TEST_BUILDING.lat,
        TEST_BUILDING.lng,
        TEST_BUILDING.micro_zone,
        TEST_BUILDING.dist_red_square_mi,
        TEST_BUILDING.walk_mins_est,
      )
      .run();

    // Rank 1 direct PM source inserts listing (catsOk = unknown)
    const first = await upsertCanonicalListing(
      db,
      { id: 'uwrents', authority_rank: 1 },
      TEST_BUILDING,
      makeScraped({ rentMin: 4200, catsOk: 'unknown' }),
    );
    expect(first.action).toBe('inserted');

    // Rank 3 secondary source reports same unit with #A, stale rent $4,100, and catsOk='yes'
    await db
      .prepare(
        `INSERT INTO sources (id, name, adapter_type, authority_rank, base_url, config_json, enabled)
         VALUES ('secondary_agg', 'Secondary', 'appfolio_ssr', 3, 'https://cornellandassociates.appfolio.com/listings', '{}', 1)`,
      )
      .run();

    const second = await upsertCanonicalListing(
      db,
      { id: 'secondary_agg', authority_rank: 3 },
      TEST_BUILDING,
      makeScraped({
        externalId: 'sec:5030a',
        address: '5030 19TH AVE NE #A, Seattle, WA 98105',
        unitNumber: '#A',
        rentMin: 4100,
        catsOk: 'yes',
      }),
    );

    expect(second.canonicalId).toBe(first.canonicalId);
    expect(second.action).toBe('deduped_tier1');

    const row = await db
      .prepare('SELECT * FROM canonical_listings WHERE id = ?')
      .bind(first.canonicalId)
      .first<CanonicalListingRecord>();

    // Rank 1 rent preserved, unknown catsOk backfilled from Rank 3
    expect(row?.rent_min).toBe(4200);
    expect(row?.primary_source_id).toBe('uwrents');
    expect(row?.cats_ok).toBe('yes');
  });

  it('dedups Tier 2 unit-less floorplans within same building and suppresses Tier 3 floorplan summaries when unit exists', async () => {
    const { db } = createTestD1();
    const building = await db
      .prepare('SELECT * FROM buildings WHERE id = ?')
      .bind('bld_the_m')
      .first<BuildingRecord>();
    expect(building).not.toBeNull();

    // Tier 2: unit-less floorplan from Jonah, then another unit-less entry with slightly different title & rent within 5%
    const fp1 = await upsertCanonicalListing(
      db,
      { id: 'jonah:them', authority_rank: 1 },
      building!,
      makeScraped({
        externalId: 'jonah:s1',
        title: 'The M — Studio Plan A',
        address: building!.normalized_address,
        granularity: 'floorplan',
        unitNumber: null,
        housingType: 'studio',
        bedsMin: 0,
        bathsMin: 1,
        rentMin: 1850,
        sqftMin: 415,
      }),
    );
    expect(fp1.action).toBe('inserted');

    const fp2 = await upsertCanonicalListing(
      db,
      { id: 'appfolio:cornell', authority_rank: 1 },
      building!,
      makeScraped({
        externalId: 'cornell:the-m-studio',
        title: 'The M Urban Studio Layout',
        address: building!.normalized_address,
        granularity: 'floorplan',
        unitNumber: null,
        housingType: 'studio',
        bedsMin: 0,
        bathsMin: 1,
        rentMin: 1890, // within ±5%
        sqftMin: 420, // within ±5%
      }),
    );
    expect(fp2.canonicalId).toBe(fp1.canonicalId);
    expect(fp2.action).toBe('deduped_tier2');

    // Tier 3: Insert an explicit unit-level 1BR, then ensure floorplan summary for 1BR is suppressed
    const unit1br = await upsertCanonicalListing(
      db,
      { id: 'jonah:them', authority_rank: 1 },
      building!,
      makeScraped({
        externalId: 'jonah:unit412',
        title: 'The M #412',
        address: `${building!.normalized_address}`,
        granularity: 'unit',
        unitNumber: '412',
        housingType: '1br',
        bedsMin: 1,
        bathsMin: 1,
        rentMin: 2150,
      }),
    );
    expect(unit1br.action).toBe('inserted');

    const summary1br = await upsertCanonicalListing(
      db,
      { id: 'appfolio:cornell', authority_rank: 1 },
      building!,
      makeScraped({
        externalId: 'cornell:1br-summary',
        title: 'The M 1BR Range Summary',
        address: building!.normalized_address,
        granularity: 'floorplan',
        unitNumber: null,
        housingType: '1br',
        bedsMin: 1,
        bathsMin: 1,
        rentMin: 2450, // outside Tier 2 tolerance, caught by Tier 3 unit-sibling suppression
      }),
    );
    expect(summary1br.action).toBe('suppressed_tier3');
    expect(summary1br.canonicalId).toBe(unit1br.canonicalId);
  });

  it('applies 2-miss stale detection and freezes active listings on unhealthy/anomaly runs', async () => {
    const { db } = createTestD1();
    const building = await db
      .prepare('SELECT * FROM buildings WHERE id = ?')
      .bind('bld_muriels_landing')
      .first<BuildingRecord>();

    const ins = await upsertCanonicalListing(
      db,
      { id: 'jonah:muriels', authority_rank: 1 },
      building!,
      makeScraped({
        externalId: 'muriels:101',
        title: 'Muriel Studio 101',
        address: building!.normalized_address,
        unitNumber: '101',
        housingType: 'studio',
        bedsMin: 0,
        rentMin: 1550,
      }),
    );

    // Unhealthy run (error or zero-result anomaly) -> FREEZES listing!
    const frozen = await reconcileStaleListings(db, 'jonah:muriels', new Set(), false);
    expect(frozen.frozen).toBe(true);
    let row = await db
      .prepare('SELECT status, consecutive_misses FROM canonical_listings WHERE id = ?')
      .bind(ins.canonicalId)
      .first<{ status: string; consecutive_misses: number }>();
    expect(row?.status).toBe('active');
    expect(row?.consecutive_misses).toBe(0);

    // Miss #1 on healthy run -> missing_pending
    const miss1 = await reconcileStaleListings(db, 'jonah:muriels', new Set(), true);
    expect(miss1.markedPending).toBe(1);
    row = await db
      .prepare('SELECT status, consecutive_misses FROM canonical_listings WHERE id = ?')
      .bind(ins.canonicalId)
      .first<{ status: string; consecutive_misses: number }>();
    expect(row?.status).toBe('missing_pending');
    expect(row?.consecutive_misses).toBe(1);

    // Miss #2 on healthy run -> inactive_likely_rented
    const miss2 = await reconcileStaleListings(db, 'jonah:muriels', new Set(), true);
    expect(miss2.markedInactive).toBe(1);
    row = await db
      .prepare('SELECT status, consecutive_misses FROM canonical_listings WHERE id = ?')
      .bind(ins.canonicalId)
      .first<{ status: string; consecutive_misses: number }>();
    expect(row?.status).toBe('inactive_likely_rented');
    expect(row?.consecutive_misses).toBe(2);
  });

  it('caps remote geocode lookups per scrape run and emits a deferral warning without timing out', async () => {
    const { db } = createTestD1();
    let geocodeCalls = 0;

    // 3 uncached AppFolio listings with NO embedded lat/lng -> triggers remote geocoder
    const appfolioHtml = `
      <div id="listing_1" class="listing-item js-listing-item">
        <h2 class="listing-item__title"><a class="js-link-to-detail" href="/listings/detail/1">House 1</a></h2>
        <span class="js-listing-address">4710 17th Ave NE, Seattle, WA 98105</span>
        <dl><dt>RENT</dt><dd>$2,400</dd><dt>BED / BATH</dt><dd>2 bd / 1 ba</dd></dl>
      </div>
      <div id="listing_2" class="listing-item js-listing-item">
        <h2 class="listing-item__title"><a class="js-link-to-detail" href="/listings/detail/2">House 2</a></h2>
        <span class="js-listing-address">4714 17th Ave NE, Seattle, WA 98105</span>
        <dl><dt>RENT</dt><dd>$2,500</dd><dt>BED / BATH</dt><dd>2 bd / 1 ba</dd></dl>
      </div>
      <div id="listing_3" class="listing-item js-listing-item">
        <h2 class="listing-item__title"><a class="js-link-to-detail" href="/listings/detail/3">House 3</a></h2>
        <span class="js-listing-address">4718 17th Ave NE, Seattle, WA 98105</span>
        <dl><dt>RENT</dt><dd>$2,600</dd><dt>BED / BATH</dt><dd>2 bd / 1 ba</dd></dl>
      </div>
    `;

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('appfolio.com')) {
        return new Response(appfolioHtml, { status: 200 });
      }
      if (url.includes('geocoding.geo.census.gov')) {
        geocodeCalls += 1;
        return new Response(
          JSON.stringify({
            result: {
              addressMatches: [{ coordinates: { x: -122.3095, y: 47.6632 } }],
            },
          }),
          { status: 200 },
        );
      }
      return new Response('', { status: 404 });
    };

    const run1 = await runSingleSourceScrape(db, 'appfolio:udistricthousing', {
      fetchImpl: mockFetch,
      maxRemoteGeocodes: 2,
    });

    expect(geocodeCalls).toBe(2);
    expect(run1.valid).toBe(2);
    expect(run1.warnings.some((w) => w.includes('Deferred 1 uncached address'))).toBe(true);

    // Second run uses D1 cache for first 2 buildings and geocodes the 3rd!
    const run2 = await runSingleSourceScrape(db, 'appfolio:udistricthousing', {
      fetchImpl: mockFetch,
      maxRemoteGeocodes: 2,
    });
    expect(geocodeCalls).toBe(3);
    expect(run2.valid).toBe(3);
    expect(run2.warnings).toEqual([]);

    // Direct budget unit check on resolveOrCreateBuilding
    const budget = { remaining: 0, deferred: 0 };
    const skipped = await resolveOrCreateBuilding(
      db,
      { address: '9999 Uncached Way NE, Seattle, WA 98105' },
      { fetchImpl: mockFetch, remoteGeocodeBudget: budget },
    );
    expect(skipped).toBeNull();
    expect(budget.deferred).toBe(1);
  });
});
