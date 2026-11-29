import type { ScrapedListing } from '../../shared/schemas';
import {
  detectFurnished,
  detectLaundry,
  detectMfte,
  detectPets,
  inferHousingType,
  normalizeUnitToken,
  parseAvailableDate,
  parseRentRange,
  stripHtmlTags,
} from '../pipeline/normalize';
import { safeFetch } from '../security/safeFetch';
import type { AdapterContext, AdapterResult, AdapterSourceConfig, HousingSourceAdapter } from './types';

export interface JonahParseOptions {
  sourceId: string;
  baseUrl: string;
  buildingId?: string;
  buildingName: string;
  address: string;
  now?: Date;
}

export interface JonahParseResult {
  rawCount: number;
  listings: ScrapedListing[];
  warnings: string[];
}

interface JonahPriceSpec {
  price?: number | string;
  minPrice?: number | string;
  maxPrice?: number | string;
}

interface JonahOffer {
  price?: number | string;
  lowPrice?: number | string;
  highPrice?: number | string;
  availability?: string;
  url?: string;
}

interface JsonLdNode {
  '@type'?: string | string[];
  '@id'?: string;
  '@graph'?: JsonLdNode[];
  name?: string;
  additionalType?: string;
  description?: string;
  url?: string;
  sku?: string;
  identifier?: string;
  petsAllowed?: boolean;
  'jonah:petPolicy'?: string;
  'jonah:price'?: JonahPriceSpec;
  'jonah:availabilityStarts'?: string;
  numberOfBedrooms?: number | string;
  numberOfBathroomsTotal?: number | string;
  numberOfAvailableAccommodationUnits?: number;
  floorSize?: { value?: number | string; minValue?: number | string; maxValue?: number | string };
  offers?: JonahOffer | JonahOffer[];
  mainEntity?: {
    '@type'?: string;
    itemListElement?: Array<{
      item?: JsonLdNode;
      url?: string;
    }>;
  };
  accommodationFloorPlan?: JsonLdNode[];
  isPlanForApartment?: JsonLdNode[];
}

function collectJsonLdNodes(html: string, warnings: string[]): JsonLdNode[] {
  const nodes: JsonLdNode[] = [];
  const scriptRegex = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;

  for (const m of html.matchAll(scriptRegex)) {
    const raw = (m[1] ?? '').trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as JsonLdNode | JsonLdNode[];
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of list) {
        if (item['@graph'] && Array.isArray(item['@graph'])) {
          nodes.push(...item['@graph']);
        } else {
          nodes.push(item);
        }
      }
    } catch {
      warnings.push('Failed to parse a JSON-LD script block');
    }
  }
  return nodes;
}

