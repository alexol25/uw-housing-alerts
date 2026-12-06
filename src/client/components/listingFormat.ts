import type { HousingType, LaundryState, PublicListingItem, TriState } from '../../shared/types';

export const HOUSING_TYPE_LABELS: Record<HousingType, string> = {
  micro_studio: 'Micro-studio',
  studio: 'Studio',
  '1br': '1 Bedroom',
  '2br': '2 Bedroom',
  '3br': '3 Bedroom',
  '4br_plus': '4+ Bedroom',
  private_room_shared: 'Private room (shared)',
  house: 'House',
};

export function formatListingPrice(item: PublicListingItem): string {
  const isPerBed = item.pricing_basis === 'per_bed';
  const suffix = isPerBed ? '/bed' : '/mo';
  const base = isPerBed
    ? (item.rent_per_bed_min ?? item.effective_rent ?? item.rent_min)
    : (item.rent_min ?? item.effective_rent);

  if (base == null) return 'Call for price';

  const formattedMin = `$${base.toLocaleString('en-US')}`;
  if (!isPerBed && item.rent_max != null && item.rent_max > base) {
    return `${formattedMin}–$${item.rent_max.toLocaleString('en-US')}${suffix}`;
  }
  return `${formattedMin}${suffix}`;
}

export function formatCompactMapPrice(item: PublicListingItem): string {
  const isPerBed = item.pricing_basis === 'per_bed';
  const base = isPerBed
    ? (item.rent_per_bed_min ?? item.effective_rent ?? item.rent_min)
    : (item.rent_min ?? item.effective_rent);

  if (base == null || !Number.isFinite(base)) return 'Call';
  const rounded = Math.round(base);
  const formatted = `$${rounded.toLocaleString('en-US')}`;
  return isPerBed ? `${formatted}/bd` : formatted;
}

export function formatListingSpecs(item: PublicListingItem): string | null {
  const parts: string[] = [];
  if (item.beds_min != null) {
    if (item.beds_min === 0) parts.push('Studio');
    else if (item.beds_max != null && item.beds_max > item.beds_min) {
      parts.push(`${item.beds_min}–${item.beds_max} bd`);
    } else {
      parts.push(`${item.beds_min} bd`);
    }
  }
  if (item.baths_min != null) {
    parts.push(`${item.baths_min} ba`);
  }
  if (item.sqft_min != null) {
    if (item.sqft_max != null && item.sqft_max > item.sqft_min) {
      parts.push(
        `${item.sqft_min.toLocaleString('en-US')}–${item.sqft_max.toLocaleString('en-US')} sq ft`,
      );
    } else {
      parts.push(`${item.sqft_min.toLocaleString('en-US')} sq ft`);
    }
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function formatLaundryLabel(laundry: LaundryState): string {
  switch (laundry) {
    case 'in_unit':
      return 'In-unit laundry';
    case 'in_building':
      return 'Laundry on-site';
    case 'none':
      return 'No laundry';
    default:
      return 'Laundry unknown';
  }
}

export function formatTriStateLabel(value: TriState, yesLabel: string, noLabel: string): string {
  if (value === 'yes') return yesLabel;
  if (value === 'no') return noLabel;
  return 'Not listed';
}

const PACIFIC_YEAR_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
});

const PACIFIC_SHORT_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  month: 'short',
  day: 'numeric',
});

const PACIFIC_FULL_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

/**
 * Formats an ISO timestamp as a concise Seattle/Pacific calendar date (e.g. "Nov 29").
 * Includes the year only when it differs from the current Pacific year.
 */
export function formatPublishedDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  const currentYear = PACIFIC_YEAR_FORMATTER.format(new Date());
  const dateYear = PACIFIC_YEAR_FORMATTER.format(date);
  return dateYear === currentYear
    ? PACIFIC_SHORT_DATE_FORMATTER.format(date)
    : PACIFIC_FULL_DATE_FORMATTER.format(date);
}

export function buildListingTags(item: PublicListingItem): string[] {
  const tags: string[] = [];
  if (item.pricing_basis === 'per_bed') tags.push('Per-bed');
  if (item.is_mfte === 'yes') tags.push('MFTE');
  if (item.laundry === 'in_unit') tags.push('In-unit laundry');
  else if (item.laundry === 'in_building') tags.push('Laundry on-site');
  if (item.furnished === 'yes') tags.push('Furnished');
  if (item.cats_ok === 'yes' && item.dogs_ok === 'yes') tags.push('Pets OK');
  else if (item.cats_ok === 'yes') tags.push('Cats OK');
  else if (item.dogs_ok === 'yes') tags.push('Dogs OK');
  if (item.parking === 'yes') tags.push('Parking');
  if (item.source_name) tags.push(item.source_name);
  return tags;
}
