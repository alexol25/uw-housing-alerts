import type {
  BuildingRecord,
  CanonicalListingRecord,
  LaundryState,
  SourceRecord,
  TriState,
} from '../../shared/types';
import type { ScrapedListing } from '../../shared/schemas';
import { generateId } from '../crypto';
import {
  buildTier1DedupKey,
  computeListingContentHash,
  normalizeAddressAndUnit,
  normalizeUnitToken,
} from './normalize';

export interface DedupUpsertResult {
  canonicalId: string;
  action: 'inserted' | 'updated' | 'deduped_tier1' | 'deduped_tier2' | 'suppressed_tier3';
}

function mergeTriState(
  existing: TriState,
  incoming: TriState,
  incomingIsHigherOrEqualAuthority: boolean,
): TriState {
  if (incoming === 'unknown') return existing;
  if (existing === 'unknown') return incoming;
  return incomingIsHigherOrEqualAuthority ? incoming : existing;
}

function mergeLaundry(
  existing: LaundryState,
  incoming: LaundryState,
  incomingIsHigherOrEqualAuthority: boolean,
): LaundryState {
  if (incoming === 'unknown') return existing;
  if (existing === 'unknown') return incoming;
  return incomingIsHigherOrEqualAuthority ? incoming : existing;
}

function rentWithinTolerance(a: number | null, b: number | null): boolean {
  if (a == null || b == null) return true;
  const diff = Math.abs(a - b);
  const pct = Math.max(a, b) * 0.05;
  return diff <= Math.max(75, pct);
}

function sqftWithinTolerance(a: number | null, b: number | null): boolean {
  if (a == null || b == null) return true;
  return Math.abs(a - b) <= Math.max(a, b) * 0.05;
}

/**
 * Performs 3-tier deduplication + authority-rank merge + source_observations upsert.
 *
 * Tier 1: Exact normalized address + unit_number (or floorplan key) + pricing_basis.
 * Tier 2: Same building_id (when unit_number is absent) + matching pricing_basis,
 *         beds, baths (±0.5), rent (±5% or ±$75), and sqft (±5% if present).
 * Tier 3: Floorplan-to-Unit suppression: if incoming is granularity='floorplan' and the
 *         building already has active unit-level listings with same housing_type & pricing_basis,
 *         record observation on the first matching unit to avoid duplicate summary alerts.
 */
