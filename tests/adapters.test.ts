import { describe, expect, it } from 'vitest';
import { parseAppFolioHtml } from '../src/worker/adapters/appfolio';
import { parseEntrataFloorPlansHtml } from '../src/worker/adapters/entrata';
import { parseJonahFloorPlansHtml } from '../src/worker/adapters/jonah';
import { parseTripalinkNextHtml } from '../src/worker/adapters/tripalink';
import {
  parseUwRentsAllPropertiesHtml,
  parseUwRentsDetailHtml,
  uwRentsAdapter,
} from '../src/worker/adapters/uwrents';
import { isUrlAllowed, safeFetch } from '../src/worker/security/safeFetch';
import {
  APPFOLIO_ARBOREAL_HTML,
  ENTRATA_THEORY_HTML,
  ENTRATA_THEORY_LIVE_HTML,
  ENTRATA_TRAILSIDE_LIVE_HTML,
  JONAH_MURIELS_LIVE_JSONLD_HTML,
  JONAH_THE_M_HTML,
  TRIPALINK_NEXT_HTML,
  UWRENTS_ALL_PROPERTIES_HTML,
  UWRENTS_DETAIL_NORMAL_HTML,
  UWRENTS_DETAIL_QUIRKY_RENT_HTML,
  UWRENTS_DETAIL_UNAVAILABLE_HTML,
  UWRENTS_INDEX_FIXTURE,
} from './fixtures/sources';

const FIXED_NOW = new Date('2026-05-01T12:00:00Z');

