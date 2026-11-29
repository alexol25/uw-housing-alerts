import type { ScrapedListing } from '../../shared/schemas';
import { distanceToRedSquare } from '../../shared/uwGeo';
import {
  detectMfte,
  inferHousingType,
  normalizeAddressAndUnit,
  parseAvailableDate,
  parseRentRange,
} from '../pipeline/normalize';
import { safeFetch } from '../security/safeFetch';
import type { AdapterContext, AdapterResult, AdapterSourceConfig, HousingSourceAdapter } from './types';

export interface TripalinkParseOptions {
  sourceId: string;
  baseUrl: string;
  maxDistanceMiles?: number;
  now?: Date;
}

export interface TripalinkParseResult {
  rawCount: number;
  listings: ScrapedListing[];
  warnings: string[];
}

interface TripalinkPropertyCandidate {
  id?: string | number;
  propertyId?: string | number;
  slug?: string;
  name?: string;
  title?: string;
  address?: string;
  fullAddress?: string;
  shortFullAddress?: string;
  streetAddress?: string;
  lat?: number | string;
  latitude?: number | string;
  lng?: number | string;
  lon?: number | string;
  longitude?: number | string;
  minPrice?: number | string;
  maxPrice?: number | string;
  minOriginalPrice?: number | string;
  price?: number | string;
  rent?: number | string;
  coLiving?: boolean;
  isCoLiving?: boolean;
  coliving?: boolean;
  availableStatus?: number;
  roomType?: string;
  propertyType?: string;
  bedrooms?: number | string;
  beds?: number | string;
  minBd?: number | string;
  maxBd?: number | string;
  bathrooms?: number | string;
  baths?: number | string;
  minBa?: number | string;
  maxBa?: number | string;
  sqft?: number | string;
  availableDate?: string;
  moveInDate?: string;
  url?: string;
  furnished?: boolean;
  utilitiesIncluded?: boolean;
  inUnitLaundry?: boolean;
  petsAllowed?: boolean;
  formattedAmenities?: string[];
}

function findPropertyArrays(obj: unknown, depth = 0): TripalinkPropertyCandidate[] {
  if (depth > 6 || !obj || typeof obj !== 'object') return [];
  if (Array.isArray(obj)) {
    const looksLikeProps = obj.filter(
      (el) =>
        el &&
        typeof el === 'object' &&
        ('address' in el ||
          'fullAddress' in el ||
          'shortFullAddress' in el ||
          'streetAddress' in el ||
          'minPrice' in el ||
          'price' in el) &&
        ('name' in el || 'title' in el || 'id' in el || 'propertyId' in el),
    );
    if (looksLikeProps.length > 0) {
      return looksLikeProps as TripalinkPropertyCandidate[];
    }
    const nested: TripalinkPropertyCandidate[] = [];
    for (const el of obj) {
      nested.push(...findPropertyArrays(el, depth + 1));
    }
    return nested;
  }

  const record = obj as Record<string, unknown>;
  const results: TripalinkPropertyCandidate[] = [];
  for (const key of Object.keys(record)) {
    const found = findPropertyArrays(record[key], depth + 1);
    if (found.length > 0) results.push(...found);
  }
  return results;
}

/**
 * Pure parser for Tripalink SSR HTML containing `<script id="__NEXT_DATA__">`.
 * Strictly respects robots.txt (never requests `/_next/data/`).
 */
