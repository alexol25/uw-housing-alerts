import type { ScrapedListing } from '../../shared/schemas';
import {
  detectLaundry,
  detectMfte,
  detectPets,
  inferHousingType,
  parseAvailableDate,
  parseRentRange,
  stripHtmlTags,
} from '../pipeline/normalize';
import { safeFetch } from '../security/safeFetch';
import type { AdapterContext, AdapterResult, AdapterSourceConfig, HousingSourceAdapter } from './types';

export interface EntrataParseOptions {
  sourceId: string;
  baseUrl: string;
  buildingId?: string;
  buildingName: string;
  address: string;
  furnished?: 'yes' | 'no' | 'unknown';
  now?: Date;
}

export interface EntrataParseResult {
  rawCount: number;
  listings: ScrapedListing[];
  warnings: string[];
}

function parseBedsFromText(text: string): number | null {
  if (/\bstudio\b/i.test(text)) return 0;
  const m = text.match(/\b(\d+)\s*(?:Bedrooms?|Beds?|BR|BD)\b/i);
  return m?.[1] ? Number.parseFloat(m[1]) : null;
}

function parseBathsFromText(text: string): number | null {
  const m = text.match(/\b(\d+(?:\.\d+)?)\s*(?:Bathrooms?|Baths?|BA)\b/i);
  return m?.[1] ? Number.parseFloat(m[1]) : null;
}

function parseSqftFromText(text: string): number | null {
  const m = text.match(/\b([\d,]{3,4})\s*(?:sq\.?\s*ft\.?|sqft|sf)\b/i);
  if (!m?.[1]) return null;
  const val = Number.parseInt(m[1].replace(/,/g, ''), 10);
  return val >= 80 && val <= 12000 ? val : null;
}

/**
 * Pure parser for WordPress + Entrata SSR `/floor-plans/` pages:
 * - Format A: Theory U-District (`.floor-plan-box` + `.floor-details` + `#unit_<id>` popups)
 * - Format B: Trailside Student Living (`<section class="content-image">` per floorplan)
 * - Format C: Generic `.floorplan-card` / `.fp-card` / `.entrata-fp` cards
 */
