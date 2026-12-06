export type TriState = 'yes' | 'no' | 'unknown';
export type LaundryState = 'in_unit' | 'in_building' | 'none' | 'unknown';
export type PricingBasis = 'whole_unit' | 'per_bed' | 'unknown';
export type PricingMode = 'whole_unit' | 'per_bed';
export type ListingGranularity = 'unit' | 'floorplan';
export type ListingStatus = 'active' | 'missing_pending' | 'inactive_likely_rented';

export type HousingType =
  | 'micro_studio'
  | 'studio'
  | '1br'
  | '2br'
  | '3br'
  | '4br_plus'
  | 'private_room_shared'
  | 'house';

export type MicroZone =
  | 'west_campus'
  | 'u_district_ave'
  | 'north_of_45th'
  | 'greek_row'
  | 'u_village'
  | 'ravenna'
  | 'roosevelt'
  | 'wallingford_west_i5'
  | 'montlake_south_water'
  | 'eastlake_south_water'
  | 'other_seattle';

export type CampusAnchorId =
  | 'red_square'
  | 'uw_medical_south'
  | 'allen_center_cse'
  | 'udistrict_link'
  | 'west_campus_dorms';

export type AdapterType =
  | 'uwrents_wp'
  | 'appfolio_ssr'
  | 'entrata_wp'
  | 'jonah_jsonld'
  | 'tripalink_next';

export type EmailProviderMode = 'outbox_only' | 'resend' | 'brevo' | 'cloudflare';
export type EmailType = 'magic_link' | 'daily_digest' | 'initial_alert' | 'simulated_alert';
export type EmailDeliveryStatus = 'logged_only' | 'sent' | 'failed';
export type UserStatus = 'pending_verify' | 'active' | 'paused' | 'unsubscribed';
export type MatchTier = 'exact' | 'likely';

export interface BuildingRecord {
  id: string;
  normalized_address: string;
  building_name: string | null;
  lat: number;
  lng: number;
  micro_zone: MicroZone;
  crosses_i5: number;
  crosses_water: number;
  dist_red_square_mi: number;
  walk_mins_est: number;
  created_at?: string;
}

export interface SourceRecord {
  id: string;
  name: string;
  adapter_type: AdapterType;
  authority_rank: number;
  base_url: string;
  config_json: string;
  enabled: number;
  last_run_at: string | null;
  last_success_at: string | null;
  last_valid_count: number | null;
  consecutive_failures: number;
  consecutive_zero_runs: number;
  cursor_json: string | null;
}

export interface CanonicalListingRecord {
  id: string;
  building_id: string;
  dedup_tier1_key: string;
  primary_source_id: string;
  primary_url: string;
  title: string;
  granularity: ListingGranularity;
  unit_number: string | null;
  housing_type: HousingType;
  pricing_basis: PricingBasis;
  rent_min: number | null;
  rent_max: number | null;
  rent_per_bed_min: number | null;
  beds_min: number | null;
  beds_max: number | null;
  baths_min: number | null;
  sqft_min: number | null;
  sqft_max: number | null;
  available_date: string | null;
  academic_year_tag: string | null;
  is_mfte: TriState;
  furnished: TriState;
  laundry: LaundryState;
  cats_ok: TriState;
  dogs_ok: TriState;
  parking: TriState;
  utilities_included: TriState;
  status: ListingStatus;
  consecutive_misses: number;
  content_hash: string;
  first_seen_at: string;
  last_seen_at: string;
}

export interface ListingWithBuilding extends CanonicalListingRecord {
  building_name: string | null;
  normalized_address: string;
  lat: number;
  lng: number;
  micro_zone: MicroZone;
  crosses_i5: number;
  crosses_water: number;
  dist_red_square_mi: number;
  walk_mins_est: number;
  source_name?: string;
}

export interface UserRecord {
  id: string;
  email: string;
  email_verified_at: string | null;
  status: UserStatus;
  digest_hour_pt: number;
  staged_testing_enabled: number;
  staged_batch_size: number;
  staged_baseline_at: string | null;
  unsubscribe_token_hash: string;
  created_at: string;
  updated_at: string;
}

