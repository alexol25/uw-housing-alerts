import { describe, expect, it } from 'vitest';
import { criteriaInputSchema } from '../src/shared/schemas';
import type { ListingWithBuilding, SavedCriteria } from '../src/shared/types';
import { type Env, resolveEmailProviderMode } from '../src/worker/env';
import { matchListingsForCriteria } from '../src/worker/pipeline/matcher';

function makeListing(overrides: Partial<ListingWithBuilding> = {}): ListingWithBuilding {
  return {
    id: 'lst_1',
    building_id: 'bld_the_m',
    dedup_tier1_key: 'k1',
    primary_source_id: 'jonah:them',
    primary_url: 'https://www.themseattle.com/floorplans/',
    title: 'The M — Studio A1',
    granularity: 'floorplan',
    unit_number: null,
    housing_type: 'studio',
    pricing_basis: 'whole_unit',
    rent_min: 1825,
    rent_max: 1950,
    rent_per_bed_min: 1825,
    beds_min: 0,
    beds_max: 0,
    baths_min: 1,
    sqft_min: 410,
    sqft_max: 430,
    available_date: '2026-09-01',
    academic_year_tag: null,
    is_mfte: 'no',
    furnished: 'no',
    laundry: 'in_unit',
    cats_ok: 'yes',
    dogs_ok: 'yes',
    parking: 'yes',
    utilities_included: 'no',
    status: 'active',
    consecutive_misses: 0,
    content_hash: 'h1',
    first_seen_at: '2026-05-01T00:00:00Z',
    last_seen_at: '2026-05-01T00:00:00Z',
    building_name: 'The M Seattle',
    normalized_address: '4700 BROOKLYN AVE NE, SEATTLE, WA 98105',
    lat: 47.6632,
    lng: -122.3143,
    micro_zone: 'u_district_ave',
    crosses_i5: 0,
    crosses_water: 0,
    dist_red_square_mi: 0.55,
    walk_mins_est: 11,
    ...overrides,
  };
}

function makeCriteria(overrides: Partial<SavedCriteria> = {}): SavedCriteria {
  return {
    id: 'crt_1',
    user_id: 'usr_1',
    active: true,
    campus_anchor: 'red_square',
    max_distance_miles: 1.0,
    excluded_micro_zones: [],
    pricing_mode: 'whole_unit',
    min_rent: 1000,
    max_rent: 2400,
    max_rent_per_bed: 1500,
    housing_types: ['micro_studio', 'studio', '1br', '2br', 'private_room_shared'],
    move_in_earliest: '2026-08-25',
    move_in_latest: '2026-09-25',
    move_in_buffer_days: 14,
    req_laundry: 'any',
    req_cats_ok: false,
    req_dogs_ok: false,
    req_furnished: 'any',
    include_mfte: true,
    include_call_for_price: false,
    strict_mode: false,
    muted_building_ids: [],
    excluded_keywords: [],
    updated_at: '2026-05-01T00:00:00Z',
    ...overrides,
  };
}

