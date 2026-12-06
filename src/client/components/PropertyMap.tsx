import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { AlertCircle, Maximize2 } from 'lucide-react';
import type { CampusAnchorId, PublicListingItem } from '../../shared/types';
import { UW_CAMPUS_ANCHORS } from '../../shared/uwGeo';
import { formatListingPrice } from './listingFormat';
import {
  type BuildingMarkerGroup,
  groupListingsByBuilding,
  isValidCoordinate,
  selectFitBoundsGroups,
} from './mapHelpers';

export interface PropertyMapProps {
  listings: PublicListingItem[];
  anchorId: CampusAnchorId;
  selectedListingId: string | null;
  focusMode: 'all' | 'selected';
  focusNonce: number;
  mapTilesConfigured?: boolean;
  onSelectListing: (listing: PublicListingItem) => void;
  onFitAll?: () => void;
}

const DEFAULT_ZOOM = 14;
const SELECTED_ZOOM = 16;
const MAX_FIT_ZOOM = 15;
const TILE_URL_TEMPLATE = '/api/tiles/{z}/{x}/{y}{r}.png';

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function getShortAnchorLabel(anchorId: CampusAnchorId): string {
  switch (anchorId) {
    case 'red_square':
      return 'UW Red Square';
    case 'uw_medical_south':
      return 'UW Medical';
    case 'allen_center_cse':
      return 'Allen Center';
    case 'udistrict_link':
      return 'U District Link';
    case 'west_campus_dorms':
      return 'UW West Campus';
    default:
      return 'UW Campus';
  }
}

/**
 * Creates a Leaflet DivIcon that appends a pre-built DOM node directly instead of
 * assigning `div.innerHTML = options.html`. This guarantees zero innerHTML injection
 * and ensures compatibility with Leaflet 1.0.x (where DivIcon stringifies HTMLElements).
 */
function createDomDivIcon(element: HTMLElement, className: string): L.DivIcon {
  const icon = L.divIcon({
    className,
    html: '',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });

  icon.createIcon = function createIcon(oldIcon?: HTMLElement): HTMLElement {
    const div =
      oldIcon && oldIcon.tagName === 'DIV' ? oldIcon : document.createElement('div');
    while (div.firstChild) {
      div.removeChild(div.firstChild);
    }
    div.appendChild(element);
    (
      this as unknown as {
        _setIconStyles: (el: HTMLElement, name: string) => void;
      }
    )._setIconStyles(div, 'icon');
    return div;
  };

  return icon;
}

/**
 * Builds a custom price pill marker DOM element strictly via createElement + textContent
 * (zero innerHTML / raw HTML interpolation).
 */
function createPropertyPinElement(group: BuildingMarkerGroup): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = group.hasSelected
    ? 'uw-map-pin uw-map-pin--selected'
    : 'uw-map-pin';

  const priceSpan = document.createElement('span');
  priceSpan.className = 'uw-map-pin-price';
  priceSpan.textContent = group.displayPrice;
  wrapper.appendChild(priceSpan);

  if (group.listings.length > 1) {
    const countSpan = document.createElement('span');
    countSpan.className = 'uw-map-pin-count';
    countSpan.textContent = String(group.listings.length);
    wrapper.appendChild(countSpan);
  }

  const tip = document.createElement('span');
  tip.className = 'uw-map-pin-tip';
  tip.setAttribute('aria-hidden', 'true');
  wrapper.appendChild(tip);

  return wrapper;
}

/**
 * Builds the UW campus anchor marker element safely via DOM APIs.
 */
function createAnchorPinElement(shortLabel: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'uw-map-anchor-pin';

  const badge = document.createElement('span');
  badge.className = 'uw-map-anchor-badge';
  badge.textContent = 'UW';
  el.appendChild(badge);

  const label = document.createElement('span');
  label.className = 'uw-map-anchor-label';
  label.textContent = shortLabel;
  el.appendChild(label);

  return el;
}

/**
 * Builds hover tooltip content safely via createElement + textContent (zero innerHTML).
 */
