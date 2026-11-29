import type { ScrapedListing } from '../../shared/schemas';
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

export interface UwRentsPortfolioItem {
  id: number;
  slug: string;
  link: string;
  modified: string;
  title?: { rendered?: string };
  portfolio_category?: number[];
}

export interface UwRentsDetailParseResult {
  listing: ScrapedListing | null;
  available: boolean;
  warnings: string[];
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Parses uwrents.com `/avada_portfolio-sitemap.xml` as a public fallback index
 * when `/wp-json/wp/v2/avada_portfolio` returns 403.
 */
export function parseUwRentsSitemapXml(xml: string): UwRentsPortfolioItem[] {
  const items: UwRentsPortfolioItem[] = [];
  const urlBlocks = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)];
  for (let i = 0; i < urlBlocks.length; i++) {
    const block = urlBlocks[i]?.[1] ?? '';
    const loc = block.match(/<loc>\s*([^<\s]+)\s*<\/loc>/i)?.[1];
    if (!loc || !loc.includes('/portfolio-items/')) continue;
    const slugMatch = loc.match(/\/portfolio-items\/([^/?#]+)/i);
    if (!slugMatch?.[1]) continue;
    const slug = slugMatch[1].replace(/\/$/, '');
    const lastmod = block.match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i)?.[1] ?? '';
    items.push({
      id: i + 1,
      slug,
      link: loc.replace(/^http:\/\//, 'https://'),
      modified: lastmod,
      title: { rendered: slug.replace(/-/g, ' ') },
    });
  }
  return items;
}

/**
 * Pure parser for uwrents.com `/all-properties/` SSR summary page (graceful fallback
 * when WP-JSON returns 403 from edge IPs).
 */
export function parseUwRentsAllPropertiesHtml(
  html: string,
): { rawCount: number; listings: ScrapedListing[]; warnings: string[] } {
  const warnings: string[] = [];
  const listings: ScrapedListing[] = [];
  const seen = new Set<string>();

  // Match each heading link to /portfolio-items/<slug>/ followed by its bed/bath/rent paragraph up to the next <h3>
  const cardRegex =
    /<h3[^>]*>[\s\S]*?<a[^>]+href="(https?:\/\/uwrents\.com\/portfolio-items\/([^/"?#]+)\/?)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h3>([\s\S]{0,1200}?)(?=<h3\b|$)/gi;

  let rawCount = 0;
  for (const m of html.matchAll(cardRegex)) {
    rawCount += 1;
    const url = (m[1] ?? '').replace(/^http:\/\//, 'https://');
    const slug = (m[2] ?? '').trim();
    const title = decodeHtmlEntities(stripHtmlTags(m[3] ?? '')).trim();
    const trailingText = stripHtmlTags(m[4] ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '');

    if (!slug || seen.has(slug)) continue;
    seen.add(slug);

    const bedsMatch = trailingText.match(/(\d+(?:\.\d+)?)\s*Bed/i);
    const bathsMatch = trailingText.match(/(\d+(?:\.\d+)?)\s*Bath/i);
    const rentMatch = trailingText.match(/(\$\s*-?\s*[\d,]*\s*\/\s*month)/i);

    const bedsMin = bedsMatch?.[1] ? Number.parseFloat(bedsMatch[1]) : null;
    const bathsMin = bathsMatch?.[1] ? Number.parseFloat(bathsMatch[1]) : null;
    const parsedRent = parseRentRange(rentMatch?.[1] ?? null);
    if (parsedRent.warning) {
      warnings.push(`[uwrents:${slug}] ${parsedRent.warning}`);
    }

    const { normalizedAddress, unitNumber } = normalizeAddressAndUnit(
      `${title}, Seattle, WA 98105`,
    );

    listings.push({
      externalId: `uwrents:${slug}`,
      listingUrl: url,
      title: title || `UW Rents ${slug}`,
      address: normalizedAddress,
      buildingName: title || null,
      granularity: 'unit',
      unitNumber,
      housingType: inferHousingType({
        title,
        text: trailingText,
        beds: bedsMin,
        pricingBasis: 'whole_unit',
      }),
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
      sqftMin: null,
      sqftMax: null,
      availableDate: null,
      academicYearTag: null,
      isMfte: 'unknown',
      furnished: 'unknown',
      laundry: 'unknown',
      catsOk: 'unknown',
      dogsOk: 'unknown',
      parking: 'unknown',
      utilitiesIncluded: 'unknown',
    });
  }

  return { rawCount, listings, warnings };
}

/**
 * Pure parser for a single uwrents.com `/portfolio-items/<slug>/` HTML detail page.
 */
export function parseUwRentsDetailHtml(
  item: UwRentsPortfolioItem,
  html: string,
  now: Date = new Date(),
): UwRentsDetailParseResult {
  const warnings: string[] = [];
  const plainText = stripHtmlTags(html).replace(/[\u200B-\u200D\uFEFF]/g, '');
  const rawTitle = decodeHtmlEntities(item.title?.rendered ?? item.slug.replace(/-/g, ' ')).trim();

  // Extract academic year availability tags (e.g. "2026-2027 Available: Yes")
  const availMatches = [
    ...plainText.matchAll(/(20\d{2}\s*-\s*20\d{2})\s+Available\s*:\s*(Yes|No)/gi),
  ];

  let available = true;
  let academicYearTag: string | null = null;
  let inferredAvailableDate: string | null = null;

  if (availMatches.length > 0) {
    const yesMatch = availMatches.find((m) => (m[2] ?? '').toLowerCase() === 'yes');
    if (yesMatch) {
      available = true;
      academicYearTag = (yesMatch[1] ?? '').replace(/\s+/g, '');
      const startYear = academicYearTag.split('-')[0];
      if (startYear) {
        inferredAvailableDate = `${startYear}-09-01`;
      }
    } else {
      available = false;
      academicYearTag = (availMatches[0]?.[1] ?? '').replace(/\s+/g, '');
    }
  } else {
    const genericAvail = plainText.match(/\bAvailable\s*:\s*(Yes|No)\b/i);
    if (genericAvail && genericAvail[1]?.toLowerCase() === 'no') {
      available = false;
    }
  }

  if (!available) {
    return { listing: null, available: false, warnings };
  }

  const rentFieldMatch =
    plainText.match(/(?:Monthly\s+)?Rent\s*:\s*([^\n|•]{1,40})/i) ??
    plainText.match(/(\$\s*-?\s*[\d,]*\s*(?:\/\s*mo(?:nth)?|per\s+month))/i);
  const parsedRent = parseRentRange(rentFieldMatch?.[1] ?? null);
  if (parsedRent.warning) {
    warnings.push(`[uwrents:${item.slug}] ${parsedRent.warning}`);
  }

  const addrMatch =
    plainText.match(
      /Address\s*:\s*([0-9]{3,5}\s+[^|\n•]{5,100}?(?:Seattle,?\s*WA(?:\s*981\d{2})?)?)(?:\s+(?:Bedrooms?|Bathrooms?|Rent|Walk|Available|Parking|Laundry)|$)/i,
    ) ??
    plainText.match(
      /\b(\d{4,5}\s+(?:NE|NW|N|E|W|S)?\s*[A-Za-z0-9.\s]+?(?:Ave|St|Way|Pl|Blvd|Dr)\s*(?:NE|NW|N|E|W|S)?(?:\s+(?:Unit|Apt|#)\s*[A-Za-z0-9-]+)?,\s*Seattle,?\s*WA(?:\s*981\d{2})?)\b/i,
    );

  const rawAddress = (addrMatch?.[1] ?? rawTitle).trim();
  const { normalizedAddress, unitNumber } = normalizeAddressAndUnit(rawAddress);

  const bedsMatch =
    plainText.match(/Bedrooms?\s*:\s*(\d+(?:\.\d+)?)/i) ??
    plainText.match(/\b(\d+)\s*(?:BR|Bedrooms?|Beds?)\b/i) ??
    rawTitle.match(/\b(\d+)\s*(?:BR|Bed)\b/i);
  const bedsMin = bedsMatch?.[1] ? Number.parseFloat(bedsMatch[1]) : null;

  const bathsMatch =
    plainText.match(/Bathrooms?\s*:\s*(\d+(?:\.\d+)?)/i) ??
    plainText.match(/\b(\d+(?:\.\d+)?)\s*(?:BA|Bathrooms?|Baths?)\b/i);
  const bathsMin = bathsMatch?.[1] ? Number.parseFloat(bathsMatch[1]) : null;

  const sqftMatch = plainText.match(/\b([\d,]{3,5})\s*(?:sq\.?\s*ft\.?|sqft)\b/i);
  const sqftMin = sqftMatch?.[1] ? Number.parseInt(sqftMatch[1].replace(/,/g, ''), 10) : null;

  const moveInMatch = plainText.match(
    /(?:Available\s+Date|Move-?in|Lease\s+Start)\s*:\s*([A-Za-z0-9,/\s-]{4,30})/i,
  );
  const explicitDate = parseAvailableDate(moveInMatch?.[1] ?? null, now);
  const availableDate = explicitDate ?? inferredAvailableDate;

  const housingType = inferHousingType({
    title: rawTitle,
    text: plainText,
    beds: bedsMin,
    pricingBasis: 'whole_unit',
  });

  const pets = detectPets(plainText);
  const laundry = detectLaundry(plainText);
  const furnished = detectFurnished(plainText);
  const parking = /\b(?:off[\s-]street\s+)?parking\s*(?::\s*yes|included|available)\b/i.test(plainText)
    ? 'yes'
    : /\bno\s+parking\b/i.test(plainText)
      ? 'no'
      : 'unknown';
  const utilities = /\butilities\s+included\b/i.test(plainText) ? 'yes' : 'unknown';

  const listingUrl = item.link.startsWith('http')
    ? item.link.replace(/^http:\/\//, 'https://')
    : `https://uwrents.com/portfolio-items/${item.slug}/`;

  const listing: ScrapedListing = {
    externalId: `uwrents:${item.id}`,
    listingUrl,
    title: rawTitle || `UW Rents ${item.slug}`,
    address: normalizedAddress,
    buildingName: rawTitle || null,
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
    sqftMin: sqftMin && sqftMin >= 80 && sqftMin <= 12000 ? sqftMin : null,
    sqftMax: sqftMin && sqftMin >= 80 && sqftMin <= 12000 ? sqftMin : null,
    availableDate,
    academicYearTag,
    isMfte: detectMfte(plainText),
    furnished,
    laundry,
    catsOk: pets.catsOk,
    dogsOk: pets.dogsOk,
    parking,
    utilitiesIncluded: utilities,
  };

  return { listing, available: true, warnings };
}

const UWRENTS_HEADERS = {
  'User-Agent': 'curl/8.7.1',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
  'Accept-Language': 'en-US,en;q=0.9',
};

export const uwRentsAdapter: HousingSourceAdapter = {
  adapterType: 'uwrents_wp',

  async fetchAndParse(cfg: AdapterSourceConfig, ctx: AdapterContext = {}): Promise<AdapterResult> {
    const start = Date.now();
    const warnings: string[] = [];
    const maxDetailsPerRun =
      typeof cfg.config.maxDetailsPerRun === 'number' ? cfg.config.maxDetailsPerRun : 15;
    const politeDelayMs = ctx.politeDelayMs ?? 150;

    let items: UwRentsPortfolioItem[] = [];
    let indexStatus = 200;

    // 1. Primary: WP-JSON index
    const indexRes = await safeFetch(cfg.baseUrl, {
      category: 'scrape',
      headers: { ...UWRENTS_HEADERS, Accept: 'application/json,text/html;q=0.8,*/*;q=0.5' },
      fetchImpl: ctx.fetchImpl,
    });
    indexStatus = indexRes.status;

    if (indexRes.ok) {
      try {
        const parsed = JSON.parse(indexRes.text) as UwRentsPortfolioItem[];
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        warnings.push('uwrents WP-JSON returned non-JSON body; trying public sitemap fallback');
      }
    } else {
      warnings.push(`uwrents WP-JSON returned HTTP ${indexRes.status}; falling back to public sitemap/all-properties`);
    }

    // 2. Fallback A: public robots.txt-listed sitemap (`avada_portfolio-sitemap.xml`)
    if (items.length === 0) {
      const smRes = await safeFetch('https://uwrents.com/avada_portfolio-sitemap.xml', {
        category: 'scrape',
        headers: UWRENTS_HEADERS,
        fetchImpl: ctx.fetchImpl,
      });
      if (smRes.ok) {
        items = parseUwRentsSitemapXml(smRes.text);
        indexStatus = smRes.status;
      } else {
        warnings.push(`uwrents sitemap returned HTTP ${smRes.status}; trying /all-properties/`);
      }
    }

    // 3. Fallback B: public `/all-properties/` HTML summary page
    if (items.length === 0) {
      const allRes = await safeFetch('https://uwrents.com/all-properties/', {
        category: 'scrape',
        headers: UWRENTS_HEADERS,
        fetchImpl: ctx.fetchImpl,
      });
      if (!allRes.ok) {
        throw new Error(
          `uwrents public endpoints unavailable (wp-json HTTP ${indexRes.status}, all-properties HTTP ${allRes.status})`,
        );
      }
      const fallback = parseUwRentsAllPropertiesHtml(allRes.text);
      return {
        sourceId: cfg.sourceId,
        httpStatus: allRes.status,
        durationMs: Date.now() - start,
        rawCount: fallback.rawCount,
        listings: fallback.listings,
        warnings: [...warnings, ...fallback.warnings],
        nextCursor: null,
        partialSweep: false,
      };
    }

    const prevModified =
      (cfg.cursor?.modifiedBySlug as Record<string, string> | undefined) ?? {};
    const nextModified: Record<string, string> = { ...prevModified };

    const changed = items.filter((it) => prevModified[it.slug] !== it.modified);
    const unchanged = items.filter((it) => prevModified[it.slug] === it.modified);
    const toFetch = [...changed, ...unchanged].slice(0, maxDetailsPerRun);
    const partialSweep = toFetch.length < items.length;

    const listings: ScrapedListing[] = [];

    for (let i = 0; i < toFetch.length; i++) {
      const item = toFetch[i]!;
      const detailUrl = `https://uwrents.com/portfolio-items/${encodeURIComponent(item.slug)}/`;
      try {
        if (i > 0 && politeDelayMs > 0) {
          await delay(politeDelayMs);
        }
        const detailRes = await safeFetch(detailUrl, {
          category: 'scrape',
          headers: UWRENTS_HEADERS,
          fetchImpl: ctx.fetchImpl,
        });
        if (!detailRes.ok) {
          warnings.push(`[uwrents:${item.slug}] Detail HTTP ${detailRes.status}`);
          continue;
        }
        const parsed = parseUwRentsDetailHtml(item, detailRes.text, ctx.now);
        warnings.push(...parsed.warnings);
        nextModified[item.slug] = item.modified;
        if (parsed.listing) {
          listings.push(parsed.listing);
        }
      } catch (err) {
        warnings.push(
          `[uwrents:${item.slug}] Fetch/parse error: ${err instanceof Error ? err.message : 'unknown'}`,
        );
      }
    }

    return {
      sourceId: cfg.sourceId,
      httpStatus: indexStatus,
      durationMs: Date.now() - start,
      rawCount: toFetch.length,
      listings,
      warnings,
      nextCursor: { modifiedBySlug: nextModified },
      partialSweep,
    };
  },
};
