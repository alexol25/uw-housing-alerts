import type { ScrapedListing } from '../../shared/schemas';
import { distanceToRedSquare } from '../../shared/uwGeo';
import {
  decodeHtmlEntities,
  detectFurnished,
  detectLaundry,
  detectMfte,
  detectPets,
  inferHousingType,
  normalizeAddressAndUnit,
  parseAvailableDate,
  parseRentRange,
  stripHtmlTags,
} from '../pipeline/normalize';
import { safeFetch } from '../security/safeFetch';
import type { AdapterContext, AdapterResult, AdapterSourceConfig, HousingSourceAdapter } from './types';

export interface AppFolioParseOptions {
  sourceId: string;
  baseUrl: string;
  detectMicroStudio?: boolean;
  maxDistanceMiles?: number;
  now?: Date;
}

export interface AppFolioParseResult {
  rawCount: number;
  listings: ScrapedListing[];
  warnings: string[];
}

interface AppFolioMarker {
  latitude?: number;
  longitude?: number;
  address?: string;
  rent_range?: string;
  unit_specs?: string;
  listing_id?: number | string;
  detail_page_url?: string;
}

interface MarkerIndex {
  byListingId: Map<string, AppFolioMarker>;
  byDetailUrl: Map<string, AppFolioMarker>;
}

/**
 * Extracts AppFolio's embedded GoogleMap `markers: [...]` JSON array, which contains
 * exact lat/lng coordinates for every listing on the page (eliminating remote geocoding).
 */
