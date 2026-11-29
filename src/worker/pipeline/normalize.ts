import type { HousingType, PricingBasis, TriState, LaundryState } from '../../shared/types';
import { sha256Hex } from '../crypto';

const DIRECTIONAL_MAP: Record<string, string> = {
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
};

const SUFFIX_MAP: Record<string, string> = {
  AVENUE: 'AVE',
  STREET: 'ST',
  PLACE: 'PL',
  BOULEVARD: 'BLVD',
  DRIVE: 'DR',
  COURT: 'CT',
  LANE: 'LN',
  ROAD: 'RD',
  TERRACE: 'TER',
  PARKWAY: 'PKWY',
  CIRCLE: 'CIR',
  WAY: 'WAY',
};

export interface NormalizedAddressResult {
  normalizedAddress: string;
  streetOnly: string;
  unitNumber: string | null;
}

/**
 * Normalizes a Seattle/UW street address using USPS conventions and extracts any unit token
 * (e.g. "Unit A", "Apt #304", "#2B") while ignoring floorplan labels ("Plan B2").
 */
export function normalizeAddressAndUnit(rawAddress: string): NormalizedAddressResult {
  const cleaned = decodeHtmlEntities(rawAddress)
    .replace(/\s+/g, ' ')
    .trim();

  // Split street from city/state/zip if comma-separated
  const commaParts = cleaned.split(',').map((p) => p.trim()).filter(Boolean);
  let streetPart = commaParts[0] ?? cleaned;
  let cityStateZip = commaParts.slice(1).join(', ').toUpperCase();

  // Extract unit designators (Unit A, Apt #B, #304, Ste 200) — NOT "Plan B2" or "Floorplan A"
  let unitNumber: string | null = null;
  const unitRegex =
    /(?:^|\s)(?:UNIT|APT\.?|APARTMENT|SUITE|STE\.?|RM\.?|ROOM|#)\s*#?\s*([A-Z0-9][A-Z0-9-]{0,11})\b/i;
  const planGuardRegex = /\b(?:FLOOR\s*PLAN|PLAN)\s+[A-Z0-9-]+\b/i;

  if (!planGuardRegex.test(streetPart)) {
    const unitMatch = streetPart.match(unitRegex);
    if (unitMatch && unitMatch[1]) {
      unitNumber = unitMatch[1].toUpperCase().replace(/^#/, '');
      streetPart = streetPart.replace(unitRegex, ' ').replace(/\s+/g, ' ').trim();
    }
  }

  // Strip stray punctuation in street part and standardize tokens
  const tokens = streetPart
    .toUpperCase()
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((tok) => {
      if (DIRECTIONAL_MAP[tok]) return DIRECTIONAL_MAP[tok]!;
      if (SUFFIX_MAP[tok]) return SUFFIX_MAP[tok]!;
      return tok;
    });

  // Unify Seattle quadrant placement for numbered streets like "NE 45TH ST" vs "45TH ST NE"
  // Keep standard USPS ordering: <house_num> <dir>? <street> <suffix>? <dir>?
  const streetOnly = tokens.join(' ');

  if (!cityStateZip) {
    cityStateZip = 'SEATTLE, WA';
  } else {
    cityStateZip = cityStateZip
      .replace(/\bWASHINGTON\b/g, 'WA')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cityStateZip.includes('WA')) {
      cityStateZip = `${cityStateZip}, WA`;
    }
  }

  const normalizedAddress = `${streetOnly}, ${cityStateZip}`.replace(/,\s*,/g, ',').trim();

  return {
    normalizedAddress,
    streetOnly,
    unitNumber,
  };
}

export function normalizeUnitToken(rawUnit: string | null | undefined): string | null {
  if (!rawUnit) return null;
  const trimmed = rawUnit.trim();
  if (!trimmed) return null;
  if (/\b(?:floor\s*plan|plan)\b/i.test(trimmed)) return null;
  const cleaned = trimmed
    .replace(/^(?:unit|apt\.?|apartment|suite|ste\.?|rm\.?|room|#)\s*/i, '')
    .replace(/^#/, '')
    .trim()
    .toUpperCase();
  if (!cleaned || cleaned.length > 20) return null;
  return cleaned;
}

export interface ParsedRentRange {
  min: number | null;
  max: number | null;
  warning?: string;
}

/**
 * Parses rent strings safely, quarantining typos like "$ -4 /month", blank "$ /month",
 * or "Call for pricing".
 */
export function parseRentRange(raw: string | number | null | undefined): ParsedRentRange {
  if (raw == null) return { min: null, max: null };
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 350 || raw > 25000) {
      return { min: null, max: null, warning: `Out-of-bounds numeric rent: ${raw}` };
    }
    const rounded = Math.round(raw);
    return { min: rounded, max: rounded };
  }

  const text = decodeHtmlEntities(raw).trim();
  if (!text) return { min: null, max: null };
  if (/call\s+for|contact|tbd|inquire/i.test(text)) {
    return { min: null, max: null };
  }

  // Catch explicit negative rent typos like "$ -4 /month" or "$-4"
  if (/\$\s*-\s*\d+/.test(text) || /^-\s*\d+/.test(text)) {
    return { min: null, max: null, warning: `Sanitized malformed negative rent: "${text.slice(0, 40)}"` };
  }

  // Extract dollar-like numbers ($1,250 or 1250)
  const matches = [...text.matchAll(/\$?\s*(\d{1,2}(?:,\d{3})+|\d{3,5})(?:\.\d{2})?/g)];
  const nums: number[] = [];
  for (const m of matches) {
    const val = Number.parseInt((m[1] ?? '').replace(/,/g, ''), 10);
    if (Number.isFinite(val) && val >= 350 && val <= 25000) {
      nums.push(val);
    }
  }

  if (nums.length === 0) {
    return { min: null, max: null, warning: `No valid rent found in "${text.slice(0, 40)}"` };
  }

  const min = Math.min(...nums);
  const max = Math.max(...nums);
  return { min, max };
}

const MONTH_MAP: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
};

export function parseAvailableDate(
  raw: string | null | undefined,
  referenceDate: Date = new Date(),
): string | null {
  if (!raw) return null;
  const text = decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim();
  if (!text) return null;

  if (/\b(?:available\s+)?(?:now|immediately|today|immediate)\b/i.test(text)) {
    return referenceDate.toISOString().slice(0, 10);
  }

  // ISO YYYY-MM-DD
  const isoMatch = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  // MM/DD/YYYY or M/D/YY
  const slashMatch = text.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/);
  if (slashMatch) {
    const mm = slashMatch[1]!.padStart(2, '0');
    const dd = slashMatch[2]!.padStart(2, '0');
    const yy = slashMatch[3]!.length === 2 ? `20${slashMatch[3]}` : slashMatch[3]!;
    return `${yy}-${mm}-${dd}`;
  }

  // Month Day, Year (e.g. "Sep 1, 2026" or "September 1st 2026" or "Sep 1")
  const namedMatch = text.match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(20\d{2}))?\b/i,
  );
  if (namedMatch) {
    const mm = MONTH_MAP[namedMatch[1]!.toLowerCase()];
    const dd = namedMatch[2]!.padStart(2, '0');
    if (mm) {
      let year = namedMatch[3] ? Number.parseInt(namedMatch[3], 10) : referenceDate.getUTCFullYear();
      const candidate = `${year}-${mm}-${dd}`;
      if (!namedMatch[3] && candidate < referenceDate.toISOString().slice(0, 10)) {
        year += 1;
      }
      return `${year}-${mm}-${dd}`;
    }
  }

  return null;
}