function createPropertyTooltipElement(group: BuildingMarkerGroup): HTMLElement {
  const root = document.createElement('div');
  root.className = 'uw-map-tooltip';

  const primary = group.primaryListing;
  const heading = document.createElement('div');
  heading.className = 'uw-map-tooltip-title';
  heading.textContent = primary.building_name || primary.title;
  root.appendChild(heading);

  const addressLine = document.createElement('div');
  addressLine.className = 'uw-map-tooltip-sub';
  addressLine.textContent = primary.address;
  root.appendChild(addressLine);

  const metaLine = document.createElement('div');
  metaLine.className = 'uw-map-tooltip-meta';
  const unitSuffix =
    group.listings.length > 1 ? ` · ${group.listings.length} units` : '';
  metaLine.textContent = `${formatListingPrice(primary)}${unitSuffix} · ${primary.distance_miles} mi (${primary.walk_mins_est} min)`;
  root.appendChild(metaLine);

  return root;
}

function createAnchorTooltipElement(label: string, description: string): HTMLElement {
  const root = document.createElement('div');
  root.className = 'uw-map-tooltip';

  const title = document.createElement('div');
  title.className = 'uw-map-tooltip-title';
  title.textContent = label;
  root.appendChild(title);

  const sub = document.createElement('div');
  sub.className = 'uw-map-tooltip-sub';
  sub.textContent = description;
  root.appendChild(sub);

  return root;
}

