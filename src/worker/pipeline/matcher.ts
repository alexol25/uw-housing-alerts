import type {
  ListingWithBuilding,
  MatchResult,
  SavedCriteria,
} from '../../shared/types';
import { distanceToAnchor, estimateWalkMinutes } from '../../shared/uwGeo';

function parseIsoDayMs(iso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Evaluates a single listing against a user's SavedCriteria.
 * Returns null if hard-excluded, or a MatchResult with tier 'exact' | 'likely'.
 */
export function evaluateListingMatch(
  listing: ListingWithBuilding,
  criteria: SavedCriteria,
): MatchResult | null {
  if (listing.status !== 'active') return null;

  // 1. Muted buildings check
  if (criteria.muted_building_ids.includes(listing.building_id)) {
    return null;
  }

  // 2. Excluded keywords check
  if (criteria.excluded_keywords.length > 0) {
    const haystack = `${listing.title} ${listing.building_name ?? ''} ${listing.normalized_address}`.toLowerCase();
    for (const kw of criteria.excluded_keywords) {
      if (kw && haystack.includes(kw.toLowerCase())) {
        return null;
      }
    }
  }

  // 3. Pricing mode strict separation (Whole-Unit vs Per-Bed)
  let effectiveRent: number | null = null;
  let effectiveRentMax: number | null = null;
  const unknownSignals: string[] = [];
  const reasons: string[] = [];

  if (criteria.pricing_mode === 'whole_unit') {
    if (listing.pricing_basis === 'per_bed') {
      return null;
    }
    if (listing.pricing_basis === 'unknown') {
      unknownSignals.push('pricing_basis');
    }
    effectiveRent = listing.rent_min;
    effectiveRentMax = listing.rent_max ?? listing.rent_min;
  } else {
    // criteria.pricing_mode === 'per_bed'
    if (listing.pricing_basis === 'whole_unit') {
      return null;
    }
    if (listing.pricing_basis === 'unknown') {
      unknownSignals.push('pricing_basis');
    }
    effectiveRent = listing.rent_per_bed_min ?? listing.rent_min;
    effectiveRentMax = listing.rent_max ?? effectiveRent;
  }

  // 4. Housing types filter
  if (criteria.housing_types.length > 0 && !criteria.housing_types.includes(listing.housing_type)) {
    return null;
  }

  // 5. Distance from selected campus anchor
  const distanceMiles = distanceToAnchor(listing.lat, listing.lng, criteria.campus_anchor);
  if (distanceMiles > criteria.max_distance_miles) {
    return null;
  }
  const walkMinsEst = estimateWalkMinutes(distanceMiles);

  // 6. Micro-zone exclusions
  if (criteria.excluded_micro_zones.includes(listing.micro_zone)) {
    return null;
  }

  // 7. Budget / range overlap check
  const maxCap =
    criteria.pricing_mode === 'per_bed'
      ? (criteria.max_rent_per_bed ?? criteria.max_rent)
      : criteria.max_rent;
  const minCap = criteria.min_rent;

  if (effectiveRent == null) {
    if (!criteria.include_call_for_price) {
      return null;
    }
    unknownSignals.push('rent_call_for_price');
  } else {
    if (maxCap != null && effectiveRent > maxCap) {
      return null;
    }
    if (minCap != null && (effectiveRentMax ?? effectiveRent) < minCap) {
      return null;
    }
  }

  // 8. MFTE income-restricted toggle
  if (!criteria.include_mfte) {
    if (listing.is_mfte === 'yes') {
      return null;
    }
    if (listing.is_mfte === 'unknown') {
      unknownSignals.push('mfte_status');
    }
  }

  // 9. Move-in date window (with buffer days)
  if (criteria.move_in_earliest || criteria.move_in_latest) {
    if (!listing.available_date) {
      unknownSignals.push('available_date');
    } else {
      const availMs = parseIsoDayMs(listing.available_date);
      const bufferMs = criteria.move_in_buffer_days * 86400_000;
      if (availMs != null) {
        if (criteria.move_in_earliest) {
          const earliestMs = parseIsoDayMs(criteria.move_in_earliest);
          if (earliestMs != null && availMs < earliestMs - bufferMs) {
            return null;
          }
        }
        if (criteria.move_in_latest) {
          const latestMs = parseIsoDayMs(criteria.move_in_latest);
          if (latestMs != null && availMs > latestMs + bufferMs) {
            return null;
          }
        }
      }
    }
  }

  // 10. Tri-state amenities: Laundry
  if (criteria.req_laundry === 'in_unit') {
    if (listing.laundry === 'none' || listing.laundry === 'in_building') return null;
    if (listing.laundry === 'unknown') unknownSignals.push('laundry');
    else reasons.push('In-unit laundry');
  } else if (criteria.req_laundry === 'in_building') {
    if (listing.laundry === 'none') return null;
    if (listing.laundry === 'unknown') unknownSignals.push('laundry');
    else reasons.push(listing.laundry === 'in_unit' ? 'In-unit laundry' : 'Laundry on-site');
  }

  // 11. Tri-state amenities: Cats & Dogs
  if (criteria.req_cats_ok) {
    if (listing.cats_ok === 'no') return null;
    if (listing.cats_ok === 'unknown') unknownSignals.push('cats_ok');
    else reasons.push('Cats allowed');
  }
  if (criteria.req_dogs_ok) {
    if (listing.dogs_ok === 'no') return null;
    if (listing.dogs_ok === 'unknown') unknownSignals.push('dogs_ok');
    else reasons.push('Dogs allowed');
  }

  // 12. Tri-state amenities: Furnished
  if (criteria.req_furnished === 'required') {
    if (listing.furnished === 'no') return null;
    if (listing.furnished === 'unknown') unknownSignals.push('furnished');
    else reasons.push('Furnished');
  } else if (criteria.req_furnished === 'unfurnished_only') {
    if (listing.furnished === 'yes') return null;
    if (listing.furnished === 'unknown') unknownSignals.push('furnished');
    else reasons.push('Unfurnished');
  }

  // 13. Strict mode check
  if (criteria.strict_mode && unknownSignals.length > 0) {
    return null;
  }

  const tier = unknownSignals.length === 0 ? 'exact' : 'likely';
  reasons.unshift(`${distanceMiles.toFixed(2)} mi (${walkMinsEst} min walk)`);

  return {
    listing,
    tier,
    effectiveRent,
    distanceMiles,
    walkMinsEst,
    unknownSignals,
    reasons,
  };
}

/**
 * Matches and deterministically sorts listings per Section 3.1 of the MVP spec:
 *   tier ASC ('exact' before 'likely')
 *   -> effectiveRent ASC (nulls last)
 *   -> distanceMiles ASC
 *   -> listing.id ASC
 */
export function matchListingsForCriteria(
  listings: ListingWithBuilding[],
  criteria: SavedCriteria,
  excludeListingIds?: Set<string>,
): MatchResult[] {
  const results: MatchResult[] = [];

  for (const listing of listings) {
    if (excludeListingIds?.has(listing.id)) continue;
    const match = evaluateListingMatch(listing, criteria);
    if (match) results.push(match);
  }

  results.sort((a, b) => {
    if (a.tier !== b.tier) {
      return a.tier === 'exact' ? -1 : 1;
    }
    const rentA = a.effectiveRent ?? Number.MAX_SAFE_INTEGER;
    const rentB = b.effectiveRent ?? Number.MAX_SAFE_INTEGER;
    if (rentA !== rentB) return rentA - rentB;
    if (a.distanceMiles !== b.distanceMiles) return a.distanceMiles - b.distanceMiles;
    return a.listing.id.localeCompare(b.listing.id);
  });

  return results;
}

/**
 * Generates helpful filter-relaxation hints when a criteria set matches 0 listings.
 */
export function computeZeroMatchHint(
  allActiveListings: ListingWithBuilding[],
  criteria: SavedCriteria,
): string | null {
  if (allActiveListings.length === 0) {
    return 'No active listings scraped yet. Click "Run Live Scrape Now" in the Testing Lab to fetch UW properties.';
  }

  const sameMode = allActiveListings.filter((l) =>
    criteria.pricing_mode === 'whole_unit'
      ? l.pricing_basis !== 'per_bed'
      : l.pricing_basis === 'per_bed',
  );
  if (sameMode.length === 0) {
    const other = criteria.pricing_mode === 'whole_unit' ? 'Per-Bed / Co-Living' : 'Whole Unit';
    return `No active ${criteria.pricing_mode.replace('_', ' ')} listings currently loaded; try switching to ${other} or running a live scrape.`;
  }

  if (criteria.strict_mode) {
    const relaxed = matchListingsForCriteria(allActiveListings, {
      ...criteria,
      strict_mode: false,
    });
    if (relaxed.length > 0) {
      return `Turning off Strict Mode unlocks ${relaxed.length} Likely matches where landlords omit pet/laundry metadata.`;
    }
  }

  const widerDist = matchListingsForCriteria(allActiveListings, {
    ...criteria,
    max_distance_miles: Math.min(2.0, criteria.max_distance_miles + 0.5),
  });
  if (widerDist.length > 0) {
    return `Increasing distance radius by +0.5 mi unlocks ${widerDist.length} matches.`;
  }

  if (criteria.max_rent != null || criteria.max_rent_per_bed != null) {
    const higherBudget = matchListingsForCriteria(allActiveListings, {
      ...criteria,
      max_rent: criteria.max_rent != null ? criteria.max_rent + 300 : null,
      max_rent_per_bed: criteria.max_rent_per_bed != null ? criteria.max_rent_per_bed + 200 : null,
    });
    if (higherBudget.length > 0) {
      return `Raising your max rent slightly unlocks ${higherBudget.length} matches.`;
    }
  }

  return 'Try broadening your housing types, move-in window, or max rent.';
}