describe('Direct UW Housing Source Adapters', () => {
  it('parses uwrents.com normal listing, sanitizes negative rent typo, and skips unavailable properties', () => {
    const normal = parseUwRentsDetailHtml(
      UWRENTS_INDEX_FIXTURE[0]!,
      UWRENTS_DETAIL_NORMAL_HTML,
      FIXED_NOW,
    );
    expect(normal.available).toBe(true);
    expect(normal.listing).not.toBeNull();
    expect(normal.listing?.pricingBasis).toBe('whole_unit');
    expect(normal.listing?.rentMin).toBe(4200);
    expect(normal.listing?.rentPerBedMin).toBe(1050);
    expect(normal.listing?.unitNumber).toBe('A');
    expect(normal.listing?.bedsMin).toBe(4);
    expect(normal.listing?.laundry).toBe('in_unit');
    expect(normal.listing?.catsOk).toBe('no');
    expect(normal.listing?.availableDate).toBe('2026-09-01');
    expect(normal.listing?.academicYearTag).toBe('2026-2027');

    // Quirky "$ -4 /month" typo is sanitized to null with warning (never negative!)
    const quirky = parseUwRentsDetailHtml(
      UWRENTS_INDEX_FIXTURE[1]!,
      UWRENTS_DETAIL_QUIRKY_RENT_HTML,
      FIXED_NOW,
    );
    expect(quirky.available).toBe(true);
    expect(quirky.listing?.rentMin).toBeNull();
    expect(quirky.warnings.length).toBeGreaterThan(0);

    // Unavailable for 2026-2027 and 2027-2028 is skipped cleanly
    const leased = parseUwRentsDetailHtml(
      UWRENTS_INDEX_FIXTURE[2]!,
      UWRENTS_DETAIL_UNAVAILABLE_HTML,
      FIXED_NOW,
    );
    expect(leased.available).toBe(false);
    expect(leased.listing).toBeNull();
  });

  it('caps uwrents detail fetches per run via cursor and respects modified diffing', async () => {
    const fetchedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchedUrls.push(url);
      if (url.includes('wp-json')) {
        return new Response(JSON.stringify(UWRENTS_INDEX_FIXTURE), { status: 200 });
      }
      if (url.includes('5030-19th')) {
        return new Response(UWRENTS_DETAIL_NORMAL_HTML, { status: 200 });
      }
      return new Response(UWRENTS_DETAIL_QUIRKY_RENT_HTML, { status: 200 });
    };

    const res = await uwRentsAdapter.fetchAndParse(
      {
        sourceId: 'uwrents',
        adapterType: 'uwrents_wp',
        baseUrl: 'https://uwrents.com/wp-json/wp/v2/avada_portfolio?per_page=100',
        config: { maxDetailsPerRun: 2 },
        cursor: null,
      },
      { fetchImpl: mockFetch, politeDelayMs: 0, now: FIXED_NOW },
    );

    expect(res.partialSweep).toBe(true);
    expect(res.rawCount).toBe(2);
    expect(fetchedUrls.length).toBe(3); // 1 index + 2 detail fetches
    expect(res.listings.length).toBe(2);
  });

  it('parses AppFolio SSR HTML, tags micro_studio on Arboreal, and geo-filters >1.25 mi listings', () => {
    const parsed = parseAppFolioHtml(APPFOLIO_ARBOREAL_HTML, {
      sourceId: 'appfolio:arboreal',
      baseUrl: 'https://arboreal.appfolio.com/listings',
      detectMicroStudio: true,
      maxDistanceMiles: 1.25,
      now: FIXED_NOW,
    });

    expect(parsed.rawCount).toBe(2);
    // Ballard listing (> 3.5 mi away) excluded, Strada aPodment kept
    expect(parsed.listings.length).toBe(1);
    const strada = parsed.listings[0]!;
    expect(strada.housingType).toBe('micro_studio');
    expect(strada.pricingBasis).toBe('whole_unit');
    expect(strada.rentMin).toBe(995);
    expect(strada.unitNumber).toBe('304');
    expect(strada.catsOk).toBe('yes');
    expect(strada.dogsOk).toBe('no');
    expect(strada.laundry).toBe('in_building');
    expect(strada.utilitiesIncluded).toBe('yes');
    expect(strada.availableDate).toBe('2026-05-01');
  });

  it('parses Entrata WP SSR floorplans as per_bed and skips sold-out plans', () => {
    const parsed = parseEntrataFloorPlansHtml(ENTRATA_THEORY_HTML, {
      sourceId: 'entrata:theory',
      baseUrl: 'https://www.theoryudistrict.com/floor-plans/',
      buildingId: 'bld_theory_udistrict',
      buildingName: 'Theory U-District',
      address: '4040 15th Ave NE, Seattle, WA 98105',
      furnished: 'yes',
      now: FIXED_NOW,
    });

    expect(parsed.listings.length).toBe(2);
    const studio = parsed.listings.find((l) => l.externalId.endsWith('studio-s1'))!;
    const shared = parsed.listings.find((l) => l.externalId.endsWith('4x4-d1'))!;

    expect(studio.pricingBasis).toBe('per_bed');
    expect(studio.housingType).toBe('studio');
    expect(studio.rentMin).toBe(1695);
    expect(studio.rentPerBedMin).toBe(1695);

    expect(shared.pricingBasis).toBe('per_bed');
    expect(shared.housingType).toBe('private_room_shared');
    expect(shared.rentMin).toBe(1249);
    expect(shared.rentMax).toBe(1399);
    expect(shared.furnished).toBe('yes');
  });

  it('parses Jonah Digital Schema.org JSON-LD as whole_unit and detects MFTE + skips OutOfStock', () => {
    const parsed = parseJonahFloorPlansHtml(JONAH_THE_M_HTML, {
      sourceId: 'jonah:them',
      baseUrl: 'https://www.themseattle.com/floorplans/',
      buildingId: 'bld_the_m',
      buildingName: 'The M Seattle',
      address: '4700 Brooklyn Ave NE, Seattle, WA 98105',
      now: FIXED_NOW,
    });

    expect(parsed.listings.length).toBe(2);
    const studio = parsed.listings.find((l) => l.externalId.endsWith('m-studio-a'))!;
    const mfte1br = parsed.listings.find((l) => l.externalId.endsWith('m-1br-b1'))!;

    expect(studio.pricingBasis).toBe('whole_unit');
    expect(studio.rentMin).toBe(1825);
    expect(studio.rentMax).toBe(1975);
    expect(studio.laundry).toBe('in_unit');
    expect(studio.catsOk).toBe('yes');
    expect(studio.dogsOk).toBe('yes');

    expect(mfte1br.isMfte).toBe('yes');
    expect(mfte1br.housingType).toBe('1br');
  });

  it('parses Tripalink __NEXT_DATA__, separates coLiving per_bed vs studio whole_unit, and geo-filters Bellevue', () => {
    const parsed = parseTripalinkNextHtml(TRIPALINK_NEXT_HTML, {
      sourceId: 'tripalink:seattle',
      baseUrl: 'https://tripalink.com/apartments/seattle',
      maxDistanceMiles: 1.25,
      now: FIXED_NOW,
    });

    expect(parsed.rawCount).toBe(3);
    expect(parsed.listings.length).toBe(2);

    const coliving = parsed.listings.find((l) => l.externalId.endsWith('50000032'))!;
    const studio = parsed.listings.find((l) => l.externalId.endsWith('10000244'))!;

    expect(coliving.pricingBasis).toBe('per_bed');
    expect(coliving.housingType).toBe('private_room_shared');
    expect(coliving.rentPerBedMin).toBe(799);
    expect(coliving.furnished).toBe('yes');
    expect(coliving.laundry).toBe('in_unit');

    expect(studio.pricingBasis).toBe('whole_unit');
    expect(studio.housingType).toBe('studio');
    expect(studio.rentMin).toBe(1149);
  });

  it('parses live Theory (.floor-plan-box), live Trailside (<section.content-image> stripping <del>), live Jonah isPlanForApartment units, and uwrents /all-properties/ fallback', async () => {
    // 1. Live Theory markup
    const theory = parseEntrataFloorPlansHtml(ENTRATA_THEORY_LIVE_HTML, {
      sourceId: 'entrata:theory',
      baseUrl: 'https://www.theoryudistrict.com/floor-plans/',
      buildingId: 'bld_theory_udistrict',
      buildingName: 'Theory U-District',
      address: '4040 15th Ave NE, Seattle, WA 98105',
      furnished: 'yes',
      now: FIXED_NOW,
    });
    expect(theory.listings.length).toBe(2);
    expect(theory.listings[0]!.pricingBasis).toBe('per_bed');
    expect(theory.listings[0]!.rentMin).toBe(2149);
    expect(theory.listings[0]!.sqftMin).toBe(385);
    expect(theory.listings[1]!.rentMin).toBe(1249);
    expect(theory.listings[1]!.bedsMin).toBe(4);

    // 2. Live Trailside markup (ignores crossed-out <del>$2,607</del>, uses $2,524)
    const trailside = parseEntrataFloorPlansHtml(ENTRATA_TRAILSIDE_LIVE_HTML, {
      sourceId: 'entrata:trailside',
      baseUrl: 'https://www.trailsidestudentliving.com/floor-plans/',
      buildingId: 'bld_trailside',
      buildingName: 'Trailside Student Living',
      address: '4801 24th Ave NE, Seattle, WA 98105',
      furnished: 'yes',
      now: FIXED_NOW,
    });
    expect(trailside.listings.length).toBe(2);
    expect(trailside.listings[0]!.pricingBasis).toBe('per_bed');
    expect(trailside.listings[0]!.rentMin).toBe(2524);
    expect(trailside.listings[1]!.rentMin).toBe(1349);
    expect(trailside.listings[1]!.bedsMin).toBe(4);

    // 3. Live Jonah CollectionPage.itemListElement.isPlanForApartment (preserves distinct unitNumber!)
    const muriels = parseJonahFloorPlansHtml(JONAH_MURIELS_LIVE_JSONLD_HTML, {
      sourceId: 'jonah:muriels',
      baseUrl: 'https://www.murielslanding.com/floorplans/',
      buildingId: 'bld_muriels_landing',
      buildingName: "Muriel's Landing",
      address: '5240 University Way NE, Seattle, WA 98105',
      now: FIXED_NOW,
    });
    expect(muriels.listings.length).toBe(2); // MB2 (0 available) skipped; #514 and #615 preserved!
    expect(muriels.listings.map((l) => l.unitNumber)).toEqual(['514', '615']);
    expect(muriels.listings[0]!.granularity).toBe('unit');
    expect(muriels.listings[0]!.rentMin).toBe(1210);
    expect(muriels.listings[0]!.availableDate).toBe('2026-10-19');
    expect(muriels.listings[0]!.catsOk).toBe('yes');
    expect(muriels.listings[0]!.dogsOk).toBe('yes');

    // 4. uwrents /all-properties/ fallback parser (handles zero-width spaces & negative typo)
    const uwrAll = parseUwRentsAllPropertiesHtml(UWRENTS_ALL_PROPERTIES_HTML);
    expect(uwrAll.listings.length).toBe(2);
    expect(uwrAll.listings[0]!.rentMin).toBe(4200);
    expect(uwrAll.listings[0]!.bedsMin).toBe(4);
    expect(uwrAll.listings[1]!.rentMin).toBeNull();
    expect(uwrAll.warnings.length).toBeGreaterThan(0);

    // 5. End-to-end uwrents 403 -> sitemap 403 -> /all-properties/ graceful fallback
    const mock403Fallback: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('wp-json') || url.includes('sitemap')) {
        return new Response('Forbidden', { status: 403 });
      }
      return new Response(UWRENTS_ALL_PROPERTIES_HTML, { status: 200 });
    };
    const fbRes = await uwRentsAdapter.fetchAndParse(
      {
        sourceId: 'uwrents',
        adapterType: 'uwrents_wp',
        baseUrl: 'https://uwrents.com/wp-json/wp/v2/avada_portfolio?per_page=100',
        config: {},
        cursor: null,
      },
      { fetchImpl: mock403Fallback, politeDelayMs: 0 },
    );
    expect(fbRes.listings.length).toBe(2);
    expect(fbRes.httpStatus).toBe(200);
  });

  it('enforces SSRF allowlist and Tripalink robots.txt Disallow /_next/data/', async () => {
    expect(isUrlAllowed('https://uwrents.com/wp-json/wp/v2/avada_portfolio', 'scrape')).toBe(true);
    expect(isUrlAllowed('http://uwrents.com/wp-json/wp/v2/avada_portfolio', 'scrape')).toBe(false);
    expect(isUrlAllowed('https://169.254.169.254/latest/meta-data/', 'scrape')).toBe(false);
    expect(isUrlAllowed('https://evil.example.com/listings', 'scrape')).toBe(false);

    await expect(
      safeFetch('https://tripalink.com/_next/data/build123/seattle.json', {
        category: 'scrape',
      }),
    ).rejects.toThrow(/robots\.txt/);
  });
});