export interface SavedCriteria {
  id: string;
  user_id: string;
  active: boolean;
  campus_anchor: CampusAnchorId;
  max_distance_miles: number;
  excluded_micro_zones: MicroZone[];
  pricing_mode: PricingMode;
  min_rent: number | null;
  max_rent: number | null;
  max_rent_per_bed: number | null;
  housing_types: HousingType[];
  move_in_earliest: string | null;
  move_in_latest: string | null;
  move_in_buffer_days: number;
  req_laundry: 'any' | 'in_building' | 'in_unit';
  req_cats_ok: boolean;
  req_dogs_ok: boolean;
  req_furnished: 'any' | 'required' | 'unfurnished_only';
  include_mfte: boolean;
  include_call_for_price: boolean;
  strict_mode: boolean;
  muted_building_ids: string[];
  excluded_keywords: string[];
  updated_at: string;
}

export interface MutedBuilding {
  id: string;
  name: string | null;
  address: string;
}

export type PublicPricingMode = 'all' | 'whole_unit' | 'per_bed';
export type PublicMoveInPreset = 'any' | 'next_30d' | 'winter' | 'spring' | 'summer' | 'fall';
export type PublicPublishedPreset = 'any' | 'last_week' | 'last_month' | 'custom';
export type PublicListingsSort =
  | 'price_asc'
  | 'price_desc'
  | 'distance_asc'
  | 'distance_desc'
  | 'published_desc'
  | 'published_asc'
  | 'newest'
  | 'oldest';
export type PublicListingSort = PublicListingsSort;

export interface PublicListingItem {
  id: string;
  building_id: string;
  building_name: string | null;
  title: string;
  address: string;
  lat: number;
  lng: number;
  micro_zone: MicroZone;
  micro_zone_label: string;
  crosses_i5: boolean;
  crosses_water: boolean;
  distance_miles: number;
  walk_mins_est: number;
  source_id: string;
  source_name: string;
  listing_url: string;
  granularity: ListingGranularity;
  unit_number: string | null;
  housing_type: HousingType;
  pricing_basis: PricingBasis;
  effective_rent: number | null;
  rent_min: number | null;
  rent_max: number | null;
  rent_per_bed_min: number | null;
  beds_min: number | null;
  beds_max: number | null;
  baths_min: number | null;
  sqft_min: number | null;
  sqft_max: number | null;
  available_date: string | null;
  academic_year_tag: string | null;
  is_mfte: TriState;
  furnished: TriState;
  laundry: LaundryState;
  cats_ok: TriState;
  dogs_ok: TriState;
  parking: TriState;
  utilities_included: TriState;
  first_seen_at: string;
  last_seen_at: string;
}

export interface PublicListingsResponse {
  total: number;
  totalActive: number;
  limit: number;
  offset: number;
  anchorId: CampusAnchorId;
  listings: PublicListingItem[];
  facets: {
    wholeUnitCount: number;
    perBedCount: number;
  };
}

export interface MatchResult {
  listing: ListingWithBuilding;
  tier: MatchTier;
  effectiveRent: number | null;
  distanceMiles: number;
  walkMinsEst: number;
  unknownSignals: string[];
  reasons: string[];
}

export interface OutboxEmailSummary {
  id: string;
  user_id: string | null;
  recipient_email: string;
  email_type: EmailType;
  subject: string;
  match_count: number;
  held_back_count: number;
  delivery_mode: EmailProviderMode;
  delivery_status: EmailDeliveryStatus;
  provider_message_id: string | null;
  error_msg: string | null;
  created_at: string;
}

export interface OutboxEmailDetail extends OutboxEmailSummary {
  html_body: string;
  text_body: string;
  headers: Record<string, string>;
}

export interface ScrapeRunSummary {
  id: number;
  source_id: string;
  started_at: string;
  duration_ms: number;
  status: 'ok' | 'warning' | 'anomaly_zero' | 'error';
  http_status: number | null;
  raw_count: number;
  valid_count: number;
  new_count: number;
  updated_count: number;
  quarantined_count: number;
  error_snippet: string | null;
}

export interface SourceHealthItem {
  id: string;
  name: string;
  adapter_type: AdapterType;
  enabled: boolean;
  last_run_at: string | null;
  last_success_at: string | null;
  last_valid_count: number | null;
  consecutive_failures: number;
  consecutive_zero_runs: number;
  active_listings_count: number;
  recent_run: ScrapeRunSummary | null;
}
