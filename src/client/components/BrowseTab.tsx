import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { List, Map as MapIcon } from 'lucide-react';
import type {
  CampusAnchorId,
  HousingType,
  MicroZone,
  PublicListingItem,
  PublicListingsSort,
  PublicMoveInPreset,
  PublicPricingMode,
  PublicPublishedPreset,
} from '../../shared/types';
import { UW_CAMPUS_ANCHORS, UW_MICRO_ZONES } from '../../shared/uwGeo';
import {
  ApiError,
  type PublicListingsParams,
  api,
  getSafeExternalHttpUrl,
} from '../api';
import { PropertyDetailPanel } from './PropertyDetailPanel';
import { PropertyMap } from './PropertyMap';
import {
  buildListingTags,
  formatListingPrice,
  formatListingSpecs,
  formatPublishedDate,
} from './listingFormat';

const LIST_PAGE_SIZE = 50;
const MAP_FETCH_LIMIT = 500;
const MAX_FETCH_PAGES = 5;

export interface BrowseTabProps {
  mapTilesConfigured?: boolean;
}

const ALL_UNIT_TYPES: { id: HousingType; label: string }[] = [
  { id: 'micro_studio', label: 'Micro-studio' },
  { id: 'studio', label: 'Studio' },
  { id: '1br', label: '1 BR' },
  { id: '2br', label: '2 BR' },
  { id: '3br', label: '3 BR' },
  { id: '4br_plus', label: '4+ BR' },
  { id: 'private_room_shared', label: 'Private room' },
  { id: 'house', label: 'House' },
];

const DISTANCE_CHOICES: { value: string; label: string }[] = [
  { value: '', label: 'Any distance' },
  { value: '0.25', label: '0.25 mi' },
  { value: '0.5', label: '0.5 mi' },
  { value: '0.75', label: '0.75 mi' },
  { value: '1', label: '1.0 mi' },
  { value: '1.5', label: '1.5 mi' },
];

const ANCHOR_OPTIONS: { id: CampusAnchorId; label: string }[] = [
  { id: 'red_square', label: 'Red Square' },
  { id: 'uw_medical_south', label: 'UW Medical' },
  { id: 'allen_center_cse', label: 'Allen Center (CSE)' },
  { id: 'udistrict_link', label: 'U District Link' },
  { id: 'west_campus_dorms', label: 'West Campus' },
];

const MOVE_IN_OPTIONS: { id: PublicMoveInPreset; label: string }[] = [
  { id: 'any', label: 'Any' },
  { id: 'next_30d', label: 'Next 30d' },
  { id: 'winter', label: 'Winter' },
  { id: 'spring', label: 'Spring' },
  { id: 'summer', label: 'Summer' },
  { id: 'fall', label: 'Fall' },
];

const PUBLISHED_OPTIONS: { id: PublicPublishedPreset; label: string }[] = [
  { id: 'any', label: 'Any time' },
  { id: 'last_week', label: 'Last week' },
  { id: 'last_month', label: 'Last month' },
  { id: 'custom', label: 'Custom range' },
];

type SortKey = 'distance' | 'price' | 'published';

interface SortKeyConfig {
  key: SortKey;
  label: string;
  asc: PublicListingsSort;
  desc: PublicListingsSort;
  defaultSort: PublicListingsSort;
  ascAria: string;
  descAria: string;
}

const SORT_KEY_CONFIGS: SortKeyConfig[] = [
  {
    key: 'distance',
    label: 'Distance',
    asc: 'distance_asc',
    desc: 'distance_desc',
    defaultSort: 'distance_asc',
    ascAria: 'Sort by distance, closest first',
    descAria: 'Sort by distance, farthest first',
  },
  {
    key: 'price',
    label: 'Price',
    asc: 'price_asc',
    desc: 'price_desc',
    defaultSort: 'price_asc',
    ascAria: 'Sort by price, lowest first',
    descAria: 'Sort by price, highest first',
  },
  {
    key: 'published',
    label: 'Published',
    asc: 'published_asc',
    desc: 'published_desc',
    defaultSort: 'published_desc',
    ascAria: 'Sort by published date, oldest first',
    descAria: 'Sort by published date, newest first',
  },
];

const MICRO_ZONE_OPTIONS: { id: MicroZone; label: string; barrier?: string }[] = [
  { id: 'west_campus', label: 'West Campus' },
  { id: 'u_district_ave', label: 'The Ave / U-District' },
  { id: 'north_of_45th', label: 'North of 45th' },
  { id: 'greek_row', label: 'Greek Row' },
  { id: 'u_village', label: 'U Village / 25th' },
  { id: 'ravenna', label: 'Ravenna' },
  { id: 'roosevelt', label: 'Roosevelt' },
  { id: 'wallingford_west_i5', label: 'Wallingford', barrier: 'I-5' },
  { id: 'montlake_south_water', label: 'Montlake', barrier: 'Bridge' },
  { id: 'eastlake_south_water', label: 'Eastlake', barrier: 'Bridge' },
  { id: 'other_seattle', label: 'Other Seattle' },
];

