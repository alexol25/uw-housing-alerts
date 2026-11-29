import { z } from 'zod';

export const HOUSING_TYPES = [
  'micro_studio',
  'studio',
  '1br',
  '2br',
  '3br',
  '4br_plus',
  'private_room_shared',
  'house',
] as const;

export const MICRO_ZONES = [
  'west_campus',
  'u_district_ave',
  'north_of_45th',
  'greek_row',
  'u_village',
  'ravenna',
  'roosevelt',
  'wallingford_west_i5',
  'montlake_south_water',
  'eastlake_south_water',
  'other_seattle',
] as const;

export const CAMPUS_ANCHOR_IDS = [
  'red_square',
  'uw_medical_south',
  'allen_center_cse',
  'udistrict_link',
  'west_campus_dorms',
] as const;

export const TRI_STATE = ['yes', 'no', 'unknown'] as const;
export const LAUNDRY_STATE = ['in_unit', 'in_building', 'none', 'unknown'] as const;
export const PRICING_BASIS = ['whole_unit', 'per_bed', 'unknown'] as const;

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Please enter a valid email address')
  .max(254);

export const magicLinkRequestSchema = z.object({
  email: emailSchema,
  turnstileToken: z.string().max(2048).optional(),
});

const isoDateOrNullSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD')
  .nullable()
  .optional();

export const criteriaInputSchema = z
  .object({
    active: z.boolean().optional().default(true),
    campus_anchor: z.enum(CAMPUS_ANCHOR_IDS).default('red_square'),
    max_distance_miles: z.number().min(0.1).max(3.0).default(1.0),
    excluded_micro_zones: z.array(z.enum(MICRO_ZONES)).max(15).default([]),
    pricing_mode: z.enum(['whole_unit', 'per_bed']).default('whole_unit'),
    min_rent: z.number().int().min(0).max(20000).nullable().optional().default(null),
    max_rent: z.number().int().min(200).max(25000).nullable().optional().default(null),
    max_rent_per_bed: z.number().int().min(200).max(8000).nullable().optional().default(null),
    housing_types: z.array(z.enum(HOUSING_TYPES)).min(1, 'Select at least one housing type').max(8),
    move_in_earliest: isoDateOrNullSchema.default(null),
    move_in_latest: isoDateOrNullSchema.default(null),
    move_in_buffer_days: z.number().int().min(0).max(90).default(14),
    req_laundry: z.enum(['any', 'in_building', 'in_unit']).default('any'),
    req_cats_ok: z.boolean().default(false),
    req_dogs_ok: z.boolean().default(false),
    req_furnished: z.enum(['any', 'required', 'unfurnished_only']).default('any'),
    include_mfte: z.boolean().default(true),
    include_call_for_price: z.boolean().default(false),
    strict_mode: z.boolean().default(false),
    muted_building_ids: z.array(z.string().min(1).max(120)).max(100).optional(),
    excluded_keywords: z
      .array(z.string().trim().min(1).max(64))
      .max(20)
      .default([]),
    // Optional staged testing settings update alongside criteria
    staged_testing_enabled: z.boolean().optional(),
    staged_batch_size: z.number().int().min(1).max(10).optional(),
  })
  .refine(
    (d) => {
      const effectiveMax =
        d.pricing_mode === 'per_bed' ? d.max_rent_per_bed : d.max_rent;
      return d.min_rent == null || effectiveMax == null || d.min_rent <= effectiveMax;
    },
    { message: 'Minimum rent cannot exceed maximum rent', path: ['min_rent'] },
  )
  .refine(
    (d) =>
      !d.move_in_earliest ||
      !d.move_in_latest ||
      d.move_in_earliest <= d.move_in_latest,
    { message: 'Earliest move-in date must be on or before latest date', path: ['move_in_earliest'] },
  );

export type CriteriaInput = z.infer<typeof criteriaInputSchema>;

/**
 * Sanity/quarantine validation schema for parsed adapter listings.
 * Rejects corrupted rents (e.g. negative, < $350, > $25,000), invalid URLs, or empty titles.
 */
export const scrapedListingSchema = z
  .object({
    externalId: z.string().trim().min(1).max(200),
    listingUrl: z
      .string()
      .url()
      .refine((u) => u.startsWith('https://') || u.startsWith('http://'), 'URL must use http(s)'),
    title: z.string().trim().min(2).max(240),
    address: z.string().trim().min(4).max(260),
    buildingId: z.string().trim().min(1).max(120).optional(),
    buildingName: z.string().trim().max(160).nullable().optional(),
    lat: z.number().min(47.4).max(47.85).nullable().optional(),
    lng: z.number().min(-122.5).max(-122.1).nullable().optional(),
    granularity: z.enum(['unit', 'floorplan']),
    unitNumber: z.string().trim().max(40).nullable().optional(),
    housingType: z.enum(HOUSING_TYPES),
    pricingBasis: z.enum(PRICING_BASIS),
    rentMin: z.number().int().min(350).max(25000).nullable(),
    rentMax: z.number().int().min(350).max(25000).nullable().optional(),
    rentPerBedMin: z.number().int().min(300).max(6000).nullable().optional(),
    bedsMin: z.number().min(0).max(15).nullable().optional(),
    bedsMax: z.number().min(0).max(15).nullable().optional(),
    bathsMin: z.number().min(0).max(12).nullable().optional(),
    sqftMin: z.number().int().min(80).max(12000).nullable().optional(),
    sqftMax: z.number().int().min(80).max(12000).nullable().optional(),
    availableDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    academicYearTag: z.string().max(32).nullable().optional(),
    isMfte: z.enum(TRI_STATE).default('unknown'),
    furnished: z.enum(TRI_STATE).default('unknown'),
    laundry: z.enum(LAUNDRY_STATE).default('unknown'),
    catsOk: z.enum(TRI_STATE).default('unknown'),
    dogsOk: z.enum(TRI_STATE).default('unknown'),
    parking: z.enum(TRI_STATE).default('unknown'),
    utilitiesIncluded: z.enum(TRI_STATE).default('unknown'),
  })
  .refine(
    (item) => item.rentMin == null || item.rentMax == null || item.rentMin <= item.rentMax,
    { message: 'rentMin cannot exceed rentMax' },
  );

export type ScrapedListing = z.infer<typeof scrapedListingSchema>;

export const runScrapeRequestSchema = z.object({
  sourceId: z.string().min(1).max(80).optional(),
  mode: z.enum(['inline', 'queue']).optional().default('inline'),
});

export const stagedBatchRequestSchema = z.object({
  batchSize: z.number().int().min(1).max(10).optional(),
});

export const resetAlertsRequestSchema = z.object({
  clearOutbox: z.boolean().optional().default(false),
});

export const stagedSettingsRequestSchema = z.object({
  staged_testing_enabled: z.boolean().optional(),
  staged_batch_size: z.number().int().min(1).max(10).optional(),
});

export const muteBuildingSchema = z.object({
  buildingId: z.string().min(1).max(120),
  token: z.string().min(10).max(512).optional(),
});

export const unmuteBuildingSchema = z.object({
  buildingId: z.string().min(1).max(120),
});
