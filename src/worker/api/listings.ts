import type { Hono } from 'hono';
import { publicListingsQuerySchema } from '../../shared/schemas';
import type {
  ListingWithBuilding,
  PublicListingItem,
  PublicListingsResponse,
  PublicListingsSort,
} from '../../shared/types';
import {
  UW_MICRO_ZONES,
  distanceToAnchor,
  estimateWalkMinutes,
  getUwQuarterPresets,
} from '../../shared/uwGeo';
import { sanitizeHttpUrl } from '../crypto';
import type { Env } from '../env';
import { loadActiveListingsWithBuildings } from '../pipeline/digestRunner';
import { createRateLimiter } from '../security/rateLimit';
import type { AppVariables } from './session';

const PACIFIC_PARTS_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function getPacificOffsetMs(utcMs: number): number {
  const parts = PACIFIC_PARTS_FORMATTER.formatToParts(new Date(utcMs));
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = Number.parseInt(p.value, 10);
    }
  }
  const hour = map.hour === 24 ? 0 : (map.hour ?? 0);
  const localAsUtc = Date.UTC(
    map.year ?? 1970,
    (map.month ?? 1) - 1,
    map.day ?? 1,
    hour,
    map.minute ?? 0,
    map.second ?? 0,
    utcMs >= 0 ? utcMs % 1000 : 0,
  );
  // Positive offset: Pacific is behind UTC (e.g., +8h for PST, +7h for PDT)
  return utcMs - localAsUtc;
}

/**
 * Converts a YYYY-MM-DD calendar date into its inclusive start (00:00:00.000)
 * or end (23:59:59.999) UTC epoch milliseconds in America/Los_Angeles (DST-safe).
 */
export function pacificDayBoundaryMs(dateStr: string, bound: 'start' | 'end'): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const targetWallUtc =
    bound === 'start'
      ? Date.UTC(y, mo - 1, d, 0, 0, 0, 0)
      : Date.UTC(y, mo - 1, d, 23, 59, 59, 999);

  // Two-pass offset resolution handles DST spring-forward/fall-back transitions accurately
  const guessUtc = targetWallUtc + 8 * 3600_000;
  const offset1 = getPacificOffsetMs(guessUtc);
  const refinedUtc = targetWallUtc + offset1;
  const offset2 = getPacificOffsetMs(refinedUtc);
  return targetWallUtc + offset2;
}

function compareNullableNumber(
  a: number | null | undefined,
  b: number | null | undefined,
  dir: 'asc' | 'desc',
): number {
  const aValid = typeof a === 'number' && Number.isFinite(a);
  const bValid = typeof b === 'number' && Number.isFinite(b);
  if (!aValid && !bValid) return 0;
  if (!aValid) return 1; // always keep null/missing at bottom
  if (!bValid) return -1;
  if (a === b) return 0;
  return dir === 'asc' ? a - b : b - a;
}

function parseTimestampMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Deterministic sorter for public listings across price, distance, and published date.
 * Keeps null/missing primary sort values at the bottom in both ascending and descending directions.
 */
export function sortPublicListings(
  items: PublicListingItem[],
  sort: PublicListingsSort,
): PublicListingItem[] {
  const normalized =
    sort === 'newest' ? 'published_desc' : sort === 'oldest' ? 'published_asc' : sort;

  return items.sort((a, b) => {
    if (normalized === 'price_asc' || normalized === 'price_desc') {
      const priceCmp = compareNullableNumber(
        a.effective_rent,
        b.effective_rent,
        normalized === 'price_asc' ? 'asc' : 'desc',
      );
      if (priceCmp !== 0) return priceCmp;
      const distCmp = compareNullableNumber(a.distance_miles, b.distance_miles, 'asc');
      if (distCmp !== 0) return distCmp;
      return a.id.localeCompare(b.id);
    }

    if (normalized === 'distance_asc' || normalized === 'distance_desc') {
      const distCmp = compareNullableNumber(
        a.distance_miles,
        b.distance_miles,
        normalized === 'distance_asc' ? 'asc' : 'desc',
      );
      if (distCmp !== 0) return distCmp;
      const priceCmp = compareNullableNumber(a.effective_rent, b.effective_rent, 'asc');
      if (priceCmp !== 0) return priceCmp;
      return a.id.localeCompare(b.id);
    }

    // published_desc | published_asc
    const pubCmp = compareNullableNumber(
      parseTimestampMs(a.first_seen_at),
      parseTimestampMs(b.first_seen_at),
      normalized === 'published_asc' ? 'asc' : 'desc',
    );
    if (pubCmp !== 0) return pubCmp;
    const priceCmp = compareNullableNumber(a.effective_rent, b.effective_rent, 'asc');
    if (priceCmp !== 0) return priceCmp;
    const distCmp = compareNullableNumber(a.distance_miles, b.distance_miles, 'asc');
    if (distCmp !== 0) return distCmp;
    return a.id.localeCompare(b.id);
  });
}