interface BrowseFilters {
  pricing_mode: PublicPricingMode;
  q: string;
  min_rent: string;
  max_rent: string;
  max_distance_miles: string;
  anchor_id: CampusAnchorId;
  sort: PublicListingsSort;
  published_preset: PublicPublishedPreset;
  published_from: string;
  published_to: string;
  housing_types: HousingType[];
  move_in_preset: PublicMoveInPreset;
  laundry: 'any' | 'in_building' | 'in_unit';
  furnished: 'any' | 'required' | 'unfurnished_only';
  cats_ok: boolean;
  dogs_ok: boolean;
  ac_required: boolean;
  parking_required: boolean;
  include_mfte: boolean;
  include_call_for_price: boolean;
  excluded_micro_zones: MicroZone[];
}

const DEFAULT_FILTERS: BrowseFilters = {
  pricing_mode: 'all',
  q: '',
  min_rent: '',
  max_rent: '',
  max_distance_miles: '',
  anchor_id: 'red_square',
  sort: 'price_asc',
  published_preset: 'any',
  published_from: '',
  published_to: '',
  housing_types: [],
  move_in_preset: 'any',
  laundry: 'any',
  furnished: 'any',
  cats_ok: false,
  dogs_ok: false,
  ac_required: false,
  parking_required: false,
  include_mfte: true,
  include_call_for_price: true,
  excluded_micro_zones: [],
};

function parseOptionalInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number.parseInt(trimmed, 10);
  return Number.isFinite(n) ? n : null;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function BrowseTab({ mapTilesConfigured }: BrowseTabProps) {
  const searchId = useId();
  const maxRentId = useId();
  const minRentId = useId();
  const distanceId = useId();
  const anchorId = useId();
  const publishedFromId = useId();
  const publishedToId = useId();
  const filtersPanelId = useId();

  const [filters, setFilters] = useState<BrowseFilters>(DEFAULT_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [viewMode, setViewMode] = useState<'list' | 'map'>('list');
  const [selectedListingId, setSelectedListingId] = useState<string | null>(null);
  const [mapFocusMode, setMapFocusMode] = useState<'all' | 'selected'>('all');
  const [mapFocusNonce, setMapFocusNonce] = useState(0);
  const [visibleCount, setVisibleCount] = useState(LIST_PAGE_SIZE);

  const [listings, setListings] = useState<PublicListingItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalActive, setTotalActive] = useState(0);
  const [facets, setFacets] = useState<{ wholeUnitCount: number; perBedCount: number } | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const mapSectionRef = useRef<HTMLDivElement | null>(null);
  const selectedListingIdRef = useRef<string | null>(selectedListingId);
  selectedListingIdRef.current = selectedListingId;

  const advancedFilterCount = useMemo(() => {
    let count = 0;
    if (filters.housing_types.length > 0) count += 1;
    if (filters.min_rent.trim()) count += 1;
    if (filters.move_in_preset !== 'any') count += 1;
    if (filters.laundry !== 'any') count += 1;
    if (filters.furnished !== 'any') count += 1;
    if (filters.cats_ok) count += 1;
    if (filters.dogs_ok) count += 1;
    if (filters.ac_required) count += 1;
    if (filters.parking_required) count += 1;
    if (!filters.include_mfte) count += 1;
    if (!filters.include_call_for_price) count += 1;
    if (filters.excluded_micro_zones.length > 0) count += 1;
    return count;
  }, [filters]);

  const hasAnyActiveFilter = useMemo(() => {
    return (
      filters.pricing_mode !== 'all' ||
      filters.q.trim() !== '' ||
      filters.max_rent.trim() !== '' ||
      filters.max_distance_miles !== '' ||
      filters.anchor_id !== 'red_square' ||
      filters.sort !== 'price_asc' ||
      filters.published_preset !== 'any' ||
      filters.published_from !== '' ||
      filters.published_to !== '' ||
      advancedFilterCount > 0
    );
  }, [filters, advancedFilterCount]);

  const dateRangeInvalid = Boolean(
    filters.published_preset === 'custom' &&
      filters.published_from &&
      filters.published_to &&
      filters.published_from > filters.published_to,
  );

  const { queryParams, validationError } = useMemo((): {
    queryParams: PublicListingsParams | null;
    validationError: string | null;
  } => {
    const minRent = parseOptionalInt(filters.min_rent);
    const maxRent = parseOptionalInt(filters.max_rent);

    if (minRent != null && (minRent < 0 || minRent > 25000)) {
      return { queryParams: null, validationError: 'Min rent must be between $0 and $25,000.' };
    }
    if (maxRent != null && (maxRent < 0 || maxRent > 25000)) {
      return { queryParams: null, validationError: 'Max rent must be between $0 and $25,000.' };
    }
    if (minRent != null && maxRent != null && minRent > maxRent) {
      return { queryParams: null, validationError: 'Min rent cannot exceed max rent.' };
    }
    if (dateRangeInvalid) {
      return {
        queryParams: null,
        validationError: 'From date must be on or before To date',
      };
    }

    const maxDist = filters.max_distance_miles
      ? Number.parseFloat(filters.max_distance_miles)
      : null;

    return {
      validationError: null,
      queryParams: {
        pricing_mode: filters.pricing_mode,
        min_rent: minRent,
        max_rent: maxRent,
        housing_types: filters.housing_types,
        anchor_id: filters.anchor_id,
        max_distance_miles: Number.isFinite(maxDist ?? NaN) ? maxDist : null,
        move_in_preset: filters.move_in_preset,
        published_preset: filters.published_preset,
        published_from:
          filters.published_preset === 'custom' && filters.published_from
            ? filters.published_from
            : undefined,
        published_to:
          filters.published_preset === 'custom' && filters.published_to
            ? filters.published_to
            : undefined,
        laundry: filters.laundry,
        furnished: filters.furnished,
        cats_ok: filters.cats_ok,
        dogs_ok: filters.dogs_ok,
        ac_required: filters.ac_required,
        parking_required: filters.parking_required,
        include_mfte: filters.include_mfte,
        include_call_for_price: filters.include_call_for_price,
        excluded_micro_zones: filters.excluded_micro_zones,
        q: filters.q.trim(),
        sort: filters.sort,
        limit: MAP_FETCH_LIMIT,
        offset: 0,
      },
    };
  }, [filters, dateRangeInvalid]);

  // Fetch all matched listings (limit 500 + extra pages if total > 500) so the map shows every match
  useEffect(() => {
    if (!queryParams) {
      setLoading(false);
      return;
    }

    const timer = window.setTimeout(async () => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError(null);

      try {
        const firstPage = await api.getPublicListings(queryParams, controller.signal);
        let collected = firstPage.listings;
        const seenIds = new Set(collected.map((item) => item.id));

        let page = 1;
        while (collected.length < firstPage.total && page < MAX_FETCH_PAGES) {
          const nextPage = await api.getPublicListings(
            { ...queryParams, offset: collected.length },
            controller.signal,
          );
          if (nextPage.listings.length === 0) break;
          for (const item of nextPage.listings) {
            if (!seenIds.has(item.id)) {
              seenIds.add(item.id);
              collected.push(item);
            }
          }
          page += 1;
        }

        if (controller.signal.aborted) return;

        setListings(collected);
        setTotal(firstPage.total);
        setTotalActive(firstPage.totalActive);
        setFacets(firstPage.facets);
        setVisibleCount(LIST_PAGE_SIZE);

        // If the currently selected listing is excluded by updated filters, clear selection & refit UW bounds
        const currentSelectedId = selectedListingIdRef.current;
        if (currentSelectedId && !seenIds.has(currentSelectedId)) {
          setSelectedListingId(null);
          setMapFocusMode('all');
          setMapFocusNonce((n) => n + 1);
        } else if (!currentSelectedId) {
          setMapFocusMode('all');
          setMapFocusNonce((n) => n + 1);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setError(err instanceof ApiError ? err.message : 'Unable to load listings.');
      } finally {
        if (abortRef.current === controller) {
          setLoading(false);
        }
      }
    }, 200);

    return () => {
      window.clearTimeout(timer);
    };
  }, [queryParams]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const selectedListing = useMemo(
    () => (selectedListingId ? listings.find((l) => l.id === selectedListingId) ?? null : null),
    [listings, selectedListingId],
  );

  const buildingListings = useMemo(() => {
    if (!selectedListing) return [];
    return listings.filter((l) => l.building_id === selectedListing.building_id);
  }, [listings, selectedListing]);

  const visibleListings = useMemo(
    () => listings.slice(0, visibleCount),
    [listings, visibleCount],
  );

  const handleLoadMore = useCallback(() => {
    setVisibleCount((prev) => prev + LIST_PAGE_SIZE);
  }, []);

  const handleSelectListingFromList = useCallback((item: PublicListingItem) => {
    setSelectedListingId(item.id);
  }, []);

  const handleSelectListingFromMap = useCallback((item: PublicListingItem) => {
    setSelectedListingId(item.id);
    setMapFocusMode('selected');
    setMapFocusNonce((n) => n + 1);
  }, []);

  const handleShowOnMap = useCallback(() => {
    setViewMode('map');
    setMapFocusMode('selected');
    setMapFocusNonce((n) => n + 1);

    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      window.requestAnimationFrame(() => {
        mapSectionRef.current?.scrollIntoView({
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          block: 'start',
        });
      });
    }
  }, []);

  const handleCloseDetails = useCallback(() => {
    setSelectedListingId(null);
    setMapFocusMode('all');
    setMapFocusNonce((n) => n + 1);
  }, []);

  const handleSwitchViewMode = useCallback(
    (nextMode: 'list' | 'map') => {
      setViewMode(nextMode);
      if (nextMode === 'map') {
        setMapFocusMode(selectedListingId ? 'selected' : 'all');
        setMapFocusNonce((n) => n + 1);
      }
    },
    [selectedListingId],
  );

  const handleFitAll = useCallback(() => {
    setMapFocusMode('all');
    setMapFocusNonce((n) => n + 1);
  }, []);

  const toggleHousingType = (id: HousingType) => {
    setFilters((prev) => {
      const exists = prev.housing_types.includes(id);
      return {
        ...prev,
        housing_types: exists
          ? prev.housing_types.filter((t) => t !== id)
          : [...prev.housing_types, id],
      };
    });
  };

  const toggleMicroZone = (id: MicroZone) => {
    setFilters((prev) => {
      const exists = prev.excluded_micro_zones.includes(id);
      return {
        ...prev,
        excluded_micro_zones: exists
          ? prev.excluded_micro_zones.filter((z) => z !== id)
          : [...prev.excluded_micro_zones, id],
      };
    });
  };

  const handleSortKeyClick = useCallback((cfg: SortKeyConfig) => {
    setVisibleCount(LIST_PAGE_SIZE);
    setFilters((prev) => {
      const isAsc =
        prev.sort === cfg.asc || (cfg.key === 'published' && prev.sort === 'oldest');
      const isDesc =
        prev.sort === cfg.desc || (cfg.key === 'published' && prev.sort === 'newest');
      const nextSort = isAsc ? cfg.desc : isDesc ? cfg.asc : cfg.defaultSort;
      return { ...prev, sort: nextSort };
    });
  }, []);

  const resetFilters = () => {
    setFilters(DEFAULT_FILTERS);
    setSelectedListingId(null);
    setMapFocusMode('all');
    setMapFocusNonce((n) => n + 1);
    setError(null);
  };

  const countLabel = useMemo(() => {
    if (loading && listings.length === 0) return 'Loading…';
    const unit = total === 1 ? 'property' : 'properties';
    if (totalActive > 0 && total !== totalActive) {
      return `${total} of ${totalActive} ${unit}`;
    }
    return `${total} ${unit}`;
  }, [loading, listings.length, total, totalActive]);

  const remainingListCount = Math.max(0, listings.length - visibleListings.length);

  return (
    <div className="space-y-4">
      {/* Filter bar */}
      <section
        aria-label="Property filters"
        className="bg-white border border-[#e4e4e7] rounded-lg p-4 space-y-3"
      >
        {/* Top toolbar: Lease type segmented control + List/Map toggle + Filters button */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="radiogroup"
            aria-label="Lease type"
            className="inline-grid grid-cols-3 p-0.5 bg-[#f4f4f5] border border-[#e4e4e7] rounded-md w-full sm:w-auto"
          >
            {(
              [
                { id: 'all', label: 'All' },
                {
                  id: 'whole_unit',
                  label:
                    facets != null ? `Whole Unit (${facets.wholeUnitCount})` : 'Whole Unit',
                },
                {
                  id: 'per_bed',
                  label: facets != null ? `Per-Bed (${facets.perBedCount})` : 'Per-Bed',
                },
              ] as const
            ).map((opt) => {
              const selected = filters.pricing_mode === opt.id;
              return (
                <label
                  key={opt.id}
                  className={`flex items-center justify-center min-h-[34px] px-3 text-xs sm:text-sm font-medium rounded cursor-pointer transition-colors whitespace-nowrap has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#18181b] ${
                    selected
                      ? 'bg-[#18181b] text-white'
                      : 'text-[#71717a] hover:text-[#18181b]'
                  }`}
                >
                  <input
                    type="radio"
                    name="browse_pricing_mode"
                    value={opt.id}
                    checked={selected}
                    onChange={() =>
                      setFilters((prev) => ({ ...prev, pricing_mode: opt.id }))
                    }
                    className="visually-hidden"
                  />
                  {opt.label}
                </label>
              );
            })}
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto justify-between sm:justify-end">
            {/* List | Map segmented toggle */}
            <div
              role="group"
              aria-label="View mode"
              className="inline-grid grid-cols-2 p-0.5 bg-[#f4f4f5] border border-[#e4e4e7] rounded-md"
            >
              <button
                type="button"
                aria-pressed={viewMode === 'list'}
                onClick={() => handleSwitchViewMode('list')}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[34px] px-3 text-xs sm:text-sm font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  viewMode === 'list'
                    ? 'bg-[#18181b] text-white'
                    : 'text-[#71717a] hover:text-[#18181b]'
                }`}
              >
                <List className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>List</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'map'}
                onClick={() => handleSwitchViewMode('map')}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[34px] px-3 text-xs sm:text-sm font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  viewMode === 'map'
                    ? 'bg-[#18181b] text-white'
                    : 'text-[#71717a] hover:text-[#18181b]'
                }`}
              >
                <MapIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Map</span>
              </button>
            </div>

            <button
              type="button"
              aria-expanded={filtersOpen}
              aria-controls={filtersPanelId}
              onClick={() => setFiltersOpen((o) => !o)}
              className={`min-h-[36px] px-3 py-1.5 text-sm font-medium rounded-md border transition-colors cursor-pointer ${
                filtersOpen || advancedFilterCount > 0
                  ? 'bg-[#18181b] text-white border-[#18181b]'
                  : 'bg-white text-[#18181b] border-[#d4d4d8] hover:bg-[#f4f4f5]'
              }`}
            >
              Filters{advancedFilterCount > 0 ? ` (${advancedFilterCount})` : ''}
            </button>
          </div>
        </div>

        {/* Primary compact filter row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div>
            <label htmlFor={searchId} className="visually-hidden">
              Search
            </label>
            <input
              id={searchId}
              name="q"
              type="search"
              value={filters.q}
              onChange={(e) => setFilters((prev) => ({ ...prev, q: e.target.value }))}
              placeholder="Search building, address…"
              className="w-full min-h-[40px] px-3 py-1.5 text-base sm:text-sm bg-white text-[#18181b] placeholder:text-[#a1a1aa] border border-[#d4d4d8] rounded-md"
            />
          </div>

          <div>
            <label htmlFor={maxRentId} className="visually-hidden">
              Max rent
            </label>
            <input
              id={maxRentId}
              name="max_rent"
              type="number"
              inputMode="numeric"
              min={0}
              max={25000}
              step={50}
              value={filters.max_rent}
              onChange={(e) => setFilters((prev) => ({ ...prev, max_rent: e.target.value }))}
              placeholder={filters.pricing_mode === 'per_bed' ? 'Max $/bed' : 'Max rent ($)'}
              className="w-full min-h-[40px] px-3 py-1.5 text-base sm:text-sm bg-white text-[#18181b] placeholder:text-[#a1a1aa] border border-[#d4d4d8] rounded-md"
            />
          </div>

          <div>
            <label htmlFor={distanceId} className="visually-hidden">
              Max distance
            </label>
            <select
              id={distanceId}
              name="max_distance_miles"
              value={filters.max_distance_miles}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, max_distance_miles: e.target.value }))
              }
              className="w-full min-h-[40px] px-3 py-1.5 text-base sm:text-sm bg-white text-[#18181b] border border-[#d4d4d8] rounded-md"
            >
              {DISTANCE_CHOICES.map((d) => (
                <option key={d.value || 'any'} value={d.value}>
                  {d.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={anchorId} className="visually-hidden">
              Campus anchor
            </label>
            <select
              id={anchorId}
              name="anchor_id"
              value={filters.anchor_id}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  anchor_id: e.target.value as CampusAnchorId,
                }))
              }
              className="w-full min-h-[40px] px-3 py-1.5 text-base sm:text-sm bg-white text-[#18181b] border border-[#d4d4d8] rounded-md"
            >
              {ANCHOR_OPTIONS.map((a) => (
                <option key={a.id} value={a.id} title={UW_CAMPUS_ANCHORS[a.id].description}>
                  {a.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Published date filter + Sort by controls (primary visible filter bar) */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 pt-2.5 border-t border-[#e4e4e7]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="text-xs font-medium text-[#71717a] shrink-0">Published</span>
            <div
              role="radiogroup"
              aria-label="Published date"
              className="inline-flex flex-wrap p-0.5 bg-[#f4f4f5] border border-[#e4e4e7] rounded-md"
            >
              {PUBLISHED_OPTIONS.map((opt) => {
                const selected = filters.published_preset === opt.id;
                return (
                  <label
                    key={opt.id}
                    className={`inline-flex items-center justify-center min-h-[32px] px-2.5 text-xs font-medium rounded cursor-pointer transition-colors whitespace-nowrap has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#18181b] ${
                      selected
                        ? 'bg-[#18181b] text-white'
                        : 'text-[#71717a] hover:text-[#18181b]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="browse_published_preset"
                      value={opt.id}
                      checked={selected}
                      onChange={() =>
                        setFilters((prev) => ({
                          ...prev,
                          published_preset: opt.id,
                        }))
                      }
                      className="visually-hidden"
                    />
                    {opt.label}
                  </label>
                );
              })}
            </div>

            {filters.published_preset === 'custom' && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-1.5">
                  <label
                    htmlFor={publishedFromId}
                    className="text-xs text-[#71717a] shrink-0"
                  >
                    From
                  </label>
                  <input
                    id={publishedFromId}
                    name="published_from"
                    type="date"
                    value={filters.published_from}
                    max={filters.published_to || undefined}
                    aria-invalid={dateRangeInvalid ? 'true' : undefined}
                    onChange={(e) =>
                      setFilters((prev) => ({ ...prev, published_from: e.target.value }))
                    }
                    className={`min-h-[34px] px-2.5 py-1 text-base sm:text-xs bg-white text-[#18181b] border rounded-md tabular-nums ${
                      dateRangeInvalid ? 'border-[#b91c1c]' : 'border-[#d4d4d8]'
                    }`}
                  />
                </div>

                <div className="inline-flex items-center gap-1.5">
                  <label
                    htmlFor={publishedToId}
                    className="text-xs text-[#71717a] shrink-0"
                  >
                    To
                  </label>
                  <input
                    id={publishedToId}
                    name="published_to"
                    type="date"
                    value={filters.published_to}
                    min={filters.published_from || undefined}
                    aria-invalid={dateRangeInvalid ? 'true' : undefined}
                    onChange={(e) =>
                      setFilters((prev) => ({ ...prev, published_to: e.target.value }))
                    }
                    className={`min-h-[34px] px-2.5 py-1 text-base sm:text-xs bg-white text-[#18181b] border rounded-md tabular-nums ${
                      dateRangeInvalid ? 'border-[#b91c1c]' : 'border-[#d4d4d8]'
                    }`}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-[#71717a] shrink-0">Sort by</span>
            <div
              role="group"
              aria-label="Sort by"
              className="inline-flex p-0.5 bg-[#f4f4f5] border border-[#e4e4e7] rounded-md"
            >
              {SORT_KEY_CONFIGS.map((cfg) => {
                const isAsc =
                  filters.sort === cfg.asc ||
                  (cfg.key === 'published' && filters.sort === 'oldest');
                const isDesc =
                  filters.sort === cfg.desc ||
                  (cfg.key === 'published' && filters.sort === 'newest');
                const isActive = isAsc || isDesc;
                const ariaLabel = isActive
                  ? isAsc
                    ? cfg.ascAria
                    : cfg.descAria
                  : cfg.defaultSort === cfg.asc
                    ? cfg.ascAria
                    : cfg.descAria;

                return (
                  <button
                    key={cfg.key}
                    type="button"
                    aria-pressed={isActive}
                    aria-label={ariaLabel}
                    onClick={() => handleSortKeyClick(cfg)}
                    className={`inline-flex items-center justify-center gap-1 min-h-[32px] px-2.5 text-xs font-medium rounded cursor-pointer transition-colors whitespace-nowrap ${
                      isActive
                        ? 'bg-[#18181b] text-white'
                        : 'text-[#71717a] hover:text-[#18181b]'
                    }`}
                  >
                    <span>{cfg.label}</span>
                    {isActive && (
                      <span aria-hidden="true" className="text-[11px] leading-none">
                        {isAsc ? '↑' : '↓'}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Collapsible advanced filters */}
        {filtersOpen && (
          <div
            id={filtersPanelId}
            className="pt-4 mt-1 border-t border-[#e4e4e7] space-y-4"
          >
            {/* Unit types + Min rent */}
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_180px] gap-4">
              <div>
                <span className="block text-xs font-medium text-[#71717a] mb-2">
                  Unit types
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {ALL_UNIT_TYPES.map((t) => {
                    const checked = filters.housing_types.includes(t.id);
                    return (
                      <label
                        key={t.id}
                        className={`inline-flex items-center min-h-[34px] px-2.5 text-xs sm:text-sm rounded-md border cursor-pointer transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#18181b] ${
                          checked
                            ? 'bg-[#18181b] text-white border-[#18181b]'
                            : 'bg-white text-[#18181b] border-[#d4d4d8] hover:border-[#18181b]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          value={t.id}
                          checked={checked}
                          onChange={() => toggleHousingType(t.id)}
                          className="visually-hidden"
                        />
                        {t.label}
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor={minRentId}
                  className="block text-xs font-medium text-[#71717a]"
                >
                  Min rent ($)
                </label>
                <input
                  id={minRentId}
                  name="min_rent"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={25000}
                  step={50}
                  value={filters.min_rent}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, min_rent: e.target.value }))
                  }
                  placeholder="Any"
                  className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-sm bg-white text-[#18181b] placeholder:text-[#a1a1aa] border border-[#d4d4d8] rounded-md"
                />
              </div>
            </div>

            {/* Move-in, Laundry, Furnished */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <span className="block text-xs font-medium text-[#71717a] mb-2">
                  Move-in
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {MOVE_IN_OPTIONS.map((opt) => {
                    const selected = filters.move_in_preset === opt.id;
                    return (
                      <label
                        key={opt.id}
                        className={`inline-flex items-center min-h-[34px] px-2.5 text-xs sm:text-sm rounded-md border cursor-pointer transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#18181b] ${
                          selected
                            ? 'bg-[#18181b] text-white border-[#18181b]'
                            : 'bg-white text-[#18181b] border-[#d4d4d8] hover:border-[#18181b]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="browse_move_in"
                          value={opt.id}
                          checked={selected}
                          onChange={() =>
                            setFilters((prev) => ({ ...prev, move_in_preset: opt.id }))
                          }
                          className="visually-hidden"
                        />
                        {opt.label}
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-[#71717a] mb-2">
                  Laundry
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: 'any', label: 'Any' },
                      { id: 'in_building', label: 'In-building' },
                      { id: 'in_unit', label: 'In-unit' },
                    ] as const
                  ).map((opt) => {
                    const selected = filters.laundry === opt.id;
                    return (
                      <label
                        key={opt.id}
                        className={`inline-flex items-center min-h-[34px] px-2.5 text-xs sm:text-sm rounded-md border cursor-pointer transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#18181b] ${
                          selected
                            ? 'bg-[#18181b] text-white border-[#18181b]'
                            : 'bg-white text-[#18181b] border-[#d4d4d8] hover:border-[#18181b]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="browse_laundry"
                          value={opt.id}
                          checked={selected}
                          onChange={() =>
                            setFilters((prev) => ({ ...prev, laundry: opt.id }))
                          }
                          className="visually-hidden"
                        />
                        {opt.label}
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-[#71717a] mb-2">
                  Furnished
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: 'any', label: 'Any' },
                      { id: 'required', label: 'Furnished' },
                      { id: 'unfurnished_only', label: 'Unfurnished' },
                    ] as const
                  ).map((opt) => {
                    const selected = filters.furnished === opt.id;
                    return (
                      <label
                        key={opt.id}
                        className={`inline-flex items-center min-h-[34px] px-2.5 text-xs sm:text-sm rounded-md border cursor-pointer transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#18181b] ${
                          selected
                            ? 'bg-[#18181b] text-white border-[#18181b]'
                            : 'bg-white text-[#18181b] border-[#d4d4d8] hover:border-[#18181b]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="browse_furnished"
                          value={opt.id}
                          checked={selected}
                          onChange={() =>
                            setFilters((prev) => ({ ...prev, furnished: opt.id }))
                          }
                          className="visually-hidden"
                        />
                        {opt.label}
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Amenity & inclusion checkboxes */}
            <div className="flex flex-wrap gap-x-5 gap-y-2 pt-2 border-t border-[#e4e4e7]">
              <label className="inline-flex items-center gap-2 min-h-[32px] text-sm text-[#18181b] cursor-pointer">
                <input
                  type="checkbox"
                  checked={filters.cats_ok}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, cats_ok: e.target.checked }))
                  }
                  className="h-4 w-4 accent-[#18181b]"
                />
                Cats OK
              </label>

              <label className="inline-flex items-center gap-2 min-h-[32px] text-sm text-[#18181b] cursor-pointer">
                <input
                  type="checkbox"
                  checked={filters.dogs_ok}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, dogs_ok: e.target.checked }))
                  }
                  className="h-4 w-4 accent-[#18181b]"
                />
                Dogs OK
              </label>

              <label className="inline-flex items-center gap-2 min-h-[32px] text-sm text-[#18181b] cursor-pointer">
                <input
                  type="checkbox"
                  checked={filters.ac_required}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, ac_required: e.target.checked }))
                  }
                  className="h-4 w-4 accent-[#18181b]"
                />
                AC
              </label>

              <label className="inline-flex items-center gap-2 min-h-[32px] text-sm text-[#18181b] cursor-pointer">
                <input
                  type="checkbox"
                  checked={filters.parking_required}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, parking_required: e.target.checked }))
                  }
                  className="h-4 w-4 accent-[#18181b]"
                />
                Parking
              </label>

              <label className="inline-flex items-center gap-2 min-h-[32px] text-sm text-[#18181b] cursor-pointer">
                <input
                  type="checkbox"
                  checked={filters.include_mfte}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, include_mfte: e.target.checked }))
                  }
                  className="h-4 w-4 accent-[#18181b]"
                />
                Include MFTE
              </label>

              <label className="inline-flex items-center gap-2 min-h-[32px] text-sm text-[#18181b] cursor-pointer">
                <input
                  type="checkbox"
                  checked={filters.include_call_for_price}
                  onChange={(e) =>
                    setFilters((prev) => ({
                      ...prev,
                      include_call_for_price: e.target.checked,
                    }))
                  }
                  className="h-4 w-4 accent-[#18181b]"
                />
                Call for price
              </label>
            </div>

            {/* Exclude micro-zones */}
            <div className="pt-2 border-t border-[#e4e4e7]">
              <span className="block text-xs font-medium text-[#71717a] mb-2">
                Exclude micro-zones
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {MICRO_ZONE_OPTIONS.map((z) => {
                  const excluded = filters.excluded_micro_zones.includes(z.id);
                  return (
                    <label
                      key={z.id}
                      title={UW_MICRO_ZONES[z.id].label}
                      className="flex items-center gap-2 min-h-[32px] px-2.5 py-1 rounded border border-[#e4e4e7] bg-[#fafafa] text-xs sm:text-sm text-[#18181b] cursor-pointer hover:border-[#d4d4d8]"
                    >
                      <input
                        type="checkbox"
                        checked={excluded}
                        onChange={() => toggleMicroZone(z.id)}
                        className="h-4 w-4 accent-[#18181b]"
                      />
                      <span className="truncate">{z.label}</span>
                      {z.barrier && (
                        <span className="ml-auto text-xs text-[#71717a] shrink-0">
                          {z.barrier}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Minimal count line + Reset */}
      <div className="flex items-center justify-between gap-3 px-0.5">
        <div aria-live="polite" className="min-w-0">
          {validationError || error ? (
            <p role="alert" className="text-sm text-[#b91c1c]">
              {validationError ?? error}
            </p>
          ) : (
            <p className="text-xs font-medium text-[#71717a] tabular-nums">
              {countLabel}
              {loading && listings.length > 0 ? ' · Updating…' : ''}
            </p>
          )}
        </div>

        {hasAnyActiveFilter && (
          <button
            type="button"
            onClick={resetFilters}
            className="text-xs font-medium text-[#71717a] hover:text-[#18181b] transition-colors cursor-pointer shrink-0"
          >
            Reset
          </button>
        )}
      </div>

      {/* Main Content: Map view (full or side-by-side Details + Map) OR List view */}
      {viewMode === 'map' ? (
        <div
          className={
            selectedListing
              ? 'grid grid-cols-1 lg:grid-cols-[minmax(360px,430px)_1fr] gap-4 items-start'
              : 'block'
          }
        >
          {selectedListing && (
            <PropertyDetailPanel
              listing={selectedListing}
              anchorId={filters.anchor_id}
              buildingListings={buildingListings}
              isMapVisible={true}
              onShowOnMap={handleShowOnMap}
              onSelectListing={handleSelectListingFromMap}
              onClose={handleCloseDetails}
            />
          )}

          <div ref={mapSectionRef} className="min-w-0">
            <PropertyMap
              listings={listings}
              anchorId={filters.anchor_id}
              selectedListingId={selectedListing?.id ?? null}
              focusMode={mapFocusMode}
              focusNonce={mapFocusNonce}
              mapTilesConfigured={mapTilesConfigured}
              onSelectListing={handleSelectListingFromMap}
              onFitAll={handleFitAll}
            />
          </div>
        </div>
      ) : !loading && listings.length === 0 ? (
        <div className="bg-white border border-[#e4e4e7] rounded-lg p-8 text-center">
          <p className="text-sm text-[#71717a]">No matching properties.</p>
        </div>
      ) : (
        <div
          className={
            selectedListing
              ? 'grid grid-cols-1 lg:grid-cols-[1fr_minmax(360px,420px)] gap-4 items-start'
              : 'block'
          }
        >
          {selectedListing && (
            <div className="order-first lg:order-last lg:sticky lg:top-4">
              <PropertyDetailPanel
                listing={selectedListing}
                anchorId={filters.anchor_id}
                buildingListings={buildingListings}
                isMapVisible={false}
                onShowOnMap={handleShowOnMap}
                onSelectListing={handleSelectListingFromList}
                onClose={handleCloseDetails}
              />
            </div>
          )}

          <div className="space-y-3 min-w-0">
            <ul className="space-y-2.5">
              {visibleListings.map((item) => {
                const safeUrl = getSafeExternalHttpUrl(item.listing_url);
                const specs = formatListingSpecs(item);
                const publishedLabel = formatPublishedDate(item.first_seen_at);
                const tags = buildListingTags(item);
                const isSelected = selectedListing?.id === item.id;
                const locationLabel =
                  item.building_name && item.building_name !== item.address
                    ? `${item.building_name} · ${item.address}`
                    : item.address;

                return (
                  <li
                    key={item.id}
                    onClick={() => handleSelectListingFromList(item)}
                    className={`bg-white border rounded-lg p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 transition-colors cursor-pointer ${
                      isSelected
                        ? 'border-[#4b2e83] ring-1 ring-[#4b2e83]/25 bg-[#fcfbff]'
                        : 'border-[#e4e4e7] hover:border-[#a1a1aa]'
                    }`}
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                        <span className="text-base font-semibold text-[#18181b] tabular-nums">
                          {formatListingPrice(item)}
                        </span>
                        <h2 className="text-sm font-medium text-[#18181b] truncate max-w-full">
                          {item.title}
                        </h2>
                      </div>

                      <p className="text-xs text-[#71717a] flex flex-wrap gap-x-2 gap-y-0.5">
                        {specs && <span>{specs}</span>}
                        {specs && <span aria-hidden="true">·</span>}
                        <span className="truncate">{locationLabel}</span>
                      </p>

                      <p className="text-xs text-[#71717a] tabular-nums flex flex-wrap gap-x-2 gap-y-0.5">
                        <span>
                          {item.distance_miles} mi · {item.walk_mins_est} min walk
                        </span>
                        {item.available_date && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Avail {item.available_date}</span>
                          </>
                        )}
                        {publishedLabel && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Published {publishedLabel}</span>
                          </>
                        )}
                      </p>

                      {tags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {tags.map((tag) => (
                            <span
                              key={tag}
                              className="inline-block px-2 py-0.5 text-xs bg-[#f4f4f5] text-[#71717a] rounded"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div
                      className="flex items-center gap-2 shrink-0 self-start"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => handleSelectListingFromList(item)}
                        className={`inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-[#4b2e83] text-white border-[#4b2e83]'
                            : 'bg-white text-[#18181b] border-[#d4d4d8] hover:bg-[#f4f4f5]'
                        }`}
                      >
                        Details
                      </button>

                      {safeUrl && (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs font-medium text-[#18181b] bg-white hover:bg-[#f4f4f5] border border-[#d4d4d8] rounded-md transition-colors"
                        >
                          View
                        </a>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>

            {/* Load more (client-side pagination over full fetched match set) */}
            {remainingListCount > 0 && (
              <div className="pt-2 flex justify-center">
                <button
                  type="button"
                  onClick={handleLoadMore}
                  className="min-h-[40px] px-5 py-2 text-sm font-medium text-[#18181b] bg-white hover:bg-[#f4f4f5] border border-[#d4d4d8] rounded-md transition-colors cursor-pointer"
                >
                  Load more ({remainingListCount} more)
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