export async function upsertCanonicalListing(
  db: D1Database,
  source: Pick<SourceRecord, 'id' | 'authority_rank'>,
  building: BuildingRecord,
  scraped: ScrapedListing,
  nowIso: string = new Date().toISOString(),
): Promise<DedupUpsertResult> {
  const addrNorm = normalizeAddressAndUnit(scraped.address);
  const unitNumber = normalizeUnitToken(scraped.unitNumber) ?? addrNorm.unitNumber;

  const tier1Key = await buildTier1DedupKey({
    normalizedAddress: building.normalized_address,
    unitNumber,
    pricingBasis: scraped.pricingBasis,
    floorplanKey: unitNumber ? null : `${scraped.housingType}_${scraped.title}`,
  });

  const rentPerBedMin =
    scraped.rentPerBedMin ??
    (scraped.pricingBasis === 'per_bed'
      ? scraped.rentMin
      : scraped.rentMin != null && scraped.bedsMin != null && scraped.bedsMin >= 1
        ? Math.round(scraped.rentMin / scraped.bedsMin)
        : null);

  const contentHash = await computeListingContentHash({
    rentMin: scraped.rentMin,
    rentMax: scraped.rentMax ?? scraped.rentMin,
    availableDate: scraped.availableDate ?? null,
    housingType: scraped.housingType,
    pricingBasis: scraped.pricingBasis,
    title: scraped.title,
  });

  // Check Tier 1 match
  let matched = await db
    .prepare('SELECT * FROM canonical_listings WHERE dedup_tier1_key = ?')
    .bind(tier1Key)
    .first<CanonicalListingRecord>();

  let matchReason: DedupUpsertResult['action'] = 'deduped_tier1';

  // Check Tier 2 match when no Tier 1 match and unit_number is absent
  // Scoped to CROSS-SOURCE dedup (primary_source_id != source.id) so distinct floorplans
  // from the same building website (e.g. Theory D1 vs D2) never collapse into one another.
  if (!matched && !unitNumber) {
    const candidates = await db
      .prepare(
        `SELECT * FROM canonical_listings
         WHERE building_id = ?
           AND pricing_basis = ?
           AND primary_source_id != ?
           AND status != 'inactive_likely_rented'`,
      )
      .bind(building.id, scraped.pricingBasis, source.id)
      .all<CanonicalListingRecord>();

    for (const cand of candidates.results) {
      const sameBeds =
        (cand.beds_min == null && scraped.bedsMin == null) ||
        (cand.beds_min != null &&
          scraped.bedsMin != null &&
          Math.abs(cand.beds_min - scraped.bedsMin) < 0.01);
      const closeBaths =
        cand.baths_min == null ||
        scraped.bathsMin == null ||
        Math.abs(cand.baths_min - scraped.bathsMin) <= 0.5;

      if (
        sameBeds &&
        closeBaths &&
        rentWithinTolerance(cand.rent_min, scraped.rentMin) &&
        sqftWithinTolerance(cand.sqft_min, scraped.sqftMin ?? null)
      ) {
        matched = cand;
        matchReason = 'deduped_tier2';
        break;
      }
    }
  }

  // Check Tier 3 suppression: floorplan summary arriving while active unit-level listings exist
  if (!matched && scraped.granularity === 'floorplan') {
    const unitSibling = await db
      .prepare(
        `SELECT * FROM canonical_listings
         WHERE building_id = ?
           AND granularity = 'unit'
           AND housing_type = ?
           AND pricing_basis = ?
           AND status = 'active'
         LIMIT 1`,
      )
      .bind(building.id, scraped.housingType, scraped.pricingBasis)
      .first<CanonicalListingRecord>();

    if (unitSibling) {
      await db
        .prepare(
          `INSERT INTO source_observations (
            source_id, external_id, canonical_listing_id, listing_url,
            rent_min, rent_max, available_date, status, last_seen_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'shadow_summary', ?)
          ON CONFLICT(source_id, external_id) DO UPDATE SET
            canonical_listing_id = excluded.canonical_listing_id,
            listing_url = excluded.listing_url,
            rent_min = excluded.rent_min,
            rent_max = excluded.rent_max,
            available_date = excluded.available_date,
            status = 'shadow_summary',
            last_seen_at = excluded.last_seen_at`,
        )
        .bind(
          source.id,
          scraped.externalId,
          unitSibling.id,
          scraped.listingUrl,
          scraped.rentMin,
          scraped.rentMax ?? scraped.rentMin,
          scraped.availableDate ?? null,
          nowIso,
        )
        .run();

      return { canonicalId: unitSibling.id, action: 'suppressed_tier3' };
    }
  }

  if (matched) {
    // Compare authority rank of primary_source_id vs incoming source
    const primarySourceRow = await db
      .prepare('SELECT authority_rank FROM sources WHERE id = ?')
      .bind(matched.primary_source_id)
      .first<{ authority_rank: number }>();

    const existingRank = primarySourceRow?.authority_rank ?? 99;
    const incomingWins =
      matched.primary_source_id === source.id || source.authority_rank <= existingRank;

    const mergedPrimarySourceId = incomingWins ? source.id : matched.primary_source_id;
    const mergedUrl = incomingWins ? scraped.listingUrl : matched.primary_url;
    const mergedTitle = incomingWins ? scraped.title : matched.title;
    const mergedRentMin = incomingWins
      ? scraped.rentMin ?? matched.rent_min
      : matched.rent_min ?? scraped.rentMin;
    const mergedRentMax = incomingWins
      ? (scraped.rentMax ?? scraped.rentMin ?? matched.rent_max)
      : (matched.rent_max ?? scraped.rentMax ?? scraped.rentMin);
    const mergedRentPerBedMin = incomingWins
      ? (rentPerBedMin ?? matched.rent_per_bed_min)
      : (matched.rent_per_bed_min ?? rentPerBedMin);
    const mergedAvail = incomingWins
      ? (scraped.availableDate ?? matched.available_date)
      : (matched.available_date ?? scraped.availableDate ?? null);

    await db
      .prepare(
        `UPDATE canonical_listings SET
          primary_source_id = ?,
          primary_url = ?,
          title = ?,
          unit_number = COALESCE(?, unit_number),
          housing_type = ?,
          rent_min = ?,
          rent_max = ?,
          rent_per_bed_min = ?,
          beds_min = COALESCE(?, beds_min),
          beds_max = COALESCE(?, beds_max),
          baths_min = COALESCE(?, baths_min),
          sqft_min = COALESCE(?, sqft_min),
          sqft_max = COALESCE(?, sqft_max),
          available_date = ?,
          academic_year_tag = COALESCE(?, academic_year_tag),
          is_mfte = ?,
          furnished = ?,
          laundry = ?,
          cats_ok = ?,
          dogs_ok = ?,
          parking = ?,
          utilities_included = ?,
          status = 'active',
          consecutive_misses = 0,
          content_hash = ?,
          last_seen_at = ?
         WHERE id = ?`,
      )
      .bind(
        mergedPrimarySourceId,
        mergedUrl,
        mergedTitle,
        unitNumber,
        incomingWins ? scraped.housingType : matched.housing_type,
        mergedRentMin,
        mergedRentMax,
        mergedRentPerBedMin,
        scraped.bedsMin ?? null,
        scraped.bedsMax ?? scraped.bedsMin ?? null,
        scraped.bathsMin ?? null,
        scraped.sqftMin ?? null,
        scraped.sqftMax ?? scraped.sqftMin ?? null,
        mergedAvail,
        scraped.academicYearTag ?? null,
        mergeTriState(matched.is_mfte, scraped.isMfte, incomingWins),
        mergeTriState(matched.furnished, scraped.furnished, incomingWins),
        mergeLaundry(matched.laundry, scraped.laundry, incomingWins),
        mergeTriState(matched.cats_ok, scraped.catsOk, incomingWins),
        mergeTriState(matched.dogs_ok, scraped.dogsOk, incomingWins),
        mergeTriState(matched.parking, scraped.parking, incomingWins),
        mergeTriState(matched.utilities_included, scraped.utilitiesIncluded, incomingWins),
        contentHash,
        nowIso,
        matched.id,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO source_observations (
          source_id, external_id, canonical_listing_id, listing_url,
          rent_min, rent_max, available_date, status, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)
        ON CONFLICT(source_id, external_id) DO UPDATE SET
          canonical_listing_id = excluded.canonical_listing_id,
          listing_url = excluded.listing_url,
          rent_min = excluded.rent_min,
          rent_max = excluded.rent_max,
          available_date = excluded.available_date,
          status = 'active',
          last_seen_at = excluded.last_seen_at`,
      )
      .bind(
        source.id,
        scraped.externalId,
        matched.id,
        scraped.listingUrl,
        scraped.rentMin,
        scraped.rentMax ?? scraped.rentMin,
        scraped.availableDate ?? null,
        nowIso,
      )
      .run();

    return {
      canonicalId: matched.id,
      action: matched.primary_source_id === source.id ? 'updated' : matchReason,
    };
  }

  // Insert brand new canonical listing
  const canonicalId = generateId('lst');
  await db
    .prepare(
      `INSERT INTO canonical_listings (
        id, building_id, dedup_tier1_key, primary_source_id, primary_url, title,
        granularity, unit_number, housing_type, pricing_basis,
        rent_min, rent_max, rent_per_bed_min, beds_min, beds_max, baths_min,
        sqft_min, sqft_max, available_date, academic_year_tag,
        is_mfte, furnished, laundry, cats_ok, dogs_ok, parking, utilities_included,
        status, consecutive_misses, content_hash, first_seen_at, last_seen_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        'active', 0, ?, ?, ?
      )`,
    )
    .bind(
      canonicalId,
      building.id,
      tier1Key,
      source.id,
      scraped.listingUrl,
      scraped.title,
      scraped.granularity,
      unitNumber,
      scraped.housingType,
      scraped.pricingBasis,
      scraped.rentMin,
      scraped.rentMax ?? scraped.rentMin,
      rentPerBedMin,
      scraped.bedsMin ?? null,
      scraped.bedsMax ?? scraped.bedsMin ?? null,
      scraped.bathsMin ?? null,
      scraped.sqftMin ?? null,
      scraped.sqftMax ?? scraped.sqftMin ?? null,
      scraped.availableDate ?? null,
      scraped.academicYearTag ?? null,
      scraped.isMfte,
      scraped.furnished,
      scraped.laundry,
      scraped.catsOk,
      scraped.dogsOk,
      scraped.parking,
      scraped.utilitiesIncluded,
      contentHash,
      nowIso,
      nowIso,
    )
    .run();

  await db
    .prepare(
      `INSERT INTO source_observations (
        source_id, external_id, canonical_listing_id, listing_url,
        rent_min, rent_max, available_date, status, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)
      ON CONFLICT(source_id, external_id) DO UPDATE SET
        canonical_listing_id = excluded.canonical_listing_id,
        listing_url = excluded.listing_url,
        rent_min = excluded.rent_min,
        rent_max = excluded.rent_max,
        available_date = excluded.available_date,
        status = 'active',
        last_seen_at = excluded.last_seen_at`,
    )
    .bind(
      source.id,
      scraped.externalId,
      canonicalId,
      scraped.listingUrl,
      scraped.rentMin,
      scraped.rentMax ?? scraped.rentMin,
      scraped.availableDate ?? null,
      nowIso,
    )
    .run();

  return { canonicalId, action: 'inserted' };
}

export interface StaleReconciliationStats {
  frozen: boolean;
  markedPending: number;
  markedInactive: number;
}

/**
 * Implements 2-miss stale detection and failed/anomaly freeze protection:
 * - If runHealthy is false (error or zero-result anomaly), active listings are FROZEN untouched.
 * - On a healthy run, unseen listings for this source increment consecutive_misses:
 *   - 1 miss  -> status = 'missing_pending'
 *   - >=2 misses -> status = 'inactive_likely_rented'
 */
export async function reconcileStaleListings(
  db: D1Database,
  sourceId: string,
  seenCanonicalIds: Set<string>,
  runHealthy: boolean,
): Promise<StaleReconciliationStats> {
  if (!runHealthy) {
    return { frozen: true, markedPending: 0, markedInactive: 0 };
  }

  const rows = await db
    .prepare(
      `SELECT id, consecutive_misses, status
       FROM canonical_listings
       WHERE primary_source_id = ?
         AND status IN ('active', 'missing_pending')`,
    )
    .bind(sourceId)
    .all<{ id: string; consecutive_misses: number; status: string }>();

  let markedPending = 0;
  let markedInactive = 0;

  for (const row of rows.results) {
    if (seenCanonicalIds.has(row.id)) continue;

    const nextMisses = row.consecutive_misses + 1;
    const nextStatus = nextMisses >= 2 ? 'inactive_likely_rented' : 'missing_pending';

    await db
      .prepare(
        `UPDATE canonical_listings
         SET consecutive_misses = ?, status = ?
         WHERE id = ?`,
      )
      .bind(nextMisses, nextStatus, row.id)
      .run();

    if (nextStatus === 'missing_pending') markedPending += 1;
    else markedInactive += 1;
  }

  return { frozen: false, markedPending, markedInactive };
}