export function inferHousingType(params: {
  title?: string | null;
  text?: string | null;
  beds?: number | null;
  pricingBasis?: PricingBasis;
  detectMicroStudio?: boolean;
}): HousingType {
  const combined = `${params.title ?? ''} ${params.text ?? ''}`.toLowerCase();

  if (
    params.detectMicroStudio ||
    /\b(apodment|micro[\s-]?studio|micro[\s-]?housing|micro[\s-]?unit|shared\s+kitchen)\b/i.test(
      combined,
    )
  ) {
    if (
      /\b(apodment|micro[\s-]?studio|micro[\s-]?housing|micro[\s-]?unit|shared\s+kitchen)\b/i.test(
        combined,
      )
    ) {
      return 'micro_studio';
    }
  }

  if (
    params.pricingBasis === 'per_bed' &&
    /\b(co-?living|private\s+room|shared\s+suite|by[\s-]the[\s-]bed|bedspace)\b/i.test(combined)
  ) {
    return 'private_room_shared';
  }

  if (/\b(house|townhome|townhouse|duplex|single[\s-]family)\b/i.test(combined)) {
    if (params.beds != null && params.beds >= 4) return 'house';
    if (/\bhouse\b/i.test(combined)) return 'house';
  }

  if (/\bstudio\b/i.test(combined) || params.beds === 0) {
    return 'studio';
  }

  if (params.beds != null) {
    if (params.beds < 1) return 'studio';
    if (params.beds < 2) return '1br';
    if (params.beds < 3) return '2br';
    if (params.beds < 4) return '3br';
    return '4br_plus';
  }

  if (/\b1\s*(?:br|bed|bd)\b/i.test(combined)) return '1br';
  if (/\b2\s*(?:br|bed|bd)\b/i.test(combined)) return '2br';
  if (/\b3\s*(?:br|bed|bd)\b/i.test(combined)) return '3br';
  if (/\b(?:[4-9]|1\d)\s*(?:br|bed|bd)\b/i.test(combined)) return '4br_plus';

  return params.pricingBasis === 'per_bed' ? 'private_room_shared' : 'studio';
}

