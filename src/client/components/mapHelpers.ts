import type { PublicListingItem } from '../../shared/types';
import { type GeoPoint, haversineMiles } from '../../shared/uwGeo';
import { formatCompactMapPrice } from './listingFormat';

export interface BuildingMarkerGroup {
  key: string;
  lat: number;
  lng: number;
  listings: PublicListingItem[];
  hasSelected: boolean;
  primaryListing: PublicListingItem;
  displayPrice: string;
}

export const UW_FIT_RADIUS_MILES = 6;
export const SEATTLE_FALLBACK_RADIUS_MILES = 25;

export function isValidCoordinate(lat: number, lng: number): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Groups matched listings by building_id (fallback coordinate key) so co-located units
 * render as one clean price pill with unit count and preserve any selected unit in that building.
 */
export function groupListingsByBuilding(
  listings: PublicListingItem[],
  selectedListingId: string | null,
): BuildingMarkerGroup[] {
  const grouped = new Map<string, PublicListingItem[]>();
  for (const item of listings) {
    if (!isValidCoordinate(item.lat, item.lng)) continue;
    const key =
      item.building_id && item.building_id.trim().length > 0
        ? item.building_id
        : `${item.lat.toFixed(5)},${item.lng.toFixed(5)}`;
    const arr = grouped.get(key);
    if (arr) {
      arr.push(item);
    } else {
      grouped.set(key, [item]);
    }
  }

  const result: BuildingMarkerGroup[] = [];
  for (const [key, items] of grouped.entries()) {
    const selectedItem = selectedListingId
      ? items.find((i) => i.id === selectedListingId) ?? null
      : null;

    // Pick lowest priced item as default pill representative when none in group is selected
    let lowestPriced = items[0]!;
    let lowestRent = lowestPriced.effective_rent ?? Number.MAX_SAFE_INTEGER;
    for (const candidate of items) {
      const r = candidate.effective_rent ?? Number.MAX_SAFE_INTEGER;
      if (r < lowestRent) {
        lowestRent = r;
        lowestPriced = candidate;
      }
    }

    const primary = selectedItem ?? lowestPriced;
    result.push({
      key,
      lat: primary.lat,
      lng: primary.lng,
      listings: items,
      hasSelected: selectedItem !== null,
      primaryListing: primary,
      displayPrice: formatCompactMapPrice(primary),
    });
  }
  return result;
}

/**
 * Selects which building groups should influence the UW-area fitBounds viewport so
 * a single far-away outlier coordinate never zooms the map out of the UW/Seattle area.
 */
export function selectFitBoundsGroups(
  groups: BuildingMarkerGroup[],
  anchor: GeoPoint,
): BuildingMarkerGroup[] {
  if (groups.length === 0) return [];
  const uwLocal = groups.filter(
    (g) => haversineMiles({ lat: g.lat, lng: g.lng }, anchor) <= UW_FIT_RADIUS_MILES,
  );
  if (uwLocal.length > 0) return uwLocal;

  return groups.filter(
    (g) =>
      haversineMiles({ lat: g.lat, lng: g.lng }, anchor) <=
      SEATTLE_FALLBACK_RADIUS_MILES,
  );
}