export function parseEntrataFloorPlansHtml(
  html: string,
  opts: EntrataParseOptions,
): EntrataParseResult {
  const warnings: string[] = [];
  const listings: ScrapedListing[] = [];
  const seenKeys = new Set<string>();
  const origin = new URL(opts.baseUrl).origin;
  const pageText = stripHtmlTags(html);
  const pagePets = detectPets(pageText);
  const pageLaundry = detectLaundry(pageText);

  const pushPlan = (params: {
    planId: string;
    planName: string;
    rentMin: number | null;
    rentMax: number | null;
    bedsMin: number | null;
    bathsMin: number | null;
    sqftMin: number | null;
    availableDate: string | null;
    listingUrl: string;
    cardText: string;
  }) => {
    if (seenKeys.has(params.planId)) return;
    seenKeys.add(params.planId);

    const housingType =
      params.bedsMin === 0
        ? 'studio'
        : inferHousingType({
            title: `${opts.buildingName} ${params.planName}`,
            text: `${params.cardText} by-the-bed`,
            beds: params.bedsMin,
            pricingBasis: 'per_bed',
          });

    listings.push({
      externalId: `${opts.sourceId}:${params.planId}`,
      listingUrl: params.listingUrl,
      title: `${opts.buildingName} — ${params.planName}`,
      address: opts.address,
      buildingId: opts.buildingId,
      buildingName: opts.buildingName,
      granularity: 'floorplan',
      unitNumber: null,
      housingType,
      pricingBasis: 'per_bed',
      rentMin: params.rentMin,
      rentMax: params.rentMax ?? params.rentMin,
      rentPerBedMin: params.rentMin,
      bedsMin: params.bedsMin,
      bedsMax: params.bedsMin,
      bathsMin: params.bathsMin,
      sqftMin: params.sqftMin,
      sqftMax: params.sqftMin,
      availableDate: params.availableDate,
      academicYearTag: null,
      isMfte: detectMfte(params.cardText),
      furnished: opts.furnished ?? 'yes',
      laundry: detectLaundry(params.cardText) !== 'unknown' ? detectLaundry(params.cardText) : pageLaundry,
      catsOk: pagePets.catsOk,
      dogsOk: pagePets.dogsOk,
      parking: /\bparking|garage\b/i.test(pageText) ? 'yes' : 'unknown',
      utilitiesIncluded: /\butilities\s+included|wi-?fi\s+included\b/i.test(pageText)
        ? 'yes'
        : 'unknown',
    });
  };

  // --- Format A: Theory U-District (`.floor-plan-box` + `.floor-details`) ---
  const theoryBlocks = html
    .split(/(?=<div[^>]+class="[^"]*\bfloor-plan-box\b[^"]*")/i)
    .filter((b) => /^<div[^>]+class="[^"]*\bfloor-plan-box\b[^"]*"/i.test(b));

  if (theoryBlocks.length > 0) {
    // Index optional popup blocks (`id="unit_802543"`) for sqft/baths metadata
    const popupById = new Map<string, string>();
    const popupSplit = html
      .split(/(?=<div[^>]+id="unit_[a-zA-Z0-9_-]+"[^>]*class="[^"]*floor-plan-popup[^"]*")/i)
      .filter((b) => /^<div[^>]+id="unit_/i.test(b));
    for (const pop of popupSplit) {
      const pid = pop.match(/\bid="unit_([a-zA-Z0-9_-]+)"/i)?.[1];
      if (pid) popupById.set(pid, pop.slice(0, 4000));
    }

    for (let i = 0; i < theoryBlocks.length; i++) {
      const block = theoryBlocks[i]!.slice(0, 6000);
      const dataId = block.match(/data-id="([^"]+)"/i)?.[1] ?? `plan-${i + 1}`;
      const titleRaw =
        block.match(/<div[^>]+class="[^"]*\bfloor-title\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] ??
        `Plan ${dataId}`;
      const planName = stripHtmlTags(titleRaw).trim();
      if (!planName) continue;

      const cardText = stripHtmlTags(block);
      if (/\b(?:sold\s+out|unavailable|0\s+available)\b/i.test(cardText) && !/\bnow\s+leasing\b/i.test(cardText)) {
        continue;
      }

      // Extract all `.fp-price-value` spans (handles Shared + Private room pricing lines)
      const priceVals: number[] = [];
      for (const m of block.matchAll(/<span[^>]+class="[^"]*\bfp-price-value\b[^"]*"[^>]*>([\s\S]*?)<\/span>/gi)) {
        const parsed = parseRentRange(stripHtmlTags(m[1] ?? '').replace(/\*/g, ''));
        if (parsed.min != null) priceVals.push(parsed.min);
        if (parsed.max != null) priceVals.push(parsed.max);
      }
      const rentMin = priceVals.length > 0 ? Math.min(...priceVals) : parseRentRange(cardText).min;
      const rentMax = priceVals.length > 0 ? Math.max(...priceVals) : rentMin;

      const popupText = popupById.has(dataId) ? stripHtmlTags(popupById.get(dataId)!) : '';
      const combinedText = `${cardText} ${popupText}`;
      const bedRaw =
        block.match(/<div[^>]+class="[^"]*\bfp-bed-count\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] ??
        combinedText;

      pushPlan({
        planId: `${dataId}-${planName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        planName,
        rentMin,
        rentMax,
        bedsMin: parseBedsFromText(stripHtmlTags(bedRaw)),
        bathsMin: parseBathsFromText(combinedText),
        sqftMin: parseSqftFromText(combinedText),
        availableDate: parseAvailableDate(combinedText, opts.now),
        listingUrl: `${opts.baseUrl}#unit_${encodeURIComponent(dataId)}`,
        cardText: combinedText,
      });
    }

    return { rawCount: theoryBlocks.length, listings, warnings };
  }

  // --- Format B: Trailside Student Living (`<section class="content-image">`) ---
  const trailsideSections = html
    .split(/(?=<section[^>]+class="[^"]*\bcontent-image\b[^"]*")/i)
    .filter(
      (b) =>
        /^<section[^>]+class="[^"]*\bcontent-image\b[^"]*"/i.test(b) &&
        /(?:Starting\s+at|Sq\.\s*Ft\.|\d+\s*Bath|Studio)/i.test(b),
    );

  if (trailsideSections.length > 0) {
    for (let i = 0; i < trailsideSections.length; i++) {
      const sec = trailsideSections[i]!.slice(0, 5000);
      const planName = stripHtmlTags(
        sec.match(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/i)?.[1] ?? `Plan ${i + 1}`,
      ).trim();
      if (!planName) continue;

      // Strip crossed-out <del>...</del> original prices so discounted current price is used!
      const withoutDel = sec.replace(/<del\b[^>]*>[\s\S]*?<\/del>/gi, ' ');
      const cleanText = stripHtmlTags(withoutDel);

      if (/\b(?:sold\s+out|waitlist\s+only|0\s+available)\b/i.test(cleanText)) {
        continue;
      }

      const priceLine =
        cleanText.match(/Starting\s+at\s*([^\n•]{1,40})/i)?.[1] ??
        cleanText.match(/(\$[\d,]{3,5}(?:\s*-\s*\$?[\d,]{3,5})?)/)?.[1] ??
        null;
      const parsedRent = parseRentRange(priceLine);

      const applyHref = sec.match(/<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>/i)?.[1];
      const listingUrl = applyHref ?? opts.baseUrl;

      const roomVariant = /\bshared\s+bedroom\b/i.test(cleanText)
        ? 'Shared'
        : /\bprivate\s+bedroom\b/i.test(cleanText)
          ? 'Private'
          : '';
      const displayName = roomVariant ? `${planName} (${roomVariant})` : planName;
      const planId = `${displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${i + 1}`;

      pushPlan({
        planId,
        planName: displayName,
        rentMin: parsedRent.min,
        rentMax: parsedRent.max,
        bedsMin: parseBedsFromText(cleanText),
        bathsMin: parseBathsFromText(cleanText),
        sqftMin: parseSqftFromText(cleanText),
        availableDate: parseAvailableDate(cleanText, opts.now),
        listingUrl,
        cardText: cleanText,
      });
    }

    return { rawCount: trailsideSections.length, listings, warnings };
  }

  // --- Format C: Generic floorplan cards (`.floorplan-card`, `.fp-card`, `.entrata-fp`) ---
  const cardBlocks = html.split(
    /(?=<(?:div|article|li)[^>]+class="[^"]*(?:floor[-_]?plan[-_]?card|fp[-_]?card|floor[-_]?plan[-_]?item|floorplan-unit|entrata-fp)[^"]*")/i,
  );
  const cards = cardBlocks.filter((b) =>
    /<(?:div|article|li)[^>]+class="[^"]*(?:floor[-_]?plan[-_]?card|fp[-_]?card|floor[-_]?plan[-_]?item|floorplan-unit|entrata-fp)[^"]*"/i.test(
      b,
    ),
  );

  for (let i = 0; i < cards.length; i++) {
    const card = cards[i]!;
    const cardText = stripHtmlTags(card);
    if (/\b(?:sold\s+out|unavailable|0\s+available)\b/i.test(cardText) && !/\bavailable\s+now\b/i.test(cardText)) {
      continue;
    }

    const nameRaw =
      card.match(/<h[2-4][^>]*>([\s\S]*?)<\/h[2-4]>/i)?.[1] ??
      card.match(/data-floorplan-name="([^"]+)"/i)?.[1] ??
      `Plan ${i + 1}`;
    const planName = stripHtmlTags(nameRaw).trim() || `Plan ${i + 1}`;
    const planId =
      card.match(/data-floorplan-id="([^"]+)"/i)?.[1] ??
      planName.toLowerCase().replace(/[^a-z0-9]+/g, '-');

    const rentText =
      card.match(/(?:starting\s+at|from|rent)\s*:?\s*(\$[\d,]+(?:\s*-\s*\$?[\d,]+)?)/i)?.[1] ??
      cardText.match(/(\$[\d,]{3,5}(?:\s*-\s*\$?[\d,]{3,5})?)(?:\s*\/\s*(?:bed|mo|month))?/i)?.[1] ??
      null;
    const parsedRent = parseRentRange(rentText);

    const hrefMatch = card.match(/href="([^"]+)"/i)?.[1];
    const listingUrl =
      hrefMatch && !hrefMatch.startsWith('#') && !hrefMatch.startsWith('javascript:')
        ? new URL(hrefMatch, origin).toString()
        : opts.baseUrl;

    const availMatch = cardText.match(/(?:available|move[- ]in)\s*:?\s*([A-Za-z0-9,/\s-]{3,24})/i);

    pushPlan({
      planId,
      planName,
      rentMin: parsedRent.min,
      rentMax: parsedRent.max,
      bedsMin: parseBedsFromText(cardText),
      bathsMin: parseBathsFromText(cardText),
      sqftMin: parseSqftFromText(cardText),
      availableDate: parseAvailableDate(availMatch?.[1] ?? null, opts.now),
      listingUrl,
      cardText,
    });
  }

  return {
    rawCount: cards.length,
    listings,
    warnings,
  };
}

export const entrataAdapter: HousingSourceAdapter = {
  adapterType: 'entrata_wp',

  async fetchAndParse(cfg: AdapterSourceConfig, ctx: AdapterContext = {}): Promise<AdapterResult> {
    const start = Date.now();
    const res = await safeFetch(cfg.baseUrl, {
      category: 'scrape',
      fetchImpl: ctx.fetchImpl,
    });

    if (!res.ok) {
      throw new Error(`${cfg.sourceId} Entrata returned HTTP ${res.status}`);
    }

    const parsed = parseEntrataFloorPlansHtml(res.text, {
      sourceId: cfg.sourceId,
      baseUrl: cfg.baseUrl,
      buildingId: typeof cfg.config.buildingId === 'string' ? cfg.config.buildingId : undefined,
      buildingName:
        typeof cfg.config.buildingName === 'string' ? cfg.config.buildingName : cfg.sourceId,
      address:
        typeof cfg.config.address === 'string' ? cfg.config.address : 'Seattle, WA 98105',
      furnished:
        cfg.config.furnished === 'yes' || cfg.config.furnished === 'no'
          ? cfg.config.furnished
          : 'yes',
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