export function detectMfte(text: string): TriState {
  if (/\b(mfte|multifamily\s+tax\s+exemption|income[\s-]restricted|affordable\s+housing\s+program|ami\s+limit)\b/i.test(text)) {
    return 'yes';
  }
  return 'unknown';
}

export function detectLaundry(text: string): LaundryState {
  if (/\b(in[\s-]unit\s+(?:laundry|washer|w\/d)|washer\s*(?:&|and|\/)\s*dryer\s+in\s+(?:unit|home|apt))\b/i.test(text)) {
    return 'in_unit';
  }
  if (/\b(on[\s-]site\s+laundry|laundry\s+(?:in\s+building|room|facilities)|shared\s+laundry|coin[\s-]op)\b/i.test(text)) {
    return 'in_building';
  }
  if (/\bno\s+laundry\b/i.test(text)) {
    return 'none';
  }
  return 'unknown';
}

export function detectPets(text: string): { catsOk: TriState; dogsOk: TriState } {
  if (/\bno\s+pets(?:\s+allowed)?\b/i.test(text)) {
    return { catsOk: 'no', dogsOk: 'no' };
  }
  let catsOk: TriState = 'unknown';
  let dogsOk: TriState = 'unknown';

  if (
    /\b(?:pet[\s-]friendly|pets\s+(?:ok|allowed|welcome)|(?:cats?\s*(?:&|and)\s*dogs?|dogs?\s*(?:&|and)\s*cats?)\s+(?:ok|allowed|welcome))\b/i.test(
      text,
    )
  ) {
    catsOk = 'yes';
    dogsOk = 'yes';
  }
  if (/\bcats?\s+(?:ok|allowed|welcome|only)\b/i.test(text)) {
    catsOk = 'yes';
  }
  if (/\bno\s+cats?\b/i.test(text)) {
    catsOk = 'no';
  }
  if (/\bdogs?\s+(?:ok|allowed|welcome)\b/i.test(text)) {
    dogsOk = 'yes';
  }
  if (/\bno\s+dogs?|cats?\s+only\b/i.test(text)) {
    dogsOk = 'no';
  }

  return { catsOk, dogsOk };
}

export function detectFurnished(text: string): TriState {
  if (/\bunfurnished\b/i.test(text)) return 'no';
  if (/\b(?:fully\s+)?furnished\b/i.test(text)) return 'yes';
  return 'unknown';
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ndash;|&#8211;/gi, '-')
    .replace(/&mdash;|&#8212;/gi, '-')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number.parseInt(code, 10)));
}

export function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

export async function buildTier1DedupKey(params: {
  normalizedAddress: string;
  unitNumber: string | null;
  pricingBasis: PricingBasis;
  floorplanKey?: string | null;
}): Promise<string> {
  const unitOrPlan = params.unitNumber
    ? `U:${params.unitNumber.toUpperCase()}`
    : `P:${(params.floorplanKey ?? 'DEFAULT').toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 64)}`;
  const raw = `${params.normalizedAddress.toUpperCase()}|${unitOrPlan}|${params.pricingBasis}`;
  return sha256Hex(raw);
}

export async function computeListingContentHash(fields: {
  rentMin: number | null;
  rentMax: number | null;
  availableDate: string | null;
  housingType: HousingType;
  pricingBasis: PricingBasis;
  title: string;
}): Promise<string> {
  return sha256Hex(
    JSON.stringify([
      fields.rentMin,
      fields.rentMax,
      fields.availableDate,
      fields.housingType,
      fields.pricingBasis,
      fields.title.trim().toLowerCase(),
    ]),
  );
}
