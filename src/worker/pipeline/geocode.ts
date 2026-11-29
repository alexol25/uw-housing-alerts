import type { BuildingRecord } from '../../shared/types';
import { classifyUwLocation } from '../../shared/uwGeo';
import { generateId } from '../crypto';
import { safeFetch } from '../security/safeFetch';
import { normalizeAddressAndUnit } from './normalize';

export interface GeocodeInput {
  address: string;
  buildingId?: string;
  buildingName?: string | null;
  lat?: number | null;
  lng?: number | null;
}

export interface GeocodeOptions {
  fetchImpl?: typeof fetch;
  allowRemoteGeocode?: boolean;
  /** Optional mutable per-run budget capping sequential remote geocoder calls. */
  remoteGeocodeBudget?: { remaining: number; deferred: number };
}

async function queryCensusGeocoder(
  address: string,
  fetchImpl?: typeof fetch,
): Promise<{ lat: number; lng: number } | null> {
  try {
    const url =
      `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress` +
      `?address=${encodeURIComponent(address)}&benchmark=Public_AR_Current&format=json`;
    const res = await safeFetch(url, {
      category: 'geocode',
      timeoutMs: 8_000,
      maxBytes: 256_000,
      fetchImpl,
    });
    if (!res.ok) return null;
    const data = JSON.parse(res.text) as {
      result?: {
        addressMatches?: Array<{ coordinates?: { x?: number; y?: number } }>;
      };
    };
    const match = data.result?.addressMatches?.[0]?.coordinates;
    if (match && typeof match.y === 'number' && typeof match.x === 'number') {
      return { lat: match.y, lng: match.x };
    }
    return null;
  } catch {
    return null;
  }
}

async function queryNominatimGeocoder(
  address: string,
  fetchImpl?: typeof fetch,
): Promise<{ lat: number; lng: number } | null> {
  try {
    const url =
      `https://nominatim.openstreetmap.org/search` +
      `?q=${encodeURIComponent(address)}&format=json&limit=1&countrycodes=us`;
    const res = await safeFetch(url, {
      category: 'geocode',
      timeoutMs: 8_000,
      maxBytes: 256_000,
      headers: {
        Accept: 'application/json',
      },
      fetchImpl,
    });
    if (!res.ok) return null;
    const rows = JSON.parse(res.text) as Array<{ lat?: string; lon?: string }>;
    const first = rows[0];
    if (first?.lat && first?.lon) {
      const lat = Number.parseFloat(first.lat);
      const lng = Number.parseFloat(first.lon);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        return { lat, lng };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolves a building from D1 cache (by fixed buildingId or normalized address).
 * On cache miss, uses provided lat/lng or calls US Census -> OSM Nominatim once
 * and caches the building permanently in D1 `buildings`.
 */
export async function resolveOrCreateBuilding(
  db: D1Database,
  input: GeocodeInput,
  options: GeocodeOptions = {},
): Promise<BuildingRecord | null> {
  // 1. Fixed seeded complex lookup
  if (input.buildingId) {
    const byId = await db
      .prepare('SELECT * FROM buildings WHERE id = ?')
      .bind(input.buildingId)
      .first<BuildingRecord>();
    if (byId) return byId;
  }

  // 2. Normalized address lookup
  const { normalizedAddress } = normalizeAddressAndUnit(input.address);
  const existing = await db
    .prepare('SELECT * FROM buildings WHERE normalized_address = ?')
    .bind(normalizedAddress)
    .first<BuildingRecord>();
  if (existing) return existing;

  // 3. Coordinate resolution
  let lat = input.lat ?? null;
  let lng = input.lng ?? null;

  if ((lat == null || lng == null) && options.allowRemoteGeocode !== false) {
    if (options.remoteGeocodeBudget) {
      if (options.remoteGeocodeBudget.remaining <= 0) {
        options.remoteGeocodeBudget.deferred += 1;
        return null;
      }
      options.remoteGeocodeBudget.remaining -= 1;
    }

    const census = await queryCensusGeocoder(normalizedAddress, options.fetchImpl);
    if (census) {
      lat = census.lat;
      lng = census.lng;
    } else {
      const nom = await queryNominatimGeocoder(normalizedAddress, options.fetchImpl);
      if (nom) {
        lat = nom.lat;
        lng = nom.lng;
      }
    }
  }

  if (lat == null || lng == null) {
    return null;
  }

  const geo = classifyUwLocation(lat, lng);
  const id = input.buildingId ?? generateId('bld');

  await db
    .prepare(
      `INSERT OR IGNORE INTO buildings (
        id, normalized_address, building_name, lat, lng, micro_zone,
        crosses_i5, crosses_water, dist_red_square_mi, walk_mins_est
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      normalizedAddress,
      input.buildingName ?? null,
      lat,
      lng,
      geo.microZone,
      geo.crossesI5 ? 1 : 0,
      geo.crossesWater ? 1 : 0,
      geo.distRedSquareMi,
      geo.walkMinsEst,
    )
    .run();

  return db
    .prepare('SELECT * FROM buildings WHERE normalized_address = ?')
    .bind(normalizedAddress)
    .first<BuildingRecord>();
}