function parseIsoDayMs(iso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

function effectiveRentForMode(
  listing: ListingWithBuilding,
  pricingMode: 'all' | 'whole_unit' | 'per_bed',
): number | null {
  if (pricingMode === 'per_bed') {
    return listing.rent_per_bed_min ?? listing.rent_min;
  }
  if (pricingMode === 'whole_unit') {
    return listing.rent_min;
  }
  return listing.pricing_basis === 'per_bed'
    ? (listing.rent_per_bed_min ?? listing.rent_min)
    : listing.rent_min;
}

export function registerPublicListingsRoutes(
  app: Hono<{ Bindings: Env; Variables: AppVariables }>,
): void {
  const publicBrowseRateLimit = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 120,
    keyPrefix: 'public_listings',
  });

  // GET /api/listings — Anonymous, read-only public property browsing with full filters
  app.get('/api/listings', publicBrowseRateLimit, async (c) => {
    const rawQuery = c.req.query();
    const parsed = publicListingsQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? 'Invalid filter parameters',
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const q = parsed.data;
    const allActive = await loadActiveListingsWithBuildings(c.env.DB);

    // Resolve move-in preset date bounds (14-day buffer matching alert criteria semantics)
    let moveInEarliestMs: number | null = null;
    let moveInLatestMs: number | null = null;
    if (q.move_in_preset !== 'any') {
      const targetPresetId = q.move_in_preset === 'next_30d' ? 'now' : q.move_in_preset;
      const preset = getUwQuarterPresets().find((p) => p.id === targetPresetId);
      if (preset) {
        const bufferMs = 14 * 86400_000;
        const eMs = parseIsoDayMs(preset.earliest);
        const lMs = parseIsoDayMs(preset.latest);
        if (eMs != null) moveInEarliestMs = eMs - bufferMs;
        if (lMs != null) moveInLatestMs = lMs + bufferMs;
      }
    }

    // Resolve published date filter bounds (against listing.first_seen_at)
    let publishedFromMs: number | null = null;
    let publishedToMs: number | null = null;
    const nowMs = Date.now();
    if (q.published_preset === 'last_week') {
      publishedFromMs = nowMs - 7 * 86_400_000;
    } else if (q.published_preset === 'last_month') {
      publishedFromMs = nowMs - 30 * 86_400_000;
    } else if (q.published_preset === 'custom' || q.published_from || q.published_to) {
      if (q.published_from) {
        publishedFromMs = pacificDayBoundaryMs(q.published_from, 'start');
      }
      if (q.published_to) {
        publishedToMs = pacificDayBoundaryMs(q.published_to, 'end');
      }
    }

    const searchNeedle = q.q.toLowerCase();

    // First evaluate all non-pricing-mode filters so facets reflect accurate Whole vs Per-Bed counts
    const baseFiltered: Array<{
      listing: ListingWithBuilding;
      distanceMiles: number;
      walkMinsEst: number;
    }> = [];

    for (const l of allActive) {
      // Distance from selected campus anchor
      const distanceMiles = distanceToAnchor(l.lat, l.lng, q.anchor_id);
      if (q.max_distance_miles != null && distanceMiles > q.max_distance_miles) {
        continue;
      }

      // Micro-zone exclusions
      if (q.excluded_micro_zones.includes(l.micro_zone)) {
        continue;
      }

      // Housing types filter
      if (q.housing_types.length > 0 && !q.housing_types.includes(l.housing_type)) {
        continue;
      }

      // MFTE toggle
      if (!q.include_mfte && l.is_mfte === 'yes') {
        continue;
      }

      // Move-in preset window
      if (moveInEarliestMs != null || moveInLatestMs != null) {
        if (l.available_date) {
          const availMs = parseIsoDayMs(l.available_date);
          if (availMs != null) {
            if (moveInEarliestMs != null && availMs < moveInEarliestMs) continue;
            if (moveInLatestMs != null && availMs > moveInLatestMs) continue;
          }
        }
      }

      // Published date filter (listing.first_seen_at)
      if (publishedFromMs != null || publishedToMs != null) {
        const seenMs = Date.parse(l.first_seen_at);
        if (!Number.isFinite(seenMs)) continue;
        if (publishedFromMs != null && seenMs < publishedFromMs) continue;
        if (publishedToMs != null && seenMs > publishedToMs) continue;
      }

      // Amenities
      if (q.laundry === 'in_unit' && l.laundry !== 'in_unit') {
        continue;
      }
      if (q.laundry === 'in_building' && l.laundry !== 'in_unit' && l.laundry !== 'in_building') {
        continue;
      }
      if (q.furnished === 'required' && l.furnished !== 'yes') {
        continue;
      }
      if (q.furnished === 'unfurnished_only' && l.furnished === 'yes') {
        continue;
      }
      if (q.cats_ok && l.cats_ok !== 'yes') {
        continue;
      }
      if (q.dogs_ok && l.dogs_ok !== 'yes') {
        continue;
      }
      if (q.parking_required && l.parking !== 'yes') {
        continue;
      }
      if (q.ac_required && !/\b(a\/c|air\s*conditioning|central\s+air|\bac\b)\b/i.test(l.title)) {
        continue;
      }

      // Keyword search (title, building_name, address, micro_zone)
      if (searchNeedle) {
        const zoneLabel = UW_MICRO_ZONES[l.micro_zone]?.label ?? '';
        const haystack = `${l.title} ${l.building_name ?? ''} ${l.normalized_address} ${l.micro_zone} ${zoneLabel}`.toLowerCase();
        if (!haystack.includes(searchNeedle)) {
          continue;
        }
      }

      // Budget / call-for-price filter (evaluated against listing's natural effective rent)
      const naturalRent = effectiveRentForMode(l, 'all');
      const naturalRentMax = l.rent_max ?? naturalRent;
      if (naturalRent == null) {
        if (!q.include_call_for_price || q.min_rent != null || q.max_rent != null) {
          continue;
        }
      } else {
        if (q.max_rent != null && naturalRent > q.max_rent) continue;
        if (q.min_rent != null && (naturalRentMax ?? naturalRent) < q.min_rent) continue;
      }

      baseFiltered.push({
        listing: l,
        distanceMiles,
        walkMinsEst: estimateWalkMinutes(distanceMiles),
      });
    }

    // Facet counts across the filtered pool before slicing by pricing_mode
    let wholeUnitCount = 0;
    let perBedCount = 0;
    for (const entry of baseFiltered) {
      if (entry.listing.pricing_basis === 'per_bed') perBedCount += 1;
      else if (entry.listing.pricing_basis === 'whole_unit') wholeUnitCount += 1;
    }

    // Apply pricing_mode filter and project strictly public fields (zero PII)
    const matchedItems: PublicListingItem[] = [];
    for (const { listing: l, distanceMiles, walkMinsEst } of baseFiltered) {
      if (q.pricing_mode === 'whole_unit' && l.pricing_basis === 'per_bed') {
        continue;
      }
      if (q.pricing_mode === 'per_bed' && l.pricing_basis !== 'per_bed') {
        continue;
      }

      const effRent = effectiveRentForMode(l, q.pricing_mode);
      const safeUrl = sanitizeHttpUrl(l.primary_url) ?? '';

      matchedItems.push({
        id: l.id,
        building_id: l.building_id,
        building_name: l.building_name,
        title: l.title,
        address: l.normalized_address,
        lat: l.lat,
        lng: l.lng,
        micro_zone: l.micro_zone,
        micro_zone_label: UW_MICRO_ZONES[l.micro_zone]?.label ?? l.micro_zone,
        crosses_i5: l.crosses_i5 === 1,
        crosses_water: l.crosses_water === 1,
        distance_miles: distanceMiles,
        walk_mins_est: walkMinsEst,
        source_id: l.primary_source_id,
        source_name: l.source_name ?? l.primary_source_id,
        listing_url: safeUrl,
        granularity: l.granularity,
        unit_number: l.unit_number,
        housing_type: l.housing_type,
        pricing_basis: l.pricing_basis,
        effective_rent: effRent,
        rent_min: l.rent_min,
        rent_max: l.rent_max,
        rent_per_bed_min: l.rent_per_bed_min,
        beds_min: l.beds_min,
        beds_max: l.beds_max,
        baths_min: l.baths_min,
        sqft_min: l.sqft_min,
        sqft_max: l.sqft_max,
        available_date: l.available_date,
        academic_year_tag: l.academic_year_tag,
        is_mfte: l.is_mfte,
        furnished: l.furnished,
        laundry: l.laundry,
        cats_ok: l.cats_ok,
        dogs_ok: l.dogs_ok,
        parking: l.parking,
        utilities_included: l.utilities_included,
        first_seen_at: l.first_seen_at,
        last_seen_at: l.last_seen_at,
      });
    }

    // Deterministic sort
    sortPublicListings(matchedItems, q.sort);

    const page = matchedItems.slice(q.offset, q.offset + q.limit);

    const response: PublicListingsResponse = {
      total: matchedItems.length,
      totalActive: allActive.length,
      limit: q.limit,
      offset: q.offset,
      anchorId: q.anchor_id,
      listings: page,
      facets: {
        wholeUnitCount,
        perBedCount,
      },
    };

    return c.json(response);
  });
}