function nodeHasType(node: JsonLdNode, targets: string[]): boolean {
  const raw = node['@type'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.some((t) => targets.includes(t.toLowerCase()));
}

function extractNodeRent(node: JsonLdNode): { min: number | null; max: number | null; outOfStock: boolean; offerUrl?: string } {
  // Check Jonah Digital's custom `jonah:price` PriceSpecification first
  const jPrice = node['jonah:price'];
  if (jPrice) {
    const low = jPrice.minPrice ?? jPrice.price ?? null;
    const high = jPrice.maxPrice ?? jPrice.price ?? null;
    const min = parseRentRange(low != null ? String(low) : null).min;
    const max = parseRentRange(high != null ? String(high) : null).max ?? min;
    if (min != null) {
      return { min, max, outOfStock: false };
    }
  }

  const offersArr = Array.isArray(node.offers)
    ? node.offers
    : node.offers
      ? [node.offers]
      : [];
  const firstOffer = offersArr[0];
  if (firstOffer?.availability && /OutOfStock|SoldOut/i.test(firstOffer.availability)) {
    return { min: null, max: null, outOfStock: true };
  }

  const low = firstOffer?.lowPrice ?? firstOffer?.price ?? null;
  const high = firstOffer?.highPrice ?? firstOffer?.price ?? null;
  const min = parseRentRange(low != null ? String(low) : null).min;
  const max = parseRentRange(high != null ? String(high) : null).max ?? min;
  return { min, max, outOfStock: false, offerUrl: firstOffer?.url };
}

/**
 * Pure parser for Jonah Digital / Schema.org JSON-LD `/floorplans/` pages
 * (The M Seattle, Muriel's Landing).
 * Unwraps `CollectionPage.mainEntity.itemListElement[].item.isPlanForApartment[]`
 * so each available individual apartment unit (`#514`, `#615`, `#SPH-A`) retains its
 * own `unitNumber` and never over-collapses during deduplication.
 */
export function parseJonahFloorPlansHtml(html: string, opts: JonahParseOptions): JonahParseResult {
  const warnings: string[] = [];
  const listings: ScrapedListing[] = [];
  const seen = new Set<string>();
  const origin = new URL(opts.baseUrl).origin;
  const pageText = stripHtmlTags(html);
  const pagePets = detectPets(pageText);
  const pageLaundry = detectLaundry(pageText);

  const jsonLdNodes = collectJsonLdNodes(html, warnings);

  // Extract complex-level pet policy from ApartmentComplex node when present
  const complexNode = jsonLdNodes.find((n) => nodeHasType(n, ['apartmentcomplex']));
  let complexCats = pagePets.catsOk;
  let complexDogs = pagePets.dogsOk;
  if (complexNode) {
    if (complexNode.petsAllowed === false) {
      complexCats = 'no';
      complexDogs = 'no';
    } else if (complexNode.petsAllowed === true) {
      const polPets = detectPets(complexNode['jonah:petPolicy'] ?? '');
      complexCats = polPets.catsOk !== 'unknown' ? polPets.catsOk : 'yes';
      complexDogs = polPets.dogsOk !== 'unknown' ? polPets.dogsOk : 'yes';
    }
  }

  // Collect floorplan nodes from CollectionPage.mainEntity.itemListElement AND top-level nodes
  const floorPlanNodes: JsonLdNode[] = [];
  for (const node of jsonLdNodes) {
    if (node.mainEntity?.itemListElement && Array.isArray(node.mainEntity.itemListElement)) {
      for (const el of node.mainEntity.itemListElement) {
        if (el.item) floorPlanNodes.push(el.item);
      }
    }
    if (nodeHasType(node, ['floorplan', 'apartment', 'product', 'accommodation', 'singlefamilyresidence'])) {
      floorPlanNodes.push(node);
    }
  }

  let rawCount = 0;

  const addUnitOrPlan = (params: {
    node: JsonLdNode;
    parentPlan?: JsonLdNode;
    granularity: 'unit' | 'floorplan';
  }) => {
    const { node, parentPlan, granularity } = params;
    rawCount += 1;

    const rawName = (node.name ?? '').trim();
    if (!rawName) return;

    const rentInfo = extractNodeRent(node);
    if (rentInfo.outOfStock) return;
    if (
      granularity === 'floorplan' &&
      node.numberOfAvailableAccommodationUnits === 0
    ) {
      return;
    }

    const parentName = parentPlan?.name?.trim();
    const unitNumber =
      granularity === 'unit'
        ? normalizeUnitToken(rawName)
        : null;

    const bedsRaw = node.numberOfBedrooms ?? parentPlan?.numberOfBedrooms;
    const typeHint = `${rawName} ${node.additionalType ?? ''} ${parentPlan?.additionalType ?? ''} ${node.description ?? ''}`;
    const bedsMin =
      bedsRaw != null && bedsRaw !== ''
        ? Number.parseFloat(String(bedsRaw))
        : /\bstudio\b/i.test(typeHint)
          ? 0
          : null;
    const validBeds = bedsMin != null && Number.isFinite(bedsMin) ? bedsMin : null;

    const bathsRaw = node.numberOfBathroomsTotal ?? parentPlan?.numberOfBathroomsTotal;
    const bathsMin =
      bathsRaw != null && bathsRaw !== '' ? Number.parseFloat(String(bathsRaw)) : null;
    const validBaths = bathsMin != null && Number.isFinite(bathsMin) ? bathsMin : null;

    const sizeObj = node.floorSize ?? parentPlan?.floorSize;
    const sqftRaw = sizeObj?.minValue ?? sizeObj?.value ?? null;
    const sqftMin = sqftRaw != null ? Number.parseInt(String(sqftRaw), 10) : null;
    const sqftMaxRaw = sizeObj?.maxValue ?? sqftRaw;
    const sqftMax = sqftMaxRaw != null ? Number.parseInt(String(sqftMaxRaw), 10) : sqftMin;

    const idSeed =
      node['@id'] ??
      node.sku ??
      node.identifier ??
      (parentName ? `${parentName}-${rawName}` : rawName);
    const key = idSeed
      .toString()
      .toLowerCase()
      .replace(/^https?:\/\/[^/]+/, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    if (!key || seen.has(key)) return;
    seen.add(key);

    const rawUrl = rentInfo.offerUrl ?? node.url ?? parentPlan?.url ?? opts.baseUrl;
    const listingUrl = rawUrl.startsWith('http') ? rawUrl : new URL(rawUrl, origin).toString();
    const desc = `${typeHint} ${parentPlan?.description ?? ''}`;
    const displayTitle =
      granularity === 'unit' && parentName
        ? `${opts.buildingName} — ${parentName} (${rawName})`
        : `${opts.buildingName} — ${rawName}`;

    const availRaw = node['jonah:availabilityStarts'] ?? desc;

    listings.push({
      externalId: `${opts.sourceId}:${key}`,
      listingUrl,
      title: displayTitle,
      address: opts.address,
      buildingId: opts.buildingId,
      buildingName: opts.buildingName,
      granularity,
      unitNumber,
      housingType: inferHousingType({
        title: displayTitle,
        text: desc,
        beds: validBeds,
        pricingBasis: 'whole_unit',
      }),
      pricingBasis: 'whole_unit',
      rentMin: rentInfo.min,
      rentMax: rentInfo.max,
      rentPerBedMin:
        rentInfo.min != null && validBeds != null && validBeds >= 1
          ? Math.round(rentInfo.min / validBeds)
          : null,
      bedsMin: validBeds,
      bedsMax: validBeds,
      bathsMin: validBaths,
      sqftMin: sqftMin && sqftMin >= 80 && sqftMin <= 12000 ? sqftMin : null,
      sqftMax: sqftMax && sqftMax >= 80 && sqftMax <= 12000 ? sqftMax : null,
      availableDate: parseAvailableDate(availRaw, opts.now),
      academicYearTag: null,
      isMfte: detectMfte(desc),
      furnished: detectFurnished(desc),
      laundry: detectLaundry(desc) !== 'unknown' ? detectLaundry(desc) : pageLaundry,
      catsOk: complexCats,
      dogsOk: complexDogs,
      parking: /\bparking|garage\b/i.test(pageText) ? 'yes' : 'unknown',
      utilitiesIncluded: /\butilities\s+included\b/i.test(desc) ? 'yes' : 'unknown',
    });
  };

  for (const fp of floorPlanNodes) {
    if (Array.isArray(fp.isPlanForApartment) && fp.isPlanForApartment.length > 0) {
      // Emit each real individual available apartment unit!
      for (const unit of fp.isPlanForApartment) {
        addUnitOrPlan({ node: unit, parentPlan: fp, granularity: 'unit' });
      }
    } else {
      addUnitOrPlan({ node: fp, granularity: 'floorplan' });
    }
  }

  return { rawCount, listings, warnings };
}

export const jonahAdapter: HousingSourceAdapter = {
  adapterType: 'jonah_jsonld',

  async fetchAndParse(cfg: AdapterSourceConfig, ctx: AdapterContext = {}): Promise<AdapterResult> {
    const start = Date.now();
    const res = await safeFetch(cfg.baseUrl, {
      category: 'scrape',
      maxBytes: 6_000_000,
      fetchImpl: ctx.fetchImpl,
    });

    if (!res.ok) {
      throw new Error(`${cfg.sourceId} Jonah site returned HTTP ${res.status}`);
    }

    const parsed = parseJonahFloorPlansHtml(res.text, {
      sourceId: cfg.sourceId,
      baseUrl: cfg.baseUrl,
      buildingId: typeof cfg.config.buildingId === 'string' ? cfg.config.buildingId : undefined,
      buildingName:
        typeof cfg.config.buildingName === 'string' ? cfg.config.buildingName : cfg.sourceId,
      address:
        typeof cfg.config.address === 'string' ? cfg.config.address : 'Seattle, WA 98105',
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