describe('UW Housing Matcher Engine', () => {
  it('strictly separates Whole-Unit vs Per-Bed pricing modes (zero cross-contamination)', () => {
    const wholeUnitStudio = makeListing({
      id: 'lst_whole',
      pricing_basis: 'whole_unit',
      rent_min: 1850,
    });
    const perBedTower = makeListing({
      id: 'lst_perbed',
      building_id: 'bld_theory_udistrict',
      title: 'Theory U-District 4x4',
      pricing_basis: 'per_bed',
      housing_type: 'private_room_shared',
      rent_min: 1249,
      rent_per_bed_min: 1249,
    });

    const wholeMatches = matchListingsForCriteria(
      [wholeUnitStudio, perBedTower],
      makeCriteria({ pricing_mode: 'whole_unit', max_rent: 2500 }),
    );
    expect(wholeMatches.map((m) => m.listing.id)).toEqual(['lst_whole']);

    const perBedMatches = matchListingsForCriteria(
      [wholeUnitStudio, perBedTower],
      makeCriteria({ pricing_mode: 'per_bed', max_rent_per_bed: 1500 }),
    );
    expect(perBedMatches.map((m) => m.listing.id)).toEqual(['lst_perbed']);
  });

  it('classifies unknown pet/laundry metadata as Likely (unless strict_mode=true) and hard-excludes explicit contradictions', () => {
    const exactUnit = makeListing({
      id: 'lst_exact',
      cats_ok: 'yes',
      laundry: 'in_unit',
      rent_min: 2000,
    });
    const unknownUnit = makeListing({
      id: 'lst_unknown',
      cats_ok: 'unknown',
      laundry: 'unknown',
      rent_min: 1700,
    });
    const noPetsUnit = makeListing({
      id: 'lst_nopets',
      cats_ok: 'no',
      laundry: 'in_unit',
      rent_min: 1600,
    });

    // Non-strict: exact comes first even though unknown is cheaper; noPets is hard-excluded
    const normal = matchListingsForCriteria(
      [unknownUnit, noPetsUnit, exactUnit],
      makeCriteria({ req_cats_ok: true, req_laundry: 'in_unit', strict_mode: false }),
    );
    expect(normal.map((m) => [m.listing.id, m.tier])).toEqual([
      ['lst_exact', 'exact'],
      ['lst_unknown', 'likely'],
    ]);
    expect(normal[1]!.unknownSignals).toContain('cats_ok');
    expect(normal[1]!.unknownSignals).toContain('laundry');

    // Strict mode: unknown metadata is excluded
    const strict = matchListingsForCriteria(
      [unknownUnit, noPetsUnit, exactUnit],
      makeCriteria({ req_cats_ok: true, req_laundry: 'in_unit', strict_mode: true }),
    );
    expect(strict.map((m) => m.listing.id)).toEqual(['lst_exact']);
  });

  it('hard-excludes muted buildings, excluded micro-zones, and MFTE units when include_mfte=false', () => {
    const valid = makeListing({ id: 'lst_ok' });
    const muted = makeListing({ id: 'lst_muted', building_id: 'bld_muted_1' });
    const westI5 = makeListing({
      id: 'lst_west_i5',
      micro_zone: 'wallingford_west_i5',
      lat: 47.661,
      lng: -122.326,
    });
    const mfte = makeListing({ id: 'lst_mfte', is_mfte: 'yes' });

    const matches = matchListingsForCriteria(
      [valid, muted, westI5, mfte],
      makeCriteria({
        muted_building_ids: ['bld_muted_1'],
        excluded_micro_zones: ['wallingford_west_i5'],
        include_mfte: false,
      }),
    );

    expect(matches.map((m) => m.listing.id)).toEqual(['lst_ok']);
  });

  it('validates min_rent against max_rent_per_bed in per_bed mode (not hidden max_rent)', () => {
    const validPerBed = criteriaInputSchema.safeParse({
      pricing_mode: 'per_bed',
      min_rent: 1200,
      max_rent: 900, // hidden whole-unit value should NOT block per_bed mode
      max_rent_per_bed: 1500,
      housing_types: ['private_room_shared'],
    });
    expect(validPerBed.success).toBe(true);

    const invalidPerBed = criteriaInputSchema.safeParse({
      pricing_mode: 'per_bed',
      min_rent: 1600,
      max_rent: 2800,
      max_rent_per_bed: 1500,
      housing_types: ['private_room_shared'],
    });
    expect(invalidPerBed.success).toBe(false);
  });

  it('resolves EMAIL_PROVIDER=auto to resend when RESEND_API_KEY is present and outbox_only otherwise', () => {
    const baseEnv = { DB: {} as D1Database } as Env;
    expect(resolveEmailProviderMode({ ...baseEnv, EMAIL_PROVIDER: 'auto' })).toBe('outbox_only');
    expect(
      resolveEmailProviderMode({ ...baseEnv, EMAIL_PROVIDER: 'auto', RESEND_API_KEY: 're_test_123' }),
    ).toBe('resend');
    expect(
      resolveEmailProviderMode({
        ...baseEnv,
        EMAIL_PROVIDER: 'outbox_only',
        RESEND_API_KEY: 're_test_123',
      }),
    ).toBe('outbox_only');
  });
});
