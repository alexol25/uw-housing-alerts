-- UW Seattle Housing Alert — Initial D1 Schema (MVP)
-- Includes 9 core tables (+ auth_tokens, sessions, scrape_runs), indexes, seeded UW complexes, and 9 verified direct sources.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS buildings (
  id TEXT PRIMARY KEY,
  normalized_address TEXT NOT NULL UNIQUE,
  building_name TEXT,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  micro_zone TEXT NOT NULL,
  crosses_i5 INTEGER NOT NULL DEFAULT 0,
  crosses_water INTEGER NOT NULL DEFAULT 0,
  dist_red_square_mi REAL NOT NULL,
  walk_mins_est INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  adapter_type TEXT NOT NULL,
  authority_rank INTEGER NOT NULL DEFAULT 1,
  base_url TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  last_success_at TEXT,
  last_valid_count INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  consecutive_zero_runs INTEGER NOT NULL DEFAULT 0,
  cursor_json TEXT
);

CREATE TABLE IF NOT EXISTS canonical_listings (
  id TEXT PRIMARY KEY,
  building_id TEXT NOT NULL REFERENCES buildings(id),
  dedup_tier1_key TEXT NOT NULL UNIQUE,
  primary_source_id TEXT NOT NULL REFERENCES sources(id),
  primary_url TEXT NOT NULL,
  title TEXT NOT NULL,
  granularity TEXT NOT NULL CHECK (granularity IN ('unit', 'floorplan')),
  unit_number TEXT,
  housing_type TEXT NOT NULL CHECK (
    housing_type IN ('micro_studio', 'studio', '1br', '2br', '3br', '4br_plus', 'private_room_shared', 'house')
  ),
  pricing_basis TEXT NOT NULL CHECK (pricing_basis IN ('whole_unit', 'per_bed', 'unknown')),
  rent_min INTEGER,
  rent_max INTEGER,
  rent_per_bed_min INTEGER,
  beds_min REAL,
  beds_max REAL,
  baths_min REAL,
  sqft_min INTEGER,
  sqft_max INTEGER,
  available_date TEXT,
  academic_year_tag TEXT,
  is_mfte TEXT NOT NULL DEFAULT 'unknown' CHECK (is_mfte IN ('yes', 'no', 'unknown')),
  furnished TEXT NOT NULL DEFAULT 'unknown' CHECK (furnished IN ('yes', 'no', 'unknown')),
  laundry TEXT NOT NULL DEFAULT 'unknown' CHECK (laundry IN ('in_unit', 'in_building', 'none', 'unknown')),
  cats_ok TEXT NOT NULL DEFAULT 'unknown' CHECK (cats_ok IN ('yes', 'no', 'unknown')),
  dogs_ok TEXT NOT NULL DEFAULT 'unknown' CHECK (dogs_ok IN ('yes', 'no', 'unknown')),
  parking TEXT NOT NULL DEFAULT 'unknown' CHECK (parking IN ('yes', 'no', 'unknown')),
  utilities_included TEXT NOT NULL DEFAULT 'unknown' CHECK (utilities_included IN ('yes', 'no', 'unknown')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'missing_pending', 'inactive_likely_rented')),
  consecutive_misses INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS source_observations (
  source_id TEXT NOT NULL REFERENCES sources(id),
  external_id TEXT NOT NULL,
  canonical_listing_id TEXT NOT NULL REFERENCES canonical_listings(id),
  listing_url TEXT NOT NULL,
  rent_min INTEGER,
  rent_max INTEGER,
  available_date TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (source_id, external_id)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  email_verified_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending_verify' CHECK (status IN ('pending_verify', 'active', 'paused', 'unsubscribed')),
  digest_hour_pt INTEGER NOT NULL DEFAULT 8,
  staged_testing_enabled INTEGER NOT NULL DEFAULT 1,
  staged_batch_size INTEGER NOT NULL DEFAULT 3,
  staged_baseline_at TEXT,
  unsubscribe_token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS saved_criteria (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  active INTEGER NOT NULL DEFAULT 1,
  campus_anchor TEXT NOT NULL DEFAULT 'red_square',
  max_distance_miles REAL NOT NULL DEFAULT 1.0,
  excluded_micro_zones_json TEXT NOT NULL DEFAULT '[]',
  pricing_mode TEXT NOT NULL DEFAULT 'whole_unit' CHECK (pricing_mode IN ('whole_unit', 'per_bed')),
  min_rent INTEGER,
  max_rent INTEGER,
  max_rent_per_bed INTEGER,
  housing_types_json TEXT NOT NULL DEFAULT '["micro_studio","studio","1br","2br"]',
  move_in_earliest TEXT,
  move_in_latest TEXT,
  move_in_buffer_days INTEGER NOT NULL DEFAULT 14,
  req_laundry TEXT NOT NULL DEFAULT 'any' CHECK (req_laundry IN ('any', 'in_building', 'in_unit')),
  req_cats_ok INTEGER NOT NULL DEFAULT 0,
  req_dogs_ok INTEGER NOT NULL DEFAULT 0,
  req_furnished TEXT NOT NULL DEFAULT 'any' CHECK (req_furnished IN ('any', 'required', 'unfurnished_only')),
  include_mfte INTEGER NOT NULL DEFAULT 1,
  include_call_for_price INTEGER NOT NULL DEFAULT 0,
  strict_mode INTEGER NOT NULL DEFAULT 0,
  muted_building_ids_json TEXT NOT NULL DEFAULT '[]',
  excluded_keywords_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_outbox_log (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  recipient_email TEXT NOT NULL,
  email_type TEXT NOT NULL CHECK (email_type IN ('magic_link', 'daily_digest', 'initial_alert', 'simulated_alert')),
  subject TEXT NOT NULL,
  html_body TEXT NOT NULL,
  text_body TEXT NOT NULL,
  headers_json TEXT NOT NULL DEFAULT '{}',
  match_count INTEGER NOT NULL DEFAULT 0,
  held_back_count INTEGER NOT NULL DEFAULT 0,
  delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('outbox_only', 'resend', 'cloudflare')),
  delivery_status TEXT NOT NULL CHECK (delivery_status IN ('logged_only', 'sent', 'failed')),
  provider_message_id TEXT,
  error_msg TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications_sent (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  criteria_id TEXT NOT NULL REFERENCES saved_criteria(id),
  canonical_listing_id TEXT NOT NULL REFERENCES canonical_listings(id),
  outbox_id TEXT REFERENCES email_outbox_log(id),
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('new_listing', 'simulated_new')),
  match_tier TEXT NOT NULL CHECK (match_tier IN ('exact', 'likely')),
  batch_number INTEGER NOT NULL DEFAULT 1,
  notified_rent_min INTEGER,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scrape_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL REFERENCES sources(id),
  started_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'warning', 'anomaly_zero', 'error')),
  http_status INTEGER,
  raw_count INTEGER NOT NULL DEFAULT 0,
  valid_count INTEGER NOT NULL DEFAULT 0,
  new_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  quarantined_count INTEGER NOT NULL DEFAULT 0,
  error_snippet TEXT
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_buildings_zone ON buildings(micro_zone, dist_red_square_mi);
CREATE INDEX IF NOT EXISTS idx_listings_status_pricing ON canonical_listings(status, pricing_basis);
CREATE INDEX IF NOT EXISTS idx_listings_building ON canonical_listings(building_id);
CREATE INDEX IF NOT EXISTS idx_listings_source ON canonical_listings(primary_source_id, status);
CREATE INDEX IF NOT EXISTS idx_listings_first_seen ON canonical_listings(first_seen_at);
CREATE INDEX IF NOT EXISTS idx_observations_canonical ON source_observations(canonical_listing_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user_criteria ON notifications_sent(user_id, criteria_id);
CREATE INDEX IF NOT EXISTS idx_notifications_listing ON notifications_sent(canonical_listing_id);
CREATE INDEX IF NOT EXISTS idx_outbox_user_created ON email_outbox_log(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scrape_runs_source_started ON scrape_runs(source_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_email ON auth_tokens(email, expires_at);

-- Pre-seed fixed UW apartment complexes (zero geocoding needed)
INSERT OR IGNORE INTO buildings (
  id, normalized_address, building_name, lat, lng, micro_zone,
  crosses_i5, crosses_water, dist_red_square_mi, walk_mins_est
) VALUES
  (
    'bld_theory_udistrict',
    '4040 15TH AVE NE, SEATTLE, WA 98105',
    'Theory U-District',
    47.6561, -122.3125, 'west_campus',
    0, 0, 0.14, 3
  ),
  (
    'bld_trailside',
    '4801 24TH AVE NE, SEATTLE, WA 98105',
    'Trailside Student Living',
    47.6638, -122.3016, 'u_village',
    0, 0, 0.66, 13
  ),
  (
    'bld_the_m',
    '4700 BROOKLYN AVE NE, SEATTLE, WA 98105',
    'The M Seattle',
    47.6632, -122.3143, 'u_district_ave',
    0, 0, 0.55, 11
  ),
  (
    'bld_muriels_landing',
    '4225 UNIVERSITY WAY NE, SEATTLE, WA 98105',
    'Muriel''s Landing',
    47.6594, -122.3133, 'u_district_ave',
    0, 0, 0.30, 6
  );

-- Seed 9 verified UW Seattle direct housing sources
INSERT OR IGNORE INTO sources (
  id, name, adapter_type, authority_rank, base_url, config_json, enabled
) VALUES
  (
    'uwrents',
    'UW Rents (Multi-BR Houses & Apts)',
    'uwrents_wp',
    1,
    'https://uwrents.com/wp-json/wp/v2/avada_portfolio?per_page=100&_fields=id,slug,link,modified,title,portfolio_category',
    '{"detailBaseUrl":"https://uwrents.com/portfolio-items/","maxDetailsPerRun":15,"defaultPricingBasis":"whole_unit"}',
    1
  ),
  (
    'appfolio:udistricthousing',
    'U-District Housing (AppFolio)',
    'appfolio_ssr',
    1,
    'https://udistricthousing.appfolio.com/listings',
    '{"subdomain":"udistricthousing","maxDistanceMiles":1.25,"defaultPricingBasis":"whole_unit"}',
    1
  ),
  (
    'appfolio:cornell',
    'Cornell & Associates (AppFolio)',
    'appfolio_ssr',
    1,
    'https://cornellandassociates.appfolio.com/listings',
    '{"subdomain":"cornellandassociates","maxDistanceMiles":1.25,"defaultPricingBasis":"whole_unit"}',
    1
  ),
  (
    'appfolio:arboreal',
    'Arboreal Management / aPodments (AppFolio)',
    'appfolio_ssr',
    1,
    'https://arboreal.appfolio.com/listings',
    '{"subdomain":"arboreal","maxDistanceMiles":1.25,"defaultPricingBasis":"whole_unit","detectMicroStudio":true}',
    1
  ),
  (
    'entrata:theory',
    'Theory U-District (By-the-Bed)',
    'entrata_wp',
    1,
    'https://www.theoryudistrict.com/floor-plans/',
    '{"buildingId":"bld_theory_udistrict","buildingName":"Theory U-District","address":"4040 15th Ave NE, Seattle, WA 98105","defaultPricingBasis":"per_bed","furnished":"yes"}',
    1
  ),
  (
    'entrata:trailside',
    'Trailside Student Living (By-the-Bed)',
    'entrata_wp',
    1,
    'https://www.trailsidestudentliving.com/floor-plans/',
    '{"buildingId":"bld_trailside","buildingName":"Trailside Student Living","address":"4801 24th Ave NE, Seattle, WA 98105","defaultPricingBasis":"per_bed","furnished":"yes"}',
    1
  ),
  (
    'jonah:them',
    'The M Seattle (Floorplans)',
    'jonah_jsonld',
    1,
    'https://www.themseattle.com/floorplans/',
    '{"buildingId":"bld_the_m","buildingName":"The M Seattle","address":"4700 Brooklyn Ave NE, Seattle, WA 98105","defaultPricingBasis":"whole_unit"}',
    1
  ),
  (
    'jonah:muriels',
    'Muriel''s Landing (Floorplans)',
    'jonah_jsonld',
    1,
    'https://www.murielslanding.com/floorplans/',
    '{"buildingId":"bld_muriels_landing","buildingName":"Muriel''s Landing","address":"4225 University Way NE, Seattle, WA 98105","defaultPricingBasis":"whole_unit"}',
    1
  ),
  (
    'tripalink:seattle',
    'Tripalink Seattle (Co-Living & Studios)',
    'tripalink_next',
    1,
    'https://tripalink.com/apartments/seattle',
    '{"maxDistanceMiles":1.25,"defaultPricingBasis":"per_bed","furnished":"yes"}',
    1
  );
