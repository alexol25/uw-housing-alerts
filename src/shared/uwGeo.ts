import type { CampusAnchorId, MicroZone } from './types';

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface CampusAnchor extends GeoPoint {
  id: CampusAnchorId;
  label: string;
  description: string;
}

export const UW_CAMPUS_ANCHORS: Record<CampusAnchorId, CampusAnchor> = {
  red_square: {
    id: 'red_square',
    label: 'UW Red Square (Central Campus)',
    description: 'Suzzallo Library & Kane Hall',
    lat: 47.6559,
    lng: -122.3095,
  },
  uw_medical_south: {
    id: 'uw_medical_south',
    label: 'UW Medical Center / Health Sciences',
    description: 'NE Pacific St & South Campus',
    lat: 47.6497,
    lng: -122.3075,
  },
  allen_center_cse: {
    id: 'allen_center_cse',
    label: 'Paul G. Allen Center (CSE / Engineering)',
    description: 'Stevens Way & Rainier Vista',
    lat: 47.6533,
    lng: -122.3058,
  },
  udistrict_link: {
    id: 'udistrict_link',
    label: 'U District Link Light Rail Station',
    description: 'Brooklyn Ave NE & NE 43rd St',
    lat: 47.6606,
    lng: -122.3143,
  },
  west_campus_dorms: {
    id: 'west_campus_dorms',
    label: 'West Campus (Alder / Lander)',
    description: 'NE 40th St & Brooklyn Ave NE',
    lat: 47.6558,
    lng: -122.3159,
  },
};

export interface MicroZoneInfo {
  id: MicroZone;
  label: string;
  barrierWarning?: string;
}

export const UW_MICRO_ZONES: Record<MicroZone, MicroZoneInfo> = {
  west_campus: { id: 'west_campus', label: 'West Campus (15th Ave – Brooklyn)' },
  u_district_ave: { id: 'u_district_ave', label: 'The Ave / U-District Core' },
  north_of_45th: { id: 'north_of_45th', label: 'North of 45th (45th–55th)' },
  greek_row: { id: 'greek_row', label: 'Greek Row (17th–21st Ave NE)' },
  u_village: { id: 'u_village', label: 'University Village / 25th Ave NE' },
  ravenna: { id: 'ravenna', label: 'Ravenna (North of 55th)' },
  roosevelt: { id: 'roosevelt', label: 'Roosevelt (Light Rail North)' },
  wallingford_west_i5: {
    id: 'wallingford_west_i5',
    label: 'Wallingford / West of I-5',
    barrierWarning: 'Crosses I-5 freeway',
  },
  montlake_south_water: {
    id: 'montlake_south_water',
    label: 'Montlake (South of Montlake Cut)',
    barrierWarning: 'Crosses Montlake Bridge',
  },
  eastlake_south_water: {
    id: 'eastlake_south_water',
    label: 'Eastlake (South of Portage Bay)',
    barrierWarning: 'Crosses University Bridge',
  },
  other_seattle: { id: 'other_seattle', label: 'Other Seattle' },
};

const EARTH_RADIUS_MI = 3958.7613;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle Haversine distance in statute miles.
 */
export function haversineMiles(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return Math.round(EARTH_RADIUS_MI * c * 100) / 100;
}

/**
 * Estimates walking minutes assuming 1.25x street grid factor and 3.0 mph walking pace.
 */
export function estimateWalkMinutes(miles: number): number {
  if (miles <= 0) return 1;
  return Math.max(1, Math.round(miles * 1.25 * 20));
}

export function distanceToRedSquare(lat: number, lng: number): number {
  return haversineMiles({ lat, lng }, UW_CAMPUS_ANCHORS.red_square);
}

export function distanceToAnchor(lat: number, lng: number, anchorId: CampusAnchorId): number {
  const anchor = UW_CAMPUS_ANCHORS[anchorId] ?? UW_CAMPUS_ANCHORS.red_square;
  return haversineMiles({ lat, lng }, anchor);
}

/**
 * Classifies a Seattle coordinate near UW into a local micro-zone + physical barriers.
 * Approximate Seattle bounding boxes:
 * - I-5 corridor near UW runs roughly along lng ~ -122.3220
 * - Montlake Cut / Portage Bay water boundary runs roughly along lat ~ 47.6480
 */
export function classifyUwLocation(lat: number, lng: number): {
  microZone: MicroZone;
  crossesI5: boolean;
  crossesWater: boolean;
  distRedSquareMi: number;
  walkMinsEst: number;
} {
  const distRedSquareMi = distanceToRedSquare(lat, lng);
  const walkMinsEst = estimateWalkMinutes(distRedSquareMi);
  const crossesI5 = lng < -122.3225;
  const crossesWater = lat < 47.6478;

  let microZone: MicroZone = 'other_seattle';

  if (crossesWater) {
    microZone = lng < -122.317 ? 'eastlake_south_water' : 'montlake_south_water';
  } else if (crossesI5) {
    microZone = 'wallingford_west_i5';
  } else if (lat >= 47.674) {
    microZone = lng < -122.31 ? 'roosevelt' : 'ravenna';
  } else if (lat >= 47.6685) {
    microZone = 'ravenna';
  } else if (lng >= -122.3035 && lat >= 47.656) {
    microZone = 'u_village';
  } else if (lat >= 47.6615) {
    microZone = lng >= -122.311 && lng < -122.3035 ? 'greek_row' : 'north_of_45th';
  } else if (lng >= -122.3115 && lat >= 47.658) {
    microZone = 'greek_row';
  } else if (lng < -122.3145) {
    microZone = 'west_campus';
  } else if (distRedSquareMi <= 1.5) {
    microZone = 'u_district_ave';
  }

  return {
    microZone,
    crossesI5,
    crossesWater,
    distRedSquareMi,
    walkMinsEst,
  };
}

export interface QuarterPreset {
  id: string;
  label: string;
  earliest: string;
  latest: string;
}

/**
 * Generates upcoming UW academic quarter move-in date presets relative to a reference date.
 */
export function getUwQuarterPresets(now: Date = new Date()): QuarterPreset[] {
  const year = now.getUTCFullYear();
  const nextYear = year + 1;
  const isoToday = now.toISOString().slice(0, 10);
  const in30Days = new Date(now.getTime() + 30 * 86400_000).toISOString().slice(0, 10);

  return [
    {
      id: 'now',
      label: 'Move in Now (Next 30 days)',
      earliest: isoToday,
      latest: in30Days,
    },
    {
      id: 'winter',
      label: `Winter Quarter (Jan ${nextYear})`,
      earliest: `${nextYear}-01-01`,
      latest: `${nextYear}-01-15`,
    },
    {
      id: 'spring',
      label: `Spring Quarter (Mar/Apr ${nextYear})`,
      earliest: `${nextYear}-03-20`,
      latest: `${nextYear}-04-10`,
    },
    {
      id: 'summer',
      label: `Summer Quarter (Jun ${nextYear})`,
      earliest: `${nextYear}-06-10`,
      latest: `${nextYear}-06-25`,
    },
    {
      id: 'fall',
      label: `Fall Quarter (Sep ${nextYear})`,
      earliest: `${nextYear}-08-25`,
      latest: `${nextYear}-09-25`,
    },
  ];
}