function extractMarkerIndex(html: string): MarkerIndex {
  const byListingId = new Map<string, AppFolioMarker>();
  const byDetailUrl = new Map<string, AppFolioMarker>();

  // Locate `markers: [{...}]` in the inline GoogleMap script
  const markerStart = html.search(/markers\s*:\s*\[\s*\{/);
  if (markerStart !== -1) {
    const bracketStart = html.indexOf('[', markerStart);
    if (bracketStart !== -1) {
      // Find matching closing bracket safely (respecting JSON strings)
      let depth = 0;
      let inString = false;
      let escaped = false;
      let endIdx = -1;
      for (let i = bracketStart; i < html.length; i++) {
        const ch = html[i]!;
        if (inString) {
          if (escaped) {
            escaped = false;
          } else if (ch === '\\') {
            escaped = true;
          } else if (ch === '"') {
            inString = false;
          }
          continue;
        }
        if (ch === '"') {
          inString = true;
        } else if (ch === '[') {
          depth += 1;
        } else if (ch === ']') {
          depth -= 1;
          if (depth === 0) {
            endIdx = i;
            break;
          }
        }
      }
      if (endIdx !== -1) {
        try {
          const parsed = JSON.parse(html.slice(bracketStart, endIdx + 1)) as AppFolioMarker[];
          if (Array.isArray(parsed)) {
            for (const m of parsed) {
              if (m.listing_id != null) {
                byListingId.set(String(m.listing_id), m);
              }
              if (m.detail_page_url) {
                byDetailUrl.set(m.detail_page_url, m);
              }
            }
          }
        } catch {
          // Fall through to regex fallback
        }
      }
    }
  }

  return { byListingId, byDetailUrl };
}

/**
 * Pure parser for AppFolio SSR `https://<subdomain>.appfolio.com/listings` HTML.
 * Splits strictly on top-level `js-listing-item` cards (never inner `listing-item__*` divs)
 * and merges embedded GoogleMap marker coordinates for zero-cost UW geo-filtering.
 */
export function parseAppFolioHtml(html: string, opts: AppFolioParseOptions): AppFolioParseResult {
  const warnings: string[] = [];
  const listings: ScrapedListing[] = [];
  const origin = new URL(opts.baseUrl).origin;
  const markers = extractMarkerIndex(html);
  const maxDist = opts.maxDistanceMiles ?? 1.25;

  // Match ONLY top-level card divs with standalone class token `js-listing-item` (not `js-listing-item-blurb`)
  const cardSplitRegex = /(?=<div\b[^>]*class="[^"]*\bjs-listing-item\b(?!-)[^"]*")/i;
  const cardTestRegex = /^<div\b[^>]*class="[^"]*\bjs-listing-item\b(?!-)[^"]*"/i;

  const cards = html.split(cardSplitRegex).filter((b) => cardTestRegex.test(b));

  for (let idx = 0; idx < cards.length; idx++) {
    const card = cards[idx]!;

    const numericId = card.match(/\bid="listing_([^"]+)"/i)?.[1] ?? null;
    const detailHrefMatch = card.match(/href="([^"]*\/listings\/detail\/([a-zA-Z0-9-]+)[^"]*)"/i);
    const detailHref = detailHrefMatch?.[1] ?? opts.baseUrl;
    const detailUuid = detailHrefMatch?.[2] ?? null;
    const idAttr = detailUuid ?? numericId ?? `idx_${idx}`;

    // Match embedded GoogleMap marker (exact lat/lng) before heavy parsing
    const marker =
      (numericId ? markers.byListingId.get(numericId) : undefined) ??
      (detailHref ? markers.byDetailUrl.get(detailHref) : undefined);

    const dataLat = card.match(/data-lat(?:itude)?="([0-9.-]+)"/i)?.[1];
    const dataLng = card.match(/data-l(?:ng|on|ongitude)="([0-9.-]+)"/i)?.[1];
    const lat = dataLat
      ? Number.parseFloat(dataLat)
      : typeof marker?.latitude === 'number'
        ? marker.latitude
        : null;
    const lng = dataLng
      ? Number.parseFloat(dataLng)
      : typeof marker?.longitude === 'number'
        ? marker.longitude
        : null;

    // Geo-filter immediately when coordinates are known (drops non-UW Seattle listings in <1ms)
    if (lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng)) {
      if (distanceToRedSquare(lat, lng) > maxDist) {
        continue;
      }
    }

    const addressRaw =
      card.match(/<span[^>]*class="[^"]*\bjs-listing-address\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i)?.[1] ??
      card.match(/<p[^>]*class="[^"]*\blisting-item__address\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i)?.[1] ??
      marker?.address ??
      '';

    const cleanAddress = decodeHtmlEntities(stripHtmlTags(addressRaw));
    if (!cleanAddress) {
      warnings.push(`[${opts.sourceId}:${idAttr}] Missing address; skipping`);
      continue;
    }

    const cardText = stripHtmlTags(card);
    const listingUrl = detailHref.startsWith('http')
      ? detailHref
      : new URL(detailHref, origin).toString();

    const titleRaw =
      card.match(/<h[23][^>]*class="[^"]*\blisting-item__title\b[^"]*"[^>]*>([\s\S]*?)<\/h[23]>/i)?.[1] ??
      card.match(/<a[^>]*class="[^"]*\bjs-link-to-detail\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i)?.[1] ??
      cleanAddress;
    const title = stripHtmlTags(titleRaw) || cleanAddress;

    const { normalizedAddress, unitNumber } = normalizeAddressAndUnit(cleanAddress);

    // Parse AppFolio detail-box fields (`<dt class="detail-box__label">RENT</dt><dd class="detail-box__value">$1,050</dd>`)
    const rentMatch =
      card.match(/<dt[^>]*>\s*RENT\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i)?.[1] ??
      card.match(/js-listing-blurb-rent[^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1] ??
      marker?.rent_range ??
      cardText.match(/RENT\s*(\$[\d,]+(?:\s*-\s*\$?[\d,]+)?)/i)?.[1] ??
      null;
    const parsedRent = parseRentRange(rentMatch ? stripHtmlTags(rentMatch) : null);

    const bedBathRaw =
      card.match(/<dt[^>]*>\s*BED\s*\/\s*BATH\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i)?.[1] ??
      card.match(/js-listing-blurb-bed-bath[^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1] ??
      marker?.unit_specs ??
      cardText.match(/(\d+\s*bd|studio)\s*\/\s*(\d+(?:\.\d+)?\s*ba)/i)?.[0] ??
      '';
    const bedBathText = stripHtmlTags(bedBathRaw);

    let bedsMin: number | null = null;
    if (/\bstudio\b/i.test(bedBathText) || /\bstudio\b/i.test(title)) {
      bedsMin = 0;
    } else {
      const bm = bedBathText.match(/(\d+(?:\.\d+)?)\s*(?:bd|bed|br)/i);
      if (bm?.[1]) bedsMin = Number.parseFloat(bm[1]);
    }

    const bathMatch = bedBathText.match(/(\d+(?:\.\d+)?)\s*(?:ba|bath)/i);
    const bathsMin = bathMatch?.[1] ? Number.parseFloat(bathMatch[1]) : null;

    const sqftRaw =
      card.match(/<dt[^>]*>\s*SQUARE\s*FEET\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i)?.[1] ??
      marker?.unit_specs?.match(/([\d,]{3,5})\s*sq/i)?.[1] ??
      cardText.match(/Square\s*Feet:?\s*([\d,]{2,5})/i)?.[1] ??
      null;
    const sqftNum = sqftRaw
      ? Number.parseInt(stripHtmlTags(sqftRaw).replace(/[^0-9]/g, ''), 10)
      : null;

    const availRaw =
      card.match(/<dt[^>]*>\s*AVAILABLE\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i)?.[1] ??
      card.match(/js-listing-available[^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1] ??
      cardText.match(/AVAILABLE\s+([A-Za-z0-9,/\s-]{3,24})/i)?.[1] ??
      null;
    const availableDate = parseAvailableDate(availRaw ? stripHtmlTags(availRaw) : null, opts.now);

    const housingType = inferHousingType({
      title,
      text: `${cleanAddress} ${cardText}`,
      beds: bedsMin,
      pricingBasis: 'whole_unit',
      detectMicroStudio: opts.detectMicroStudio,
    });

    const pets = detectPets(cardText);
    const laundry = detectLaundry(cardText);
    const furnished = detectFurnished(cardText);

    listings.push({
      externalId: `${opts.sourceId}:${idAttr}`,
      listingUrl,
      title,
      address: normalizedAddress,
      buildingName: title.includes(' - ') ? title.split(' - ')[0]!.trim() : null,
      lat: lat != null && Number.isFinite(lat) ? lat : null,
      lng: lng != null && Number.isFinite(lng) ? lng : null,
      granularity: 'unit',
      unitNumber,
      housingType,
      pricingBasis: 'whole_unit',
      rentMin: parsedRent.min,
      rentMax: parsedRent.max,
      rentPerBedMin:
        parsedRent.min != null && bedsMin != null && bedsMin >= 1
          ? Math.round(parsedRent.min / bedsMin)
          : null,
      bedsMin,
      bedsMax: bedsMin,
      bathsMin,
      sqftMin: sqftNum && sqftNum >= 80 && sqftNum <= 12000 ? sqftNum : null,
      sqftMax: sqftNum && sqftNum >= 80 && sqftNum <= 12000 ? sqftNum : null,
      availableDate,
      academicYearTag: null,
      isMfte: detectMfte(cardText),
      furnished,
      laundry,
      catsOk: pets.catsOk,
      dogsOk: pets.dogsOk,
      parking: /\bparking\b/i.test(cardText) ? 'yes' : 'unknown',
      utilitiesIncluded: /\butilities\s+included|w\/s\/g\s+included\b/i.test(cardText)
        ? 'yes'
        : 'unknown',
    });
  }

  return {
    rawCount: cards.length,
    listings,
    warnings,
  };
}

export const appFolioAdapter: HousingSourceAdapter = {
  adapterType: 'appfolio_ssr',

  async fetchAndParse(cfg: AdapterSourceConfig, ctx: AdapterContext = {}): Promise<AdapterResult> {
    const start = Date.now();
    const res = await safeFetch(cfg.baseUrl, {
      category: 'scrape',
      fetchImpl: ctx.fetchImpl,
    });

    if (!res.ok) {
      throw new Error(`${cfg.sourceId} AppFolio returned HTTP ${res.status}`);
    }

    const parsed = parseAppFolioHtml(res.text, {
      sourceId: cfg.sourceId,
      baseUrl: cfg.baseUrl,
      detectMicroStudio: Boolean(cfg.config.detectMicroStudio),
      maxDistanceMiles:
        typeof cfg.config.maxDistanceMiles === 'number' ? cfg.config.maxDistanceMiles : 1.25,
      now: ctx.now,
    });

    return {
      sourceId: cfg.sourceId,
      httpStatus: res.status,
      durationMs: Date.now() - start,
      rawCount: parsed.rawCount,
      listings: parsed.listings,
      warnings: parsed.warnings,
      nextCursor: null,
    };
  },
};