export function PropertyMap({
  listings,
  anchorId,
  selectedListingId,
  focusMode,
  focusNonce,
  mapTilesConfigured,
  onSelectListing,
  onFitAll,
}: PropertyMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const anchorLayerRef = useRef<L.LayerGroup | null>(null);
  const onSelectRef = useRef(onSelectListing);
  onSelectRef.current = onSelectListing;
  const hasInitializedViewRef = useRef(false);

  const [tileErrors, setTileErrors] = useState(0);
  const [tilesLoaded, setTilesLoaded] = useState(false);

  const anchor = UW_CAMPUS_ANCHORS[anchorId] ?? UW_CAMPUS_ANCHORS.red_square;

  // Group matched listings by building_id (fallback coordinate key) so co-located units never stack invisibly
  const buildingGroups = useMemo<BuildingMarkerGroup[]>(
    () => groupListingsByBuilding(listings, selectedListingId),
    [listings, selectedListingId],
  );

  const selectedListing = useMemo(
    () =>
      selectedListingId
        ? listings.find(
            (l) => l.id === selectedListingId && isValidCoordinate(l.lat, l.lng),
          ) ?? null
        : null,
    [listings, selectedListingId],
  );

  // Initialize Leaflet map once (starting directly on selected property when mounted in selected mode)
  useEffect(() => {
    const container = containerRef.current;
    if (!container || mapRef.current) return;

    const startOnSelected = focusMode === 'selected' && selectedListing !== null;
    const initialCenter: L.LatLngExpression = startOnSelected
      ? [selectedListing.lat, selectedListing.lng]
      : [anchor.lat, anchor.lng];
    const initialZoom = startOnSelected ? SELECTED_ZOOM : DEFAULT_ZOOM;

    const map = L.map(container, {
      center: initialCenter,
      zoom: initialZoom,
      minZoom: 11,
      maxZoom: 19,
      zoomControl: true,
      scrollWheelZoom: true,
    });

    const markersLayer = L.layerGroup().addTo(map);
    const anchorLayer = L.layerGroup().addTo(map);

    mapRef.current = map;
    markersLayerRef.current = markersLayer;
    anchorLayerRef.current = anchorLayer;
    hasInitializedViewRef.current = false;

    // Ensure proper layout after initial paint and on container resize (e.g., full <-> split view)
    const rafId = window.requestAnimationFrame(() => {
      map.invalidateSize({ pan: false });
    });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        map.invalidateSize({ pan: false });
      });
      resizeObserver.observe(container);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      tileLayerRef.current?.remove();
      tileLayerRef.current = null;
      map.remove();
      mapRef.current = null;
      markersLayerRef.current = null;
      anchorLayerRef.current = null;
      hasInitializedViewRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Manage CARTO proxied tile layer based on server configuration
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      tileLayerRef.current.remove();
      tileLayerRef.current = null;
    }

    if (mapTilesConfigured === false) {
      return;
    }

    setTileErrors(0);
    setTilesLoaded(false);

    const tileLayer = L.tileLayer(TILE_URL_TEMPLATE, {
      detectRetina: false,
      maxZoom: 19,
      minZoom: 11,
      attribution: '© OpenStreetMap contributors · © CARTO',
    });

    tileLayer.on('tileload', () => {
      setTilesLoaded(true);
      setTileErrors(0);
    });

    tileLayer.on('tileerror', () => {
      setTileErrors((prev) => prev + 1);
    });

    tileLayer.addTo(map);
    tileLayerRef.current = tileLayer;

    return () => {
      tileLayer.remove();
      if (tileLayerRef.current === tileLayer) {
        tileLayerRef.current = null;
      }
    };
  }, [mapTilesConfigured]);

  // Render UW campus anchor marker
  useEffect(() => {
    const layer = anchorLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    const shortLabel = getShortAnchorLabel(anchorId);
    const anchorIcon = createDomDivIcon(
      createAnchorPinElement(shortLabel),
      'uw-map-divicon-reset',
    );

    const anchorMarker = L.marker([anchor.lat, anchor.lng], {
      icon: anchorIcon,
      zIndexOffset: 500,
      interactive: true,
      keyboard: false,
      title: anchor.label,
    });

    anchorMarker.bindTooltip(
      createAnchorTooltipElement(anchor.label, anchor.description),
      {
        direction: 'top',
        offset: [0, -14],
        opacity: 0.98,
        className: 'uw-leaflet-tooltip',
      },
    );

    anchorMarker.addTo(layer);
  }, [anchorId, anchor.lat, anchor.lng, anchor.label, anchor.description]);

  // Render grouped property markers
  useEffect(() => {
    const layer = markersLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    for (const group of buildingGroups) {
      const pinIcon = createDomDivIcon(
        createPropertyPinElement(group),
        'uw-map-divicon-reset',
      );

      const ariaTitle = `${group.primaryListing.building_name || group.primaryListing.title} — ${formatListingPrice(group.primaryListing)}`;

      const marker = L.marker([group.lat, group.lng], {
        icon: pinIcon,
        zIndexOffset: group.hasSelected ? 1000 : 100,
        riseOnHover: !group.hasSelected,
        keyboard: true,
        title: ariaTitle,
        alt: ariaTitle,
      });

      marker.bindTooltip(createPropertyTooltipElement(group), {
        direction: 'top',
        offset: [0, group.hasSelected ? -40 : -32],
        opacity: 0.98,
        className: 'uw-leaflet-tooltip',
      });

      marker.on('click', () => {
        onSelectRef.current(group.primaryListing);
      });

      marker.addTo(layer);
    }
  }, [buildingGroups]);

  // Reusable helper to fit UW-area matched properties + active UW campus anchor
  const fitAllMatches = useCallback(
    (animateOverride?: boolean) => {
      const map = mapRef.current;
      if (!map) return;

      map.invalidateSize({ pan: false });
      const animate = animateOverride ?? !prefersReducedMotion();

      const fitGroups = selectFitBoundsGroups(buildingGroups, anchor);
      if (fitGroups.length === 0) {
        map.setView([anchor.lat, anchor.lng], DEFAULT_ZOOM, { animate });
        return;
      }

      const bounds = L.latLngBounds([[anchor.lat, anchor.lng]]);
      for (const g of fitGroups) {
        bounds.extend([g.lat, g.lng]);
      }

      map.fitBounds(bounds, {
        paddingTopLeft: [48, 64],
        paddingBottomRight: [48, 48],
        maxZoom: MAX_FIT_ZOOM,
        animate,
      });
    },
    [buildingGroups, anchor],
  );

  // Smart UW-area zoom & pan on focusMode / selection / filter changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    // Sync Leaflet's container dimensions immediately after React layout commit
    // (critical when transitioning between full-width map and side-by-side split view)
    map.invalidateSize({ pan: false });

    const isInitialView = !hasInitializedViewRef.current;
    hasInitializedViewRef.current = true;
    const animate = !isInitialView && !prefersReducedMotion();

    if (focusMode === 'selected' && selectedListing) {
      const target: L.LatLngExpression = [selectedListing.lat, selectedListing.lng];
      if (!animate) {
        map.setView(target, SELECTED_ZOOM, { animate: false });
      } else if (map.getZoom() === SELECTED_ZOOM) {
        map.panTo(target, { animate: true, duration: 0.45 });
      } else {
        map.flyTo(target, SELECTED_ZOOM, { duration: 0.55 });
      }
      return;
    }

    fitAllMatches(animate);
  }, [focusMode, selectedListing, focusNonce, fitAllMatches]);

  const handleFitAllClick = () => {
    if (onFitAll) {
      onFitAll();
    } else {
      fitAllMatches();
    }
  };

  const showTileNotice =
    mapTilesConfigured === false || (!tilesLoaded && tileErrors >= 4);

  const countBadgeText = useMemo(() => {
    const propWord = listings.length === 1 ? 'property' : 'properties';
    const bldWord = buildingGroups.length === 1 ? 'building' : 'buildings';
    if (buildingGroups.length !== listings.length && buildingGroups.length > 0) {
      return `${listings.length} ${propWord} · ${buildingGroups.length} ${bldWord}`;
    }
    return `${listings.length} ${propWord}`;
  }, [listings.length, buildingGroups.length]);

  return (
    <div
      role="region"
      aria-label="Interactive UW housing map"
      className="relative bg-[#eef2f6] border border-[#e4e4e7] rounded-lg overflow-hidden h-[500px] lg:h-[640px]"
    >
      {/* Leaflet map mount target */}
      <div
        ref={containerRef}
        className="relative w-full h-full z-0"
        aria-label="Map of matched properties around University of Washington"
      />

      {/* Top-right floating controls: match count + Fit all matches */}
      <div className="absolute top-3 right-3 z-[500] flex items-center gap-2 pointer-events-none">
        <span className="pointer-events-auto px-2.5 py-1.5 text-xs font-medium bg-white/95 text-[#18181b] border border-[#d4d4d8] rounded-md shadow-xs tabular-nums">
          {countBadgeText}
        </span>
        <button
          type="button"
          onClick={handleFitAllClick}
          className="pointer-events-auto inline-flex items-center gap-1.5 min-h-[32px] px-2.5 py-1.5 text-xs font-medium bg-white/95 hover:bg-white text-[#18181b] border border-[#d4d4d8] rounded-md shadow-xs transition-colors cursor-pointer"
        >
          <Maximize2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Fit all matches</span>
        </button>
      </div>

      {/* Bottom-left compact legend */}
      <div className="absolute bottom-6 left-3 z-[500] hidden sm:flex items-center gap-3 px-2.5 py-1.5 text-[11px] bg-white/95 text-[#52525b] border border-[#d4d4d8] rounded-md shadow-xs pointer-events-none">
        <span className="inline-flex items-center gap-1.5">
          <span
            className="w-2.5 h-2.5 rounded-full bg-[#18181b] border border-white shadow-xs"
            aria-hidden="true"
          />
          Match
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="w-2.5 h-2.5 rounded-full bg-[#4b2e83] ring-2 ring-[#4b2e83]/30"
            aria-hidden="true"
          />
          Selected
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="w-2.5 h-2.5 rounded-sm bg-[#b7a57a] border border-[#4b2e83]"
            aria-hidden="true"
          />
          UW Anchor
        </span>
      </div>

      {/* Graceful fallback notice when tiles are unconfigured or upstream fails */}
      {showTileNotice && (
        <div
          role="status"
          className="absolute top-14 left-3 right-3 sm:left-auto sm:max-w-sm z-[500] bg-white/95 border border-amber-300 text-amber-900 rounded-md px-3 py-2 text-xs shadow-xs flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
          <span>
            {mapTilesConfigured === false
              ? 'Basemap tiles are not configured on this server (missing CARTO_API_KEY). Property markers remain interactive.'
              : 'Map tiles are temporarily unavailable. Property markers remain interactive.'}
          </span>
        </div>
      )}
    </div>
  );
}
