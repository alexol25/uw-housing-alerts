import React from 'react';
import {
  Building2,
  Calendar,
  ExternalLink,
  Footprints,
  MapPin,
  Navigation,
  X,
} from 'lucide-react';
import type { CampusAnchorId, PublicListingItem } from '../../shared/types';
import { UW_CAMPUS_ANCHORS, UW_MICRO_ZONES } from '../../shared/uwGeo';
import { formatRelativeTime, getSafeExternalHttpUrl } from '../api';
import {
  HOUSING_TYPE_LABELS,
  formatLaundryLabel,
  formatListingPrice,
  formatListingSpecs,
  formatPublishedDate,
  formatTriStateLabel,
} from './listingFormat';

export interface PropertyDetailPanelProps {
  listing: PublicListingItem;
  anchorId: CampusAnchorId;
  buildingListings: PublicListingItem[];
  isMapVisible: boolean;
  onShowOnMap: () => void;
  onSelectListing: (listing: PublicListingItem) => void;
  onClose: () => void;
}

interface AmenityPill {
  label: string;
  positive: boolean;
  muted: boolean;
}

function buildDetailAmenities(item: PublicListingItem): AmenityPill[] {
  const list: AmenityPill[] = [
    {
      label: formatLaundryLabel(item.laundry),
      positive: item.laundry === 'in_unit' || item.laundry === 'in_building',
      muted: item.laundry === 'unknown',
    },
    {
      label:
        item.furnished === 'yes'
          ? 'Furnished'
          : item.furnished === 'no'
            ? 'Unfurnished'
            : 'Furnishing not listed',
      positive: item.furnished === 'yes',
      muted: item.furnished === 'unknown',
    },
    {
      label: formatTriStateLabel(item.cats_ok, 'Cats OK', 'No cats'),
      positive: item.cats_ok === 'yes',
      muted: item.cats_ok === 'unknown',
    },
    {
      label: formatTriStateLabel(item.dogs_ok, 'Dogs OK', 'No dogs'),
      positive: item.dogs_ok === 'yes',
      muted: item.dogs_ok === 'unknown',
    },
    {
      label: formatTriStateLabel(item.parking, 'Parking available', 'No parking'),
      positive: item.parking === 'yes',
      muted: item.parking === 'unknown',
    },
    {
      label: formatTriStateLabel(
        item.utilities_included,
        'Utilities included',
        'Utilities separate',
      ),
      positive: item.utilities_included === 'yes',
      muted: item.utilities_included === 'unknown',
    },
  ];
  return list;
}