export function parseTripalinkNextHtml(
  html: string,
  opts: TripalinkParseOptions,
): TripalinkParseResult {
  const warnings: string[] = [];
  const listings: ScrapedListing[] = [];
  const seen = new Set<string>();
  const maxDist = opts.maxDistanceMiles ?? 1.25;

  const nextMatch = html.match(
    /<script[^>]+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i,
  );
  if (!nextMatch?.[1]) {
    warnings.push('No __NEXT_DATA__ script tag found in Tripalink HTML');
    return { rawCount: 0, listings: [], warnings };
  }

  let nextJson: { props?: { pageProps?: unknown } };
  try {
    nextJson = JSON.parse(nextMatch[1]) as { props?: { pageProps?: unknown } };
  } catch {
    warnings.push('Failed to JSON.parse __NEXT_DATA__ payload');
    return { rawCount: 0, listings: [], warnings };
  }

  const candidates = findPropertyArrays(nextJson.props?.pageProps ?? nextJson);

  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i]!;
    const rawId = String(item.propertyId ?? item.id ?? item.slug ?? i);
    if (seen.has(rawId)) continue;
    seen.add(rawId);

    // Skip explicitly unavailable properties
    if (item.availableStatus === 0) continue;

    const rawAddr = (
      item.fullAddress ??
      item.shortFullAddress ??
      item.address ??
      item.streetAddress ??
      ''
    ).trim();
    if (!rawAddr) {
      warnings.push(`[tripalink:${rawId}] Missing address; skipped`);
      continue;
    }

    const latRaw = item.lat ?? item.latitude;
    const lngRaw = item.lng ?? item.lon ?? item.longitude;
    const lat = latRaw != null ? Number.parseFloat(String(latRaw)) : null;
    const lng = lngRaw != null ? Number.parseFloat(String(lngRaw)) : null;

    // Geo-filter to UW Seattle radius when coordinates exist
    if (lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng)) {
      if (distanceToRedSquare(lat, lng) > maxDist) {
        continue;
      }
    }

    const title = (item.title ?? item.name ?? `Tripalink ${rawId}`).trim();
    const { normalizedAddress, unitNumber } = normalizeAddressAndUnit(rawAddr);

    const minRaw = item.minPrice ?? item.price ?? item.rent ?? null;
    const maxRaw = item.maxPrice ?? item.minOriginalPrice ?? item.price ?? item.rent ?? null;
    const minNum = minRaw != null ? Math.round(Number.parseFloat(String(minRaw))) : null;
    const maxNum = maxRaw != null ? Math.round(Number.parseFloat(String(maxRaw))) : null;
    const rentMin = parseRentRange(minNum != null && Number.isFinite(minNum) ? minNum : minRaw).min;
    const parsedMax = parseRentRange(maxNum != null && Number.isFinite(maxNum) ? maxNum : maxRaw).max;
    const rentMax = parsedMax != null && rentMin != null && parsedMax >= rentMin ? parsedMax : rentMin;

    const amenitiesText = Array.isArray(item.formattedAmenities)
      ? item.formattedAmenities.join(' ')
      : '';
    const typeHint = `${title} ${item.roomType ?? ''} ${item.propertyType ?? ''} ${amenitiesText}`;
    const isCoLiving =
      item.coLiving === true ||
      item.isCoLiving === true ||
      item.coliving === true ||
      /\b(co-?living|private\s+room|shared|per\s+bed|by[\s-]the[\s-]bed)\b/i.test(typeHint);

    const pricingBasis = isCoLiving ? 'per_bed' : 'whole_unit';

    const bedsRaw = item.minBd ?? item.bedrooms ?? item.beds;
    const bedsNum =
      bedsRaw != null
        ? Number.parseFloat(String(bedsRaw))
        : /\bstudio\b/i.test(typeHint)
          ? 0
          : isCoLiving
            ? 1
            : null;
    const validBeds = bedsNum != null && Number.isFinite(bedsNum) ? bedsNum : null;

    const maxBedsRaw = item.maxBd ?? bedsRaw;
    const maxBedsNum = maxBedsRaw != null ? Number.parseFloat(String(maxBedsRaw)) : validBeds;
    const validMaxBeds = maxBedsNum != null && Number.isFinite(maxBedsNum) ? maxBedsNum : validBeds;

    const bathsRaw = item.minBa ?? item.bathrooms ?? item.baths;
    const bathsNum = bathsRaw != null ? Number.parseFloat(String(bathsRaw)) : null;
    const validBaths = bathsNum != null && Number.isFinite(bathsNum) ? bathsNum : null;

    const sqftNum = item.sqft != null ? Number.parseInt(String(item.sqft), 10) : null;
    const housingType = isCoLiving
      ? 'private_room_shared'
      : inferHousingType({
          title,
          text: typeHint,
          beds: validBeds,
          pricingBasis,
        });

    const rawUrl =
      item.url ??
      (item.slug
        ? `https://tripalink.com/apartments/seattle/${encodeURIComponent(item.slug)}`
        : `https://tripalink.com/apartments/seattle/${encodeURIComponent(rawId)}`);
    const listingUrl = rawUrl.startsWith('http')
      ? rawUrl
      : new URL(rawUrl, 'https://tripalink.com').toString();

    const hasInUnitLaundry =
      item.inUnitLaundry === true || /\bin-?unit\s+(?:w\/d|laundry|washer)\b/i.test(amenitiesText);
    const hasFurnished =
      item.furnished === false
        ? 'no'
        : item.furnished === true || /\bfurnished\b/i.test(amenitiesText)
          ? 'yes'
          : 'yes';

    listings.push({
      externalId: `${opts.sourceId}:${rawId}`,
      listingUrl,
      title: isCoLiving ? `${title} (Co-Living)` : title,
      address: normalizedAddress,
      buildingName: title,
      lat: lat != null && Number.isFinite(lat) ? lat : null,
      lng: lng != null && Number.isFinite(lng) ? lng : null,
      granularity: 'floorplan',
      unitNumber,
      housingType,
      pricingBasis,
      rentMin,
      rentMax,
      rentPerBedMin: pricingBasis === 'per_bed' ? rentMin : null,
      bedsMin: validBeds,
      bedsMax: validMaxBeds,
      bathsMin: validBaths,
      sqftMin: sqftNum && sqftNum >= 80 && sqftNum <= 12000 ? sqftNum : null,
      sqftMax: sqftNum && sqftNum >= 80 && sqftNum <= 12000 ? sqftNum : null,
      availableDate: parseAvailableDate(item.availableDate ?? item.moveInDate ?? null, opts.now),
      academicYearTag: null,
      isMfte: detectMfte(typeHint),
      furnished: hasFurnished,
      laundry: hasInUnitLaundry ? 'in_unit' : 'in_building',
      catsOk: item.petsAllowed === true ? 'yes' : item.petsAllowed === false ? 'no' : 'unknown',
      dogsOk: item.petsAllowed === true ? 'yes' : item.petsAllowed === false ? 'no' : 'unknown',
      parking: /\bparking\b/i.test(amenitiesText) ? 'yes' : 'unknown',
      utilitiesIncluded:
        item.utilitiesIncluded === true || /\butilities\b/i.test(amenitiesText) ? 'yes' : 'unknown',
    });
  }

  return {
    rawCount: candidates.length,
    listings,
    warnings,
  };
}

export const tripalinkAdapter: HousingSourceAdapter = {
  adapterType: 'tripalink_next',

  async fetchAndParse(cfg: AdapterSourceConfig, ctx: AdapterContext = {}): Promise<AdapterResult> {
    const start = Date.now();
    const res = await safeFetch(cfg.baseUrl, {
      category: 'scrape',
      fetchImpl: ctx.fetchImpl,
    });

    if (!res.ok) {
      throw new Error(`${cfg.sourceId} Tripalink returned HTTP ${res.status}`);
    }

    const parsed = parseTripalinkNextHtml(res.text, {
      sourceId: cfg.sourceId,
      baseUrl: cfg.baseUrl,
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