export function PropertyDetailPanel({
  listing,
  anchorId,
  buildingListings,
  isMapVisible,
  onShowOnMap,
  onSelectListing,
  onClose,
}: PropertyDetailPanelProps) {
  const safeUrl = getSafeExternalHttpUrl(listing.listing_url);
  const hasValidCoords =
    typeof listing.lat === 'number' &&
    typeof listing.lng === 'number' &&
    Number.isFinite(listing.lat) &&
    Number.isFinite(listing.lng);
  const specs = formatListingSpecs(listing);
  const publishedLabel = formatPublishedDate(listing.first_seen_at);
  const anchor = UW_CAMPUS_ANCHORS[anchorId] ?? UW_CAMPUS_ANCHORS.red_square;
  const zoneInfo = UW_MICRO_ZONES[listing.micro_zone];
  const amenities = buildDetailAmenities(listing);

  const barrierLabels: string[] = [];
  if (listing.crosses_i5) barrierLabels.push('Crosses I-5');
  if (listing.crosses_water) barrierLabels.push('Crosses bridge / water');
  if (barrierLabels.length === 0 && zoneInfo?.barrierWarning) {
    barrierLabels.push(zoneInfo.barrierWarning);
  }

  const pricingBadgeLabel =
    listing.pricing_basis === 'per_bed'
      ? 'Per-bed lease'
      : listing.pricing_basis === 'whole_unit'
        ? 'Whole unit'
        : 'Lease type unspecified';

  return (
    <aside
      aria-label="Property details"
      className="bg-white border border-[#e4e4e7] rounded-lg shadow-xs flex flex-col overflow-hidden"
    >
      {/* Top price + badge + close bar */}
      <div className="p-4 border-b border-[#e4e4e7] flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xl font-semibold text-[#18181b] tabular-nums">
              {formatListingPrice(listing)}
            </span>
            <span
              className={`inline-flex items-center px-2 py-0.5 text-xs font-medium rounded ${
                listing.pricing_basis === 'per_bed'
                  ? 'bg-[#f3eefc] text-[#4b2e83]'
                  : 'bg-[#f4f4f5] text-[#18181b]'
              }`}
            >
              {pricingBadgeLabel}
            </span>
            {listing.is_mfte === 'yes' && (
              <span className="inline-flex items-center px-2 py-0.5 text-xs font-medium rounded bg-amber-50 text-amber-800 border border-amber-200">
                MFTE
              </span>
            )}
          </div>

          <h2 className="text-base font-semibold text-[#18181b] leading-snug">
            {listing.title}
          </h2>

          {listing.building_name && listing.building_name !== listing.title && (
            <p className="text-xs font-medium text-[#52525b] flex items-center gap-1.5">
              <Building2 className="w-3.5 h-3.5 shrink-0 text-[#71717a]" aria-hidden="true" />
              <span className="truncate">{listing.building_name}</span>
            </p>
          )}

          <p className="text-xs text-[#71717a]">{listing.address}</p>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close property details"
          className="p-1.5 -mr-1 -mt-1 text-[#71717a] hover:text-[#18181b] hover:bg-[#f4f4f5] rounded-md transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {/* Primary actions: Show/Center on map + External listing */}
      <div className="px-4 py-3 bg-[#fafafa] border-b border-[#e4e4e7] flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onShowOnMap}
          disabled={!hasValidCoords}
          className="flex-1 min-w-[140px] inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3.5 py-2 text-xs sm:text-sm font-medium text-white bg-[#4b2e83] hover:bg-[#3c236b] disabled:opacity-50 disabled:cursor-not-allowed rounded-md transition-colors cursor-pointer"
        >
          <MapPin className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{isMapVisible ? 'Center on map' : 'Show on map'}</span>
        </button>

        {safeUrl && (
          <a
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3.5 py-2 text-xs sm:text-sm font-medium text-[#18181b] bg-white hover:bg-[#f4f4f5] border border-[#d4d4d8] rounded-md transition-colors shrink-0"
          >
            <span>View listing</span>
            <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          </a>
        )}
      </div>

      {/* Scrollable structured details body */}
      <div className="p-4 space-y-4 text-sm overflow-y-auto max-h-[540px]">
        {/* Location & UW distance */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#18181b]">
            <span className="inline-flex items-center gap-1.5 font-medium tabular-nums">
              <Footprints className="w-3.5 h-3.5 text-[#4b2e83] shrink-0" aria-hidden="true" />
              {listing.distance_miles} mi · {listing.walk_mins_est} min walk
            </span>
            <span className="text-[#71717a] inline-flex items-center gap-1">
              <Navigation className="w-3 h-3 shrink-0" aria-hidden="true" />
              to {anchor.label}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center px-2 py-0.5 text-xs bg-[#f4f4f5] text-[#3f3f46] rounded">
              {listing.micro_zone_label || zoneInfo?.label || listing.micro_zone}
            </span>
            {barrierLabels.map((b) => (
              <span
                key={b}
                className="inline-flex items-center px-2 py-0.5 text-xs bg-amber-50 text-amber-800 border border-amber-200 rounded"
              >
                {b}
              </span>
            ))}
          </div>
        </div>

        {/* Unit specifications */}
        <dl className="grid grid-cols-2 gap-2.5 pt-3 border-t border-[#e4e4e7]">
          <div className="bg-[#fafafa] border border-[#e4e4e7] rounded-md px-3 py-2">
            <dt className="text-[11px] font-medium uppercase tracking-wide text-[#71717a]">
              Type
            </dt>
            <dd className="text-xs sm:text-sm font-medium text-[#18181b] mt-0.5">
              {HOUSING_TYPE_LABELS[listing.housing_type] ?? listing.housing_type}
            </dd>
          </div>

          <div className="bg-[#fafafa] border border-[#e4e4e7] rounded-md px-3 py-2">
            <dt className="text-[11px] font-medium uppercase tracking-wide text-[#71717a]">
              Layout
            </dt>
            <dd className="text-xs sm:text-sm font-medium text-[#18181b] mt-0.5 tabular-nums">
              {specs ?? 'See listing'}
            </dd>
          </div>

          <div className="bg-[#fafafa] border border-[#e4e4e7] rounded-md px-3 py-2">
            <dt className="text-[11px] font-medium uppercase tracking-wide text-[#71717a] flex items-center gap-1">
              <Calendar className="w-3 h-3" aria-hidden="true" />
              Availability
            </dt>
            <dd className="text-xs sm:text-sm font-medium text-[#18181b] mt-0.5 tabular-nums">
              {listing.available_date ?? 'Contact property'}
              {listing.academic_year_tag ? ` (${listing.academic_year_tag})` : ''}
            </dd>
          </div>

          <div className="bg-[#fafafa] border border-[#e4e4e7] rounded-md px-3 py-2">
            <dt className="text-[11px] font-medium uppercase tracking-wide text-[#71717a]">
              Unit / Listing
            </dt>
            <dd className="text-xs sm:text-sm font-medium text-[#18181b] mt-0.5">
              {listing.unit_number
                ? `Unit ${listing.unit_number}`
                : listing.granularity === 'floorplan'
                  ? 'Floorplan'
                  : 'Individual unit'}
            </dd>
          </div>
        </dl>

        {/* Amenities */}
        <div className="pt-3 border-t border-[#e4e4e7] space-y-2">
          <h3 className="text-xs font-medium uppercase tracking-wide text-[#71717a]">
            Amenities & Policies
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {amenities.map((a) => (
              <span
                key={a.label}
                className={`inline-flex items-center px-2.5 py-1 text-xs rounded-md border ${
                  a.positive
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200 font-medium'
                    : a.muted
                      ? 'bg-[#fafafa] text-[#a1a1aa] border-[#e4e4e7]'
                      : 'bg-[#f4f4f5] text-[#52525b] border-[#e4e4e7]'
                }`}
              >
                {a.label}
              </span>
            ))}
          </div>
        </div>

        {/* Multi-unit building switcher */}
        {buildingListings.length > 1 && (
          <div className="pt-3 border-t border-[#e4e4e7] space-y-2">
            <h3 className="text-xs font-medium uppercase tracking-wide text-[#71717a]">
              Units in this building ({buildingListings.length})
            </h3>
            <div className="space-y-1.5">
              {buildingListings.map((unit) => {
                const isCurrent = unit.id === listing.id;
                const unitSpecs = formatListingSpecs(unit);
                return (
                  <button
                    key={unit.id}
                    type="button"
                    aria-current={isCurrent ? 'true' : undefined}
                    onClick={() => onSelectListing(unit)}
                    className={`w-full text-left px-3 py-2 rounded-md border transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                      isCurrent
                        ? 'bg-[#f3eefc] border-[#4b2e83] text-[#18181b]'
                        : 'bg-white border-[#e4e4e7] hover:border-[#a1a1aa] text-[#18181b]'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium truncate">
                        {unit.unit_number ? `Unit ${unit.unit_number} · ` : ''}
                        {unit.title}
                      </p>
                      {unitSpecs && (
                        <p className="text-[11px] text-[#71717a] truncate">{unitSpecs}</p>
                      )}
                    </div>
                    <span className="text-xs font-semibold tabular-nums shrink-0 text-[#18181b]">
                      {formatListingPrice(unit)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Source & freshness metadata */}
        <div className="pt-3 border-t border-[#e4e4e7] flex flex-wrap items-center justify-between gap-2 text-xs text-[#71717a]">
          <span>Source: {listing.source_name}</span>
          <span className="tabular-nums">
            {publishedLabel ? `Published ${publishedLabel} · ` : ''}
            Last seen {formatRelativeTime(listing.last_seen_at)}
          </span>
        </div>
      </div>
    </aside>
  );
}
