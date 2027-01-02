import { INDIAN_GST_STATE_MAP } from '@/src/lib/invoicePdfEngine';

export interface GeoPoint {
  lon: number;
  lat: number;
}

export interface IndiaStateFeature {
  /** Canonical state name matching INDIAN_GST_STATE_MAP where possible */
  name: string;
  /** Short 2-letter code for compact labels */
  code: string;
  /** GST 2-digit state code(s) */
  gstCodes: string[];
  /** Approximate visual centroid in [lon, lat] */
  center: [number, number];
  /** One or more outer rings in [lon, lat] */
  rings: Array<Array<[number, number]>>;
}

export interface CityCoordEntry {
  city: string;
  state: string;
  lon: number;
  lat: number;
}

export interface ResolvedProjectGeo {
  state: string | null;
  city: string | null;
  lon: number;
  lat: number;
  isCityResolved: boolean;
  source: 'city' | 'state' | 'gstin' | 'unknown';
}

// India SVG ViewBox dimensions & Mercator-like aspect projection centered around 22.5°N
export const INDIA_MAP_WIDTH = 600;
export const INDIA_MAP_HEIGHT = 660;

const LON_MIN = 67.4;
const LON_MAX = 98.1;
const LAT_MIN = 5.8;
const LAT_MAX = 37.8;
const COS_MID = Math.cos((22.5 * Math.PI) / 180); // ~0.9239

export function lonLatToSvg(lon: number, lat: number): { x: number; y: number } {
  const usableW = INDIA_MAP_WIDTH - 36;
  const usableH = INDIA_MAP_HEIGHT - 36;
  const geoW = (LON_MAX - LON_MIN) * COS_MID;
  const geoH = LAT_MAX - LAT_MIN;
  const scale = Math.min(usableW / geoW, usableH / geoH);
  const offsetX = (INDIA_MAP_WIDTH - geoW * scale) / 2;
  const offsetY = (INDIA_MAP_HEIGHT - geoH * scale) / 2;

  return {
    x: Number((offsetX + (lon - LON_MIN) * COS_MID * scale).toFixed(2)),
    y: Number((offsetY + (LAT_MAX - lat) * scale).toFixed(2)),
  };
}

export function ringToSvgPath(ring: Array<[number, number]>): string {
  if (!ring.length) return '';
  return (
    ring
      .map(([lon, lat], idx) => {
        const { x, y } = lonLatToSvg(lon, lat);
        return `${idx === 0 ? 'M' : 'L'}${x},${y}`;
      })
      .join(' ') + ' Z'
  );
}

export function ringsToSvgPath(rings: Array<Array<[number, number]>>): string {
  return rings.map(ringToSvgPath).join(' ');
}

export function computeStateBounds(feature: IndiaStateFeature): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  cx: number;
  cy: number;
  width: number;
  height: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const ring of feature.rings) {
    for (const [lon, lat] of ring) {
      const { x, y } = lonLatToSvg(lon, lat);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  const centerSvg = lonLatToSvg(feature.center[0], feature.center[1]);
  return {
    minX,
    maxX,
    minY,
    maxY,
    cx: centerSvg.x,
    cy: centerSvg.y,
    width: Math.max(12, maxX - minX),
    height: Math.max(12, maxY - minY),
  };
}

/**
 * Simplified geographic boundary polygons [lon, lat] for Indian States & Union Territories.
 * Designed for crisp zero-dependency SVG rendering (100% compatible with static export).
 */
export const INDIA_STATES: IndiaStateFeature[] = [
  {
    name: 'Ladakh',
    code: 'LA',
    gstCodes: ['38'],
    center: [77.6, 34.3],
    rings: [
      [
        [72.6, 36.8], [74.5, 37.1], [76.2, 36.8], [78.0, 35.8], [79.8, 35.6],
        [79.9, 34.2], [79.2, 32.7], [78.2, 32.5], [77.2, 32.8], [76.6, 33.4],
        [75.8, 34.2], [74.6, 34.7], [73.4, 35.2], [72.6, 36.0],
      ],
    ],
  },
  {
    name: 'Jammu & Kashmir',
    code: 'JK',
    gstCodes: ['01'],
    center: [74.8, 33.7],
    rings: [
      [
        [73.4, 35.2], [74.6, 34.7], [75.8, 34.2], [76.6, 33.4], [76.5, 32.8],
        [75.6, 32.3], [74.5, 32.4], [73.9, 32.9], [73.7, 33.8], [73.4, 34.6],
      ],
    ],
  },
  {
    name: 'Himachal Pradesh',
    code: 'HP',
    gstCodes: ['02'],
    center: [77.2, 31.8],
    rings: [
      [
        [75.6, 32.3], [76.5, 32.8], [77.2, 32.8], [78.2, 32.5], [79.0, 31.9],
        [78.8, 31.2], [77.9, 30.8], [77.2, 30.5], [76.3, 31.1], [75.8, 31.7],
      ],
    ],
  },
  {
    name: 'Punjab',
    code: 'PB',
    gstCodes: ['03'],
    center: [75.4, 31.0],
    rings: [
      [
        [73.9, 30.0], [74.5, 30.9], [74.8, 31.9], [75.6, 32.3], [75.8, 31.7],
        [76.3, 31.1], [76.8, 30.6], [76.1, 29.9], [75.1, 29.7], [74.2, 29.7],
      ],
    ],
  },
  {
    name: 'Chandigarh',
    code: 'CH',
    gstCodes: ['04'],
    center: [76.78, 30.73],
    rings: [
      [
        [76.66, 30.82], [76.89, 30.82], [76.89, 30.64], [76.66, 30.64],
      ],
    ],
  },
  {
    name: 'Uttarakhand',
    code: 'UK',
    gstCodes: ['05'],
    center: [79.1, 30.1],
    rings: [
      [
        [77.2, 30.5], [77.9, 30.8], [78.8, 31.2], [79.7, 30.9], [80.4, 30.3],
        [81.0, 29.6], [80.1, 28.9], [79.1, 29.0], [78.1, 29.6], [77.4, 30.0],
      ],
    ],
  },
  {
    name: 'Haryana',
    code: 'HR',
    gstCodes: ['06'],
    center: [76.1, 29.1],
    rings: [
      [
        [74.5, 29.5], [75.1, 29.7], [76.1, 29.9], [76.8, 30.6], [77.2, 30.5],
        [77.4, 30.0], [77.1, 29.2], [77.1, 28.4], [76.8, 27.9], [76.0, 28.0],
        [75.5, 28.6], [74.6, 29.1],
      ],
    ],
  },
  {
    name: 'Delhi',
    code: 'DL',
    gstCodes: ['07'],
    center: [77.21, 28.61],
    rings: [
      [
        [76.95, 28.86], [77.38, 28.86], [77.38, 28.42], [76.95, 28.42],
      ],
    ],
  },
  {
    name: 'Rajasthan',
    code: 'RJ',
    gstCodes: ['08'],
    center: [73.8, 26.6],
    rings: [
      [
        [69.5, 26.9], [70.2, 27.8], [71.1, 28.1], [72.4, 29.0], [73.5, 29.9],
        [74.2, 29.7], [74.6, 29.1], [75.5, 28.6], [76.0, 28.0], [76.8, 27.9],
        [77.7, 27.1], [78.1, 26.6], [77.1, 25.8], [76.5, 25.2], [75.8, 24.4],
        [74.6, 23.6], [74.0, 23.2], [73.3, 24.1], [72.3, 24.5], [71.1, 24.7],
        [70.3, 25.4], [69.7, 26.2],
      ],
    ],
  },
  {
    name: 'Uttar Pradesh',
    code: 'UP',
    gstCodes: ['09'],
    center: [80.7, 26.9],
    rings: [
      [
        [77.4, 30.0], [78.1, 29.6], [79.1, 29.0], [80.1, 28.9], [81.2, 28.1],
        [82.6, 27.5], [83.8, 27.3], [84.6, 26.7], [84.1, 25.6], [83.4, 24.5],
        [82.6, 24.3], [81.3, 25.0], [80.0, 25.2], [78.8, 25.0], [78.1, 24.4],
        [77.8, 25.3], [77.7, 27.1], [77.1, 28.4], [77.1, 29.2],
      ],
    ],
  },
  {
    name: 'Bihar',
    code: 'BR',
    gstCodes: ['10'],
    center: [85.7, 25.7],
    rings: [
      [
        [83.8, 27.3], [84.8, 27.3], [86.0, 26.9], [87.4, 26.6], [88.1, 26.3],
        [87.9, 25.4], [87.3, 24.6], [86.2, 24.4], [84.9, 24.3], [83.4, 24.5],
        [84.1, 25.6], [84.6, 26.7],
      ],
    ],
  },
  {
    name: 'Sikkim',
    code: 'SK',
    gstCodes: ['11'],
    center: [88.5, 27.55],
    rings: [
      [
        [88.0, 27.2], [88.1, 27.9], [88.8, 28.0], [88.9, 27.3], [88.4, 27.05],
      ],
    ],
  },
  {
    name: 'West Bengal',
    code: 'WB',
    gstCodes: ['19'],
    center: [87.8, 23.4],
    rings: [
      [
        [88.0, 27.2], [88.4, 27.05], [88.9, 27.3], [89.8, 26.7], [89.5, 26.2],
        [88.9, 26.1], [88.7, 25.2], [88.3, 24.4], [88.9, 23.5], [89.1, 22.1],
        [88.6, 21.6], [87.7, 21.7], [87.0, 22.2], [86.1, 23.0], [86.2, 24.4],
        [87.3, 24.6], [87.9, 25.4], [88.1, 26.3],
      ],
    ],
  },
  {
    name: 'Jharkhand',
    code: 'JH',
    gstCodes: ['20'],
    center: [85.4, 23.6],
    rings: [
      [
        [83.4, 24.5], [84.9, 24.3], [86.2, 24.4], [87.3, 24.6], [87.6, 23.7],
        [86.7, 22.6], [86.1, 22.1], [85.0, 22.0], [83.9, 22.6], [83.3, 23.6],
      ],
    ],
  },
  {
    name: 'Gujarat',
    code: 'GJ',
    gstCodes: ['24'],
    center: [71.5, 22.4],
    rings: [
      [
        [68.2, 23.6], [69.1, 24.1], [70.2, 24.6], [71.1, 24.7], [72.3, 24.5],
        [73.3, 24.1], [74.0, 23.2], [74.4, 22.6], [74.1, 21.9], [73.6, 21.1],
        [73.2, 20.2], [72.8, 20.3], [72.6, 21.3], [72.3, 21.8], [71.8, 21.4],
        [71.1, 20.8], [70.4, 20.8], [69.5, 21.4], [69.0, 22.3], [69.7, 22.7],
        [70.3, 22.9], [69.5, 23.1], [68.8, 22.8], [68.3, 23.1],
      ],
    ],
  },
  {
    name: 'Daman & Diu',
    code: 'DD',
    gstCodes: ['25'],
    center: [72.83, 20.4],
    rings: [
      [
        [72.68, 20.5], [72.98, 20.5], [72.98, 20.28], [72.68, 20.28],
      ],
    ],
  },
  {
    name: 'Dadra & Nagar Haveli',
    code: 'DN',
    gstCodes: ['26'],
    center: [73.05, 20.18],
    rings: [
      [
        [72.92, 20.32], [73.22, 20.32], [73.22, 20.06], [72.92, 20.06],
      ],
    ],
  },
  {
    name: 'Madhya Pradesh',
    code: 'MP',
    gstCodes: ['23'],
    center: [78.3, 23.4],
    rings: [
      [
        [74.0, 23.2], [74.6, 23.6], [75.8, 24.4], [76.5, 25.2], [77.1, 25.8],
        [78.1, 26.6], [79.0, 26.4], [79.7, 25.5], [80.8, 25.1], [82.0, 24.6],
        [82.6, 24.3], [82.4, 23.1], [81.6, 22.4], [80.6, 21.8], [79.3, 21.6],
        [77.9, 21.4], [76.4, 21.3], [75.0, 21.4], [74.1, 21.9], [74.4, 22.6],
      ],
    ],
  },
  {
    name: 'Chhattisgarh',
    code: 'CG',
    gstCodes: ['22'],
    center: [82.1, 21.3],
    rings: [
      [
        [80.6, 21.8], [81.6, 22.4], [82.4, 23.1], [82.6, 24.3], [83.4, 24.5],
        [83.3, 23.6], [83.9, 22.6], [84.0, 21.4], [82.7, 20.5], [81.9, 19.2],
        [81.1, 18.0], [80.4, 18.6], [80.1, 19.8], [80.2, 21.0],
      ],
    ],
  },
  {
    name: 'Odisha',
    code: 'OD',
    gstCodes: ['21'],
    center: [84.7, 20.5],
    rings: [
      [
        [82.7, 20.5], [84.0, 21.4], [85.0, 22.0], [86.1, 22.1], [87.0, 22.2],
        [87.3, 21.5], [86.8, 20.3], [85.8, 19.6], [84.8, 19.0], [83.9, 18.7],
        [82.7, 18.4], [81.9, 19.2],
      ],
    ],
  },
  {
    name: 'Maharashtra',
    code: 'MH',
    gstCodes: ['27'],
    center: [75.8, 19.4],
    rings: [
      [
        [72.8, 20.3], [73.2, 20.2], [73.6, 21.1], [74.1, 21.9], [75.0, 21.4],
        [76.4, 21.3], [77.9, 21.4], [79.3, 21.6], [80.6, 21.8], [80.2, 21.0],
        [80.1, 19.8], [80.4, 18.6], [79.5, 18.9], [78.3, 19.5], [77.3, 18.4],
        [76.4, 17.6], [75.2, 16.9], [74.2, 16.1], [73.5, 15.8], [73.3, 16.8],
        [72.9, 18.1], [72.75, 19.2],
      ],
    ],
  },
  {
    name: 'Goa',
    code: 'GA',
    gstCodes: ['30'],
    center: [74.0, 15.35],
    rings: [
      [
        [73.7, 15.78], [74.25, 15.78], [74.28, 14.92], [73.92, 14.92],
      ],
    ],
  },
  {
    name: 'Telangana',
    code: 'TS',
    gstCodes: ['36'],
    center: [79.1, 17.9],
    rings: [
      [
        [77.3, 18.4], [78.3, 19.5], [79.5, 18.9], [80.4, 18.6], [81.1, 18.0],
        [80.9, 17.2], [79.8, 16.6], [78.6, 16.1], [77.6, 16.2], [77.2, 17.1],
      ],
    ],
  },
  {
    name: 'Andhra Pradesh',
    code: 'AP',
    gstCodes: ['37'],
    center: [79.9, 15.8],
    rings: [
      [
        [77.6, 16.2], [78.6, 16.1], [79.8, 16.6], [80.9, 17.2], [81.1, 18.0],
        [82.7, 18.4], [83.9, 18.7], [84.7, 18.8], [83.4, 17.6], [82.3, 16.9],
        [81.1, 16.2], [80.2, 15.0], [80.1, 13.7], [79.3, 13.1], [78.4, 13.2],
        [77.4, 14.0], [76.9, 14.9], [77.3, 15.6],
      ],
    ],
  },
  {
    name: 'Karnataka',
    code: 'KA',
    gstCodes: ['29'],
    center: [75.8, 14.7],
    rings: [
      [
        [74.2, 16.1], [75.2, 16.9], [76.4, 17.6], [77.3, 18.4], [77.2, 17.1],
        [77.6, 16.2], [77.3, 15.6], [76.9, 14.9], [77.4, 14.0], [78.4, 13.2],
        [77.8, 12.6], [77.1, 11.7], [76.3, 11.7], [75.6, 12.1], [74.9, 12.8],
        [74.3, 14.1], [73.92, 14.92], [74.25, 15.78],
      ],
    ],
  },
  {
    name: 'Kerala',
    code: 'KL',
    gstCodes: ['32'],
    center: [76.35, 10.3],
    rings: [
      [
        [74.9, 12.8], [75.6, 12.1], [76.3, 11.7], [76.6, 10.6], [77.1, 9.7],
        [77.2, 8.7], [77.0, 8.2], [76.5, 8.9], [76.1, 9.9], [75.6, 11.3],
      ],
    ],
  },
  {
    name: 'Tamil Nadu',
    code: 'TN',
    gstCodes: ['33'],
    center: [78.6, 11.0],
    rings: [
      [
        [76.3, 11.7], [77.1, 11.7], [77.8, 12.6], [78.4, 13.2], [79.3, 13.1],
        [80.1, 13.7], [80.3, 13.0], [80.0, 12.0], [79.8, 10.9], [79.4, 10.2],
        [78.9, 9.2], [78.2, 8.7], [77.5, 8.1], [77.0, 8.2], [77.2, 8.7],
        [77.1, 9.7], [76.6, 10.6],
      ],
    ],
  },
  {
    name: 'Puducherry',
    code: 'PY',
    gstCodes: ['34'],
    center: [79.81, 11.94],
    rings: [
      [
        [79.68, 12.06], [79.96, 12.06], [79.96, 11.82], [79.68, 11.82],
      ],
    ],
  },
  // North-East States
  {
    name: 'Assam',
    code: 'AS',
    gstCodes: ['18'],
    center: [92.8, 26.2],
    rings: [
      [
        [89.8, 26.7], [91.5, 26.9], [93.2, 27.0], [94.8, 27.6], [95.9, 27.8],
        [95.4, 26.9], [94.5, 26.3], [93.7, 25.5], [93.0, 24.4], [92.4, 24.5],
        [92.0, 25.1], [90.7, 25.6], [89.8, 26.1],
      ],
    ],
  },
  {
    name: 'Arunachal Pradesh',
    code: 'AR',
    gstCodes: ['12'],
    center: [94.7, 28.0],
    rings: [
      [
        [91.5, 26.9], [91.9, 27.6], [93.2, 28.0], [94.6, 28.8], [96.2, 29.3],
        [97.4, 28.2], [96.7, 27.1], [95.9, 27.8], [94.8, 27.6], [93.2, 27.0],
      ],
    ],
  },
  {
    name: 'Meghalaya',
    code: 'ML',
    gstCodes: ['17'],
    center: [91.3, 25.5],
    rings: [
      [
        [89.9, 25.9], [90.7, 25.6], [92.0, 25.1], [92.5, 25.2], [92.2, 25.9],
        [91.0, 26.0],
      ],
    ],
  },
  {
    name: 'Nagaland',
    code: 'NL',
    gstCodes: ['13'],
    center: [94.5, 26.1],
    rings: [
      [
        [93.7, 25.5], [94.5, 26.3], [95.4, 26.9], [95.2, 25.9], [94.5, 25.3],
      ],
    ],
  },
  {
    name: 'Manipur',
    code: 'MN',
    gstCodes: ['14'],
    center: [93.9, 24.7],
    rings: [
      [
        [93.2, 24.1], [93.7, 25.5], [94.5, 25.3], [94.7, 24.5], [94.2, 23.8],
      ],
    ],
  },
  {
    name: 'Mizoram',
    code: 'MZ',
    gstCodes: ['15'],
    center: [92.8, 23.2],
    rings: [
      [
        [92.3, 24.3], [93.0, 24.4], [93.2, 24.1], [93.4, 22.8], [92.9, 22.0],
        [92.3, 22.8],
      ],
    ],
  },
  {
    name: 'Tripura',
    code: 'TR',
    gstCodes: ['16'],
    center: [91.8, 23.8],
    rings: [
      [
        [91.2, 23.9], [92.0, 24.5], [92.3, 24.3], [92.3, 23.2], [91.5, 22.9],
      ],
    ],
  },
  // Island Territories
  {
    name: 'Andaman & Nicobar',
    code: 'AN',
    gstCodes: ['35'],
    center: [92.8, 11.7],
    rings: [
      [
        [92.6, 13.5], [93.0, 13.3], [93.1, 12.1], [92.7, 11.5], [92.5, 12.4],
      ],
      [
        [92.4, 10.9], [92.8, 10.9], [92.9, 9.8], [92.6, 9.8],
      ],
      [
        [93.5, 7.6], [93.95, 7.4], [93.9, 6.7], [93.6, 6.8],
      ],
    ],
  },
  {
    name: 'Lakshadweep',
    code: 'LD',
    gstCodes: ['31'],
    center: [72.6, 10.6],
    rings: [
      [
        [72.4, 11.2], [72.8, 11.2], [72.8, 10.1], [72.4, 10.1],
      ],
    ],
  },
];

export const INDIA_STATE_BY_NAME = new Map<string, IndiaStateFeature>(
  INDIA_STATES.map((s) => [s.name.toLowerCase(), s])
);

const STATE_NAME_ALIASES: Record<string, string> = {
  gujrat: 'Gujarat',
  gj: 'Gujarat',
  mh: 'Maharashtra',
  maharastra: 'Maharashtra',
  rj: 'Rajasthan',
  mp: 'Madhya Pradesh',
  'madhya pradesh': 'Madhya Pradesh',
  up: 'Uttar Pradesh',
  'uttar pradesh': 'Uttar Pradesh',
  uk: 'Uttarakhand',
  uttaranchal: 'Uttarakhand',
  hr: 'Haryana',
  pb: 'Punjab',
  dl: 'Delhi',
  'new delhi': 'Delhi',
  nct: 'Delhi',
  ncr: 'Delhi',
  ka: 'Karnataka',
  tn: 'Tamil Nadu',
  ap: 'Andhra Pradesh',
  ts: 'Telangana',
  tg: 'Telangana',
  kl: 'Kerala',
  wb: 'West Bengal',
  'west bengal': 'West Bengal',
  od: 'Odisha',
  orissa: 'Odisha',
  or: 'Odisha',
  cg: 'Chhattisgarh',
  chattisgarh: 'Chhattisgarh',
  jh: 'Jharkhand',
  br: 'Bihar',
  hp: 'Himachal Pradesh',
  jk: 'Jammu & Kashmir',
  'jammu and kashmir': 'Jammu & Kashmir',
  la: 'Ladakh',
  ga: 'Goa',
  as: 'Assam',
  ar: 'Arunachal Pradesh',
  ml: 'Meghalaya',
  mn: 'Manipur',
  mz: 'Mizoram',
  nl: 'Nagaland',
  tr: 'Tripura',
  sk: 'Sikkim',
  py: 'Puducherry',
  pondicherry: 'Puducherry',
  ch: 'Chandigarh',
  daman: 'Daman & Diu',
  diu: 'Daman & Diu',
  silvassa: 'Dadra & Nagar Haveli',
  'dadra and nagar haveli': 'Dadra & Nagar Haveli',
  'daman and diu': 'Daman & Diu',
  andaman: 'Andaman & Nicobar',
  nicobar: 'Andaman & Nicobar',
  'andaman and nicobar': 'Andaman & Nicobar',
  lakshadweep: 'Lakshadweep',
};

/**
 * 150+ Major Indian cities & solar hubs mapped to exact [lon, lat] + canonical state.
 */
export const INDIAN_CITY_COORDS: Record<string, CityCoordEntry> = {
  // Gujarat
  ahmedabad: { city: 'Ahmedabad', state: 'Gujarat', lon: 72.5714, lat: 23.0225 },
  ahemdabad: { city: 'Ahmedabad', state: 'Gujarat', lon: 72.5714, lat: 23.0225 },
  amdavad: { city: 'Ahmedabad', state: 'Gujarat', lon: 72.5714, lat: 23.0225 },
  surat: { city: 'Surat', state: 'Gujarat', lon: 72.8311, lat: 21.1702 },
  vadodara: { city: 'Vadodara', state: 'Gujarat', lon: 73.1812, lat: 22.3072 },
  baroda: { city: 'Vadodara', state: 'Gujarat', lon: 73.1812, lat: 22.3072 },
  rajkot: { city: 'Rajkot', state: 'Gujarat', lon: 70.8022, lat: 22.3039 },
  gandhinagar: { city: 'Gandhinagar', state: 'Gujarat', lon: 72.6369, lat: 23.2156 },
  bhavnagar: { city: 'Bhavnagar', state: 'Gujarat', lon: 72.1519, lat: 21.7645 },
  jamnagar: { city: 'Jamnagar', state: 'Gujarat', lon: 70.0577, lat: 22.4707 },
  junagadh: { city: 'Junagadh', state: 'Gujarat', lon: 70.4579, lat: 21.5222 },
  anand: { city: 'Anand', state: 'Gujarat', lon: 72.9289, lat: 22.5645 },
  bharuch: { city: 'Bharuch', state: 'Gujarat', lon: 72.9959, lat: 21.7051 },
  ankleshwar: { city: 'Ankleshwar', state: 'Gujarat', lon: 73.0169, lat: 21.6264 },
  navsari: { city: 'Navsari', state: 'Gujarat', lon: 72.952, lat: 20.9467 },
  vapi: { city: 'Vapi', state: 'Gujarat', lon: 72.9106, lat: 20.3893 },
  valsad: { city: 'Valsad', state: 'Gujarat', lon: 72.9342, lat: 20.5992 },
  morbi: { city: 'Morbi', state: 'Gujarat', lon: 70.837, lat: 22.8173 },
  mehsana: { city: 'Mehsana', state: 'Gujarat', lon: 72.3693, lat: 23.588 },
  surendranagar: { city: 'Surendranagar', state: 'Gujarat', lon: 71.637, lat: 22.7284 },
  bhuj: { city: 'Bhuj', state: 'Gujarat', lon: 69.6669, lat: 23.242 },
  kutch: { city: 'Bhuj (Kutch)', state: 'Gujarat', lon: 69.6669, lat: 23.242 },
  kutchh: { city: 'Bhuj (Kutch)', state: 'Gujarat', lon: 69.6669, lat: 23.242 },
  kachchh: { city: 'Bhuj (Kutch)', state: 'Gujarat', lon: 69.6669, lat: 23.242 },
  gandhidham: { city: 'Gandhidham', state: 'Gujarat', lon: 70.1337, lat: 23.0753 },
  mundra: { city: 'Mundra', state: 'Gujarat', lon: 69.7213, lat: 22.8396 },
  porbandar: { city: 'Porbandar', state: 'Gujarat', lon: 69.6293, lat: 21.6417 },
  amreli: { city: 'Amreli', state: 'Gujarat', lon: 71.222, lat: 21.6032 },
  palanpur: { city: 'Palanpur', state: 'Gujarat', lon: 72.4383, lat: 24.1724 },
  banaskantha: { city: 'Palanpur', state: 'Gujarat', lon: 72.4383, lat: 24.1724 },
  himatnagar: { city: 'Himatnagar', state: 'Gujarat', lon: 72.963, lat: 23.5977 },
  godhra: { city: 'Godhra', state: 'Gujarat', lon: 73.6143, lat: 22.7788 },
  patan: { city: 'Patan', state: 'Gujarat', lon: 72.1266, lat: 23.8493 },
  nadiad: { city: 'Nadiad', state: 'Gujarat', lon: 72.8634, lat: 22.6916 },
  botad: { city: 'Botad', state: 'Gujarat', lon: 71.6669, lat: 22.1704 },
  veraval: { city: 'Veraval', state: 'Gujarat', lon: 70.3629, lat: 20.9077 },
  jetpur: { city: 'Jetpur', state: 'Gujarat', lon: 70.625, lat: 21.754 },
  gondal: { city: 'Gondal', state: 'Gujarat', lon: 70.7932, lat: 21.9619 },
  sanand: { city: 'Sanand', state: 'Gujarat', lon: 72.382, lat: 22.9912 },
  dholka: { city: 'Dholka', state: 'Gujarat', lon: 72.4446, lat: 22.7254 },
  kalol: { city: 'Kalol', state: 'Gujarat', lon: 72.5015, lat: 23.2471 },
  halol: { city: 'Halol', state: 'Gujarat', lon: 73.4712, lat: 22.5023 },
  bardoli: { city: 'Bardoli', state: 'Gujarat', lon: 73.1128, lat: 21.1255 },
  vyara: { city: 'Vyara', state: 'Gujarat', lon: 73.3935, lat: 21.1112 },
  dahod: { city: 'Dahod', state: 'Gujarat', lon: 74.2597, lat: 22.8397 },
  kadi: { city: 'Kadi', state: 'Gujarat', lon: 72.3333, lat: 23.2974 },
  modasa: { city: 'Modasa', state: 'Gujarat', lon: 73.2988, lat: 23.4643 },
  dwarka: { city: 'Dwarka', state: 'Gujarat', lon: 68.9685, lat: 22.2442 },

  // Maharashtra
  mumbai: { city: 'Mumbai', state: 'Maharashtra', lon: 72.8777, lat: 19.076 },
  bombay: { city: 'Mumbai', state: 'Maharashtra', lon: 72.8777, lat: 19.076 },
  'navi mumbai': { city: 'Navi Mumbai', state: 'Maharashtra', lon: 73.0297, lat: 19.033 },
  thane: { city: 'Thane', state: 'Maharashtra', lon: 72.9781, lat: 19.2183 },
  pune: { city: 'Pune', state: 'Maharashtra', lon: 73.8567, lat: 18.5204 },
  poona: { city: 'Pune', state: 'Maharashtra', lon: 73.8567, lat: 18.5204 },
  nagpur: { city: 'Nagpur', state: 'Maharashtra', lon: 79.0882, lat: 21.1458 },
  nashik: { city: 'Nashik', state: 'Maharashtra', lon: 73.7898, lat: 19.9975 },
  nasik: { city: 'Nashik', state: 'Maharashtra', lon: 73.7898, lat: 19.9975 },
  aurangabad: { city: 'Aurangabad', state: 'Maharashtra', lon: 75.3433, lat: 19.8762 },
  'chhatrapati sambhajinagar': { city: 'Aurangabad', state: 'Maharashtra', lon: 75.3433, lat: 19.8762 },
  solapur: { city: 'Solapur', state: 'Maharashtra', lon: 75.9064, lat: 17.6599 },
  kolhapur: { city: 'Kolhapur', state: 'Maharashtra', lon: 74.2433, lat: 16.705 },
  satara: { city: 'Satara', state: 'Maharashtra', lon: 74.0183, lat: 17.6805 },
  sangli: { city: 'Sangli', state: 'Maharashtra', lon: 74.5815, lat: 16.8524 },
  jalgaon: { city: 'Jalgaon', state: 'Maharashtra', lon: 75.5626, lat: 21.0077 },
  akola: { city: 'Akola', state: 'Maharashtra', lon: 77.0082, lat: 20.7002 },
  amravati: { city: 'Amravati', state: 'Maharashtra', lon: 77.7523, lat: 20.932 },
  nanded: { city: 'Nanded', state: 'Maharashtra', lon: 77.321, lat: 19.1383 },
  latur: { city: 'Latur', state: 'Maharashtra', lon: 76.5604, lat: 18.4088 },
  ahmednagar: { city: 'Ahmednagar', state: 'Maharashtra', lon: 74.748, lat: 19.0948 },
  dhule: { city: 'Dhule', state: 'Maharashtra', lon: 74.7749, lat: 20.9042 },
  chandrapur: { city: 'Chandrapur', state: 'Maharashtra', lon: 79.2961, lat: 19.9615 },
  ratnagiri: { city: 'Ratnagiri', state: 'Maharashtra', lon: 73.312, lat: 16.9902 },
  palghar: { city: 'Palghar', state: 'Maharashtra', lon: 72.7699, lat: 19.6967 },
  vasai: { city: 'Vasai', state: 'Maharashtra', lon: 72.8397, lat: 19.3919 },

  // Rajasthan
  jaipur: { city: 'Jaipur', state: 'Rajasthan', lon: 75.7873, lat: 26.9124 },
  jodhpur: { city: 'Jodhpur', state: 'Rajasthan', lon: 73.0243, lat: 26.2389 },
  udaipur: { city: 'Udaipur', state: 'Rajasthan', lon: 73.7125, lat: 24.5854 },
  kota: { city: 'Kota', state: 'Rajasthan', lon: 75.8648, lat: 25.2138 },
  bikaner: { city: 'Bikaner', state: 'Rajasthan', lon: 73.3119, lat: 28.0229 },
  ajmer: { city: 'Ajmer', state: 'Rajasthan', lon: 74.6399, lat: 26.4499 },
  bhilwara: { city: 'Bhilwara', state: 'Rajasthan', lon: 74.6313, lat: 25.3407 },
  alwar: { city: 'Alwar', state: 'Rajasthan', lon: 76.6346, lat: 27.553 },
  bhiwadi: { city: 'Bhiwadi', state: 'Rajasthan', lon: 76.8606, lat: 28.209 },
  jaisalmer: { city: 'Jaisalmer', state: 'Rajasthan', lon: 70.9083, lat: 26.9157 },
  barmer: { city: 'Barmer', state: 'Rajasthan', lon: 71.3967, lat: 25.7521 },
  sikar: { city: 'Sikar', state: 'Rajasthan', lon: 75.1398, lat: 27.6094 },
  pali: { city: 'Pali', state: 'Rajasthan', lon: 73.3234, lat: 25.7711 },
  sriganganagar: { city: 'Sri Ganganagar', state: 'Rajasthan', lon: 73.8772, lat: 29.9038 },
  chittorgarh: { city: 'Chittorgarh', state: 'Rajasthan', lon: 74.6299, lat: 24.8887 },
  bharatpur: { city: 'Bharatpur', state: 'Rajasthan', lon: 77.4895, lat: 27.2152 },
  neemrana: { city: 'Neemrana', state: 'Rajasthan', lon: 76.3849, lat: 27.9889 },

  // Madhya Pradesh
  indore: { city: 'Indore', state: 'Madhya Pradesh', lon: 75.8577, lat: 22.7196 },
  bhopal: { city: 'Bhopal', state: 'Madhya Pradesh', lon: 77.4126, lat: 23.2599 },
  jabalpur: { city: 'Jabalpur', state: 'Madhya Pradesh', lon: 79.9864, lat: 23.1815 },
  gwalior: { city: 'Gwalior', state: 'Madhya Pradesh', lon: 78.1828, lat: 26.2183 },
  ujjain: { city: 'Ujjain', state: 'Madhya Pradesh', lon: 75.7849, lat: 23.1765 },
  dewas: { city: 'Dewas', state: 'Madhya Pradesh', lon: 76.0534, lat: 22.9676 },
  rewa: { city: 'Rewa', state: 'Madhya Pradesh', lon: 81.3037, lat: 24.5362 },
  satna: { city: 'Satna', state: 'Madhya Pradesh', lon: 80.8322, lat: 24.6005 },
  sagar: { city: 'Sagar', state: 'Madhya Pradesh', lon: 78.7378, lat: 23.8388 },
  ratlam: { city: 'Ratlam', state: 'Madhya Pradesh', lon: 75.0376, lat: 23.3315 },
  pithampur: { city: 'Pithampur', state: 'Madhya Pradesh', lon: 75.6946, lat: 22.6134 },
  neemuch: { city: 'Neemuch', state: 'Madhya Pradesh', lon: 74.8726, lat: 24.4764 },
  khandwa: { city: 'Khandwa', state: 'Madhya Pradesh', lon: 76.3498, lat: 21.8314 },

  // Uttar Pradesh
  lucknow: { city: 'Lucknow', state: 'Uttar Pradesh', lon: 80.9462, lat: 26.8467 },
  kanpur: { city: 'Kanpur', state: 'Uttar Pradesh', lon: 80.3319, lat: 26.4499 },
  noida: { city: 'Noida', state: 'Uttar Pradesh', lon: 77.391, lat: 28.5355 },
  'greater noida': { city: 'Greater Noida', state: 'Uttar Pradesh', lon: 77.504, lat: 28.4744 },
  ghaziabad: { city: 'Ghaziabad', state: 'Uttar Pradesh', lon: 77.4538, lat: 28.6692 },
  agra: { city: 'Agra', state: 'Uttar Pradesh', lon: 78.0081, lat: 27.1767 },
  varanasi: { city: 'Varanasi', state: 'Uttar Pradesh', lon: 82.9739, lat: 25.3176 },
  prayagraj: { city: 'Prayagraj', state: 'Uttar Pradesh', lon: 81.8463, lat: 25.4358 },
  allahabad: { city: 'Prayagraj', state: 'Uttar Pradesh', lon: 81.8463, lat: 25.4358 },
  meerut: { city: 'Meerut', state: 'Uttar Pradesh', lon: 77.7064, lat: 28.9845 },
  bareilly: { city: 'Bareilly', state: 'Uttar Pradesh', lon: 79.4304, lat: 28.367 },
  aligarh: { city: 'Aligarh', state: 'Uttar Pradesh', lon: 78.088, lat: 27.8974 },
  moradabad: { city: 'Moradabad', state: 'Uttar Pradesh', lon: 78.7733, lat: 28.8386 },
  gorakhpur: { city: 'Gorakhpur', state: 'Uttar Pradesh', lon: 83.3732, lat: 26.7606 },
  jhansi: { city: 'Jhansi', state: 'Uttar Pradesh', lon: 78.5685, lat: 25.4484 },
  mathura: { city: 'Mathura', state: 'Uttar Pradesh', lon: 77.6737, lat: 27.4924 },
  ayodhya: { city: 'Ayodhya', state: 'Uttar Pradesh', lon: 82.1998, lat: 26.7922 },

  // Delhi / NCR / Haryana / Punjab / Chandigarh
  delhi: { city: 'New Delhi', state: 'Delhi', lon: 77.209, lat: 28.6139 },
  'new delhi': { city: 'New Delhi', state: 'Delhi', lon: 77.209, lat: 28.6139 },
  gurugram: { city: 'Gurugram', state: 'Haryana', lon: 77.0266, lat: 28.4595 },
  gurgaon: { city: 'Gurugram', state: 'Haryana', lon: 77.0266, lat: 28.4595 },
  faridabad: { city: 'Faridabad', state: 'Haryana', lon: 77.3178, lat: 28.4089 },
  panipat: { city: 'Panipat', state: 'Haryana', lon: 76.9635, lat: 29.3909 },
  sonipat: { city: 'Sonipat', state: 'Haryana', lon: 77.0151, lat: 28.9931 },
  karnal: { city: 'Karnal', state: 'Haryana', lon: 76.9905, lat: 29.6857 },
  hisar: { city: 'Hisar', state: 'Haryana', lon: 75.7217, lat: 29.1492 },
  rohtak: { city: 'Rohtak', state: 'Haryana', lon: 76.6066, lat: 28.8955 },
  ambala: { city: 'Ambala', state: 'Haryana', lon: 76.7767, lat: 30.3782 },
  rewari: { city: 'Rewari', state: 'Haryana', lon: 76.6191, lat: 28.1989 },
  chandigarh: { city: 'Chandigarh', state: 'Chandigarh', lon: 76.7794, lat: 30.7333 },
  ludhiana: { city: 'Ludhiana', state: 'Punjab', lon: 75.8573, lat: 30.901 },
  amritsar: { city: 'Amritsar', state: 'Punjab', lon: 74.8723, lat: 31.634 },
  jalandhar: { city: 'Jalandhar', state: 'Punjab', lon: 75.5762, lat: 31.326 },
  patiala: { city: 'Patiala', state: 'Punjab', lon: 76.3869, lat: 30.3398 },
  mohali: { city: 'Mohali', state: 'Punjab', lon: 76.7179, lat: 30.7046 },
  bathinda: { city: 'Bathinda', state: 'Punjab', lon: 74.9455, lat: 30.211 },

  // Karnataka
  bengaluru: { city: 'Bengaluru', state: 'Karnataka', lon: 77.5946, lat: 12.9716 },
  bangalore: { city: 'Bengaluru', state: 'Karnataka', lon: 77.5946, lat: 12.9716 },
  mysuru: { city: 'Mysuru', state: 'Karnataka', lon: 76.6394, lat: 12.2958 },
  mysore: { city: 'Mysuru', state: 'Karnataka', lon: 76.6394, lat: 12.2958 },
  hubballi: { city: 'Hubballi', state: 'Karnataka', lon: 75.124, lat: 15.3647 },
  hubli: { city: 'Hubballi', state: 'Karnataka', lon: 75.124, lat: 15.3647 },
  dharwad: { city: 'Dharwad', state: 'Karnataka', lon: 75.0078, lat: 15.4589 },
  mangaluru: { city: 'Mangaluru', state: 'Karnataka', lon: 74.856, lat: 12.9141 },
  mangalore: { city: 'Mangaluru', state: 'Karnataka', lon: 74.856, lat: 12.9141 },
  belagavi: { city: 'Belagavi', state: 'Karnataka', lon: 74.4977, lat: 15.8497 },
  belgaum: { city: 'Belagavi', state: 'Karnataka', lon: 74.4977, lat: 15.8497 },
  kalaburagi: { city: 'Kalaburagi', state: 'Karnataka', lon: 76.8343, lat: 17.3297 },
  gulbarga: { city: 'Kalaburagi', state: 'Karnataka', lon: 76.8343, lat: 17.3297 },
  ballari: { city: 'Ballari', state: 'Karnataka', lon: 76.9214, lat: 15.1394 },
  bellary: { city: 'Ballari', state: 'Karnataka', lon: 76.9214, lat: 15.1394 },
  tumakuru: { city: 'Tumakuru', state: 'Karnataka', lon: 77.114, lat: 13.3392 },
  davanagere: { city: 'Davanagere', state: 'Karnataka', lon: 75.9218, lat: 14.4644 },
  shivamogga: { city: 'Shivamogga', state: 'Karnataka', lon: 75.5681, lat: 13.9299 },
  udupi: { city: 'Udupi', state: 'Karnataka', lon: 74.7421, lat: 13.3409 },
  pavagada: { city: 'Pavagada', state: 'Karnataka', lon: 77.2797, lat: 14.1003 },

  // Tamil Nadu
  chennai: { city: 'Chennai', state: 'Tamil Nadu', lon: 80.2707, lat: 13.0827 },
  madras: { city: 'Chennai', state: 'Tamil Nadu', lon: 80.2707, lat: 13.0827 },
  coimbatore: { city: 'Coimbatore', state: 'Tamil Nadu', lon: 76.9558, lat: 11.0168 },
  madurai: { city: 'Madurai', state: 'Tamil Nadu', lon: 78.1198, lat: 9.9252 },
  trichy: { city: 'Tiruchirappalli', state: 'Tamil Nadu', lon: 78.7047, lat: 10.7905 },
  tiruchirappalli: { city: 'Tiruchirappalli', state: 'Tamil Nadu', lon: 78.7047, lat: 10.7905 },
  salem: { city: 'Salem', state: 'Tamil Nadu', lon: 78.146, lat: 11.6643 },
  tiruppur: { city: 'Tiruppur', state: 'Tamil Nadu', lon: 77.3411, lat: 11.1085 },
  erode: { city: 'Erode', state: 'Tamil Nadu', lon: 77.7172, lat: 11.341 },
  vellore: { city: 'Vellore', state: 'Tamil Nadu', lon: 79.1325, lat: 12.9165 },
  tirunelveli: { city: 'Tirunelveli', state: 'Tamil Nadu', lon: 77.7567, lat: 8.7139 },
  thoothukudi: { city: 'Thoothukudi', state: 'Tamil Nadu', lon: 78.1348, lat: 8.7642 },
  tuticorin: { city: 'Thoothukudi', state: 'Tamil Nadu', lon: 78.1348, lat: 8.7642 },
  hosur: { city: 'Hosur', state: 'Tamil Nadu', lon: 77.8253, lat: 12.7409 },
  karur: { city: 'Karur', state: 'Tamil Nadu', lon: 78.0766, lat: 10.9601 },
  kamuthi: { city: 'Kamuthi', state: 'Tamil Nadu', lon: 78.3746, lat: 9.4063 },

  // Telangana
  hyderabad: { city: 'Hyderabad', state: 'Telangana', lon: 78.4867, lat: 17.385 },
  secunderabad: { city: 'Hyderabad', state: 'Telangana', lon: 78.4983, lat: 17.4399 },
  warangal: { city: 'Warangal', state: 'Telangana', lon: 79.5941, lat: 17.9689 },
  nizamabad: { city: 'Nizamabad', state: 'Telangana', lon: 78.0941, lat: 18.6725 },
  karimnagar: { city: 'Karimnagar', state: 'Telangana', lon: 79.1288, lat: 18.4386 },
  khammam: { city: 'Khammam', state: 'Telangana', lon: 80.1514, lat: 17.2473 },

  // Andhra Pradesh
  visakhapatnam: { city: 'Visakhapatnam', state: 'Andhra Pradesh', lon: 83.2185, lat: 17.6868 },
  vizag: { city: 'Visakhapatnam', state: 'Andhra Pradesh', lon: 83.2185, lat: 17.6868 },
  vijayawada: { city: 'Vijayawada', state: 'Andhra Pradesh', lon: 80.648, lat: 16.5062 },
  guntur: { city: 'Guntur', state: 'Andhra Pradesh', lon: 80.4365, lat: 16.3067 },
  nellore: { city: 'Nellore', state: 'Andhra Pradesh', lon: 79.9865, lat: 14.4426 },
  kurnool: { city: 'Kurnool', state: 'Andhra Pradesh', lon: 78.0373, lat: 15.8281 },
  tirupati: { city: 'Tirupati', state: 'Andhra Pradesh', lon: 79.4192, lat: 13.6288 },
  anantapur: { city: 'Anantapur', state: 'Andhra Pradesh', lon: 77.6006, lat: 14.6819 },
  rajahmundry: { city: 'Rajahmundry', state: 'Andhra Pradesh', lon: 81.804, lat: 17.0005 },
  kakinada: { city: 'Kakinada', state: 'Andhra Pradesh', lon: 82.2475, lat: 16.9891 },
  kadapa: { city: 'Kadapa', state: 'Andhra Pradesh', lon: 78.8242, lat: 14.4673 },

  // Kerala
  kochi: { city: 'Kochi', state: 'Kerala', lon: 76.2673, lat: 9.9312 },
  cochin: { city: 'Kochi', state: 'Kerala', lon: 76.2673, lat: 9.9312 },
  ernakulam: { city: 'Kochi', state: 'Kerala', lon: 76.2673, lat: 9.9312 },
  thiruvananthapuram: { city: 'Thiruvananthapuram', state: 'Kerala', lon: 76.9366, lat: 8.5241 },
  trivandrum: { city: 'Thiruvananthapuram', state: 'Kerala', lon: 76.9366, lat: 8.5241 },
  kozhikode: { city: 'Kozhikode', state: 'Kerala', lon: 75.7804, lat: 11.2588 },
  calicut: { city: 'Kozhikode', state: 'Kerala', lon: 75.7804, lat: 11.2588 },
  thrissur: { city: 'Thrissur', state: 'Kerala', lon: 76.2144, lat: 10.5276 },
  kannur: { city: 'Kannur', state: 'Kerala', lon: 75.3704, lat: 11.8745 },
  kollam: { city: 'Kollam', state: 'Kerala', lon: 76.6141, lat: 8.8932 },

  // East / Central / North / NE
  kolkata: { city: 'Kolkata', state: 'West Bengal', lon: 88.3639, lat: 22.5726 },
  calcutta: { city: 'Kolkata', state: 'West Bengal', lon: 88.3639, lat: 22.5726 },
  howrah: { city: 'Howrah', state: 'West Bengal', lon: 88.2636, lat: 22.5958 },
  siliguri: { city: 'Siliguri', state: 'West Bengal', lon: 88.3953, lat: 26.7271 },
  durgapur: { city: 'Durgapur', state: 'West Bengal', lon: 87.3119, lat: 23.5204 },
  asansol: { city: 'Asansol', state: 'West Bengal', lon: 86.9524, lat: 23.6739 },
  bhubaneswar: { city: 'Bhubaneswar', state: 'Odisha', lon: 85.8245, lat: 20.2961 },
  cuttack: { city: 'Cuttack', state: 'Odisha', lon: 85.883, lat: 20.4625 },
  rourkela: { city: 'Rourkela', state: 'Odisha', lon: 84.8536, lat: 22.2604 },
  raipur: { city: 'Raipur', state: 'Chhattisgarh', lon: 81.6296, lat: 21.2514 },
  bilaspur: { city: 'Bilaspur', state: 'Chhattisgarh', lon: 82.1391, lat: 22.0797 },
  bhilai: { city: 'Bhilai', state: 'Chhattisgarh', lon: 81.3509, lat: 21.1938 },
  ranchi: { city: 'Ranchi', state: 'Jharkhand', lon: 85.3096, lat: 23.3441 },
  jamshedpur: { city: 'Jamshedpur', state: 'Jharkhand', lon: 86.2029, lat: 22.8046 },
  dhanbad: { city: 'Dhanbad', state: 'Jharkhand', lon: 86.4304, lat: 23.7957 },
  patna: { city: 'Patna', state: 'Bihar', lon: 85.1376, lat: 25.5941 },
  gaya: { city: 'Gaya', state: 'Bihar', lon: 85.0002, lat: 24.7914 },
  muzaffarpur: { city: 'Muzaffarpur', state: 'Bihar', lon: 85.391, lat: 26.1209 },
  dehradun: { city: 'Dehradun', state: 'Uttarakhand', lon: 78.0322, lat: 30.3165 },
  haridwar: { city: 'Haridwar', state: 'Uttarakhand', lon: 78.1642, lat: 29.9457 },
  roorkee: { city: 'Roorkee', state: 'Uttarakhand', lon: 77.888, lat: 29.8543 },
  rudrapur: { city: 'Rudrapur', state: 'Uttarakhand', lon: 79.4008, lat: 28.9756 },
  shimla: { city: 'Shimla', state: 'Himachal Pradesh', lon: 77.1734, lat: 31.1048 },
  baddi: { city: 'Baddi', state: 'Himachal Pradesh', lon: 76.7914, lat: 30.9578 },
  srinagar: { city: 'Srinagar', state: 'Jammu & Kashmir', lon: 74.7973, lat: 34.0837 },
  jammu: { city: 'Jammu', state: 'Jammu & Kashmir', lon: 74.857, lat: 32.7266 },
  leh: { city: 'Leh', state: 'Ladakh', lon: 77.5771, lat: 34.1526 },
  guwahati: { city: 'Guwahati', state: 'Assam', lon: 91.7362, lat: 26.1445 },
  shillong: { city: 'Shillong', state: 'Meghalaya', lon: 91.8933, lat: 25.5788 },
  agartala: { city: 'Agartala', state: 'Tripura', lon: 91.2868, lat: 23.8315 },
  imphal: { city: 'Imphal', state: 'Manipur', lon: 93.9368, lat: 24.817 },
  aizawl: { city: 'Aizawl', state: 'Mizoram', lon: 92.7176, lat: 23.7271 },
  kohima: { city: 'Kohima', state: 'Nagaland', lon: 94.1086, lat: 25.6751 },
  itanagar: { city: 'Itanagar', state: 'Arunachal Pradesh', lon: 93.6053, lat: 27.0844 },
  gangtok: { city: 'Gangtok', state: 'Sikkim', lon: 88.6138, lat: 27.3314 },
  panaji: { city: 'Panaji', state: 'Goa', lon: 73.8278, lat: 15.4909 },
  goa: { city: 'Panaji', state: 'Goa', lon: 73.8278, lat: 15.4909 },
  margao: { city: 'Margao', state: 'Goa', lon: 73.9581, lat: 15.2736 },
  vasco: { city: 'Vasco da Gama', state: 'Goa', lon: 73.812, lat: 15.3982 },
  puducherry: { city: 'Puducherry', state: 'Puducherry', lon: 79.8083, lat: 11.9416 },
  pondicherry: { city: 'Puducherry', state: 'Puducherry', lon: 79.8083, lat: 11.9416 },
  silvassa: { city: 'Silvassa', state: 'Dadra & Nagar Haveli', lon: 73.0169, lat: 20.2737 },
  daman: { city: 'Daman', state: 'Daman & Diu', lon: 72.8328, lat: 20.3974 },
  diu: { city: 'Diu', state: 'Daman & Diu', lon: 70.9125, lat: 20.7144 },
  'port blair': { city: 'Port Blair', state: 'Andaman & Nicobar', lon: 92.7265, lat: 11.6234 },
};

// Pre-sorted city keys (longest first) so "navi mumbai" matches before "mumbai"
const SORTED_CITY_KEYS = Object.keys(INDIAN_CITY_COORDS).sort((a, b) => b.length - a.length);

// Canonical state name list sorted longest first for free-text matching
const SORTED_STATE_MATCHERS: Array<{ needle: string; stateName: string }> = [
  ...INDIA_STATES.map((s) => ({ needle: s.name.toLowerCase(), stateName: s.name })),
  ...Object.entries(STATE_NAME_ALIASES)
    .filter(([k]) => k.length > 2)
    .map(([k, stateName]) => ({ needle: k.toLowerCase(), stateName })),
].sort((a, b) => b.needle.length - a.needle.length);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findCityInText(raw: string): CityCoordEntry | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  for (const key of SORTED_CITY_KEYS) {
    // Word-boundary check so short city names (e.g., "goa", "diu", "leh") never match inside unrelated words
    const re = new RegExp(`(?:^|[^a-z])${escapeRegex(key)}(?:$|[^a-z])`, 'i');
    if (re.test(lower)) {
      return INDIAN_CITY_COORDS[key];
    }
  }
  return null;
}

function findStateInText(raw: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;

  // Exact match including 2-letter aliases (e.g. "GJ", "MH")
  if (INDIA_STATE_BY_NAME.has(trimmed)) {
    return INDIA_STATE_BY_NAME.get(trimmed)!.name;
  }
  if (STATE_NAME_ALIASES[trimmed]) {
    return STATE_NAME_ALIASES[trimmed];
  }

  for (const { needle, stateName } of SORTED_STATE_MATCHERS) {
    const re = new RegExp(`(?:^|[^a-z])${escapeRegex(needle)}(?:$|[^a-z])`, 'i');
    if (re.test(trimmed)) {
      return stateName;
    }
  }
  return null;
}

function titleCaseClean(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1).toLowerCase() : ''))
    .join(' ');
}

/**
 * Resolves a project's State, City, and [lon, lat] using:
 * 1. project.location / project.city / project.state
 * 2. matchedClient.city / matchedClient.state / matchedClient.billingAddress / matchedClient.address
 * 3. matchedClient.gstin via INDIAN_GST_STATE_MAP
 */
export function resolveProjectGeoLocation(project: any, matchedClient: any): ResolvedProjectGeo | null {
  const projLoc = String(project?.location || '').trim();
  const projCity = String(project?.city || '').trim();
  const projState = String(project?.state || '').trim();
  const clientCity = String(matchedClient?.city || '').trim();
  const clientState = String(matchedClient?.state || matchedClient?.billingState || '').trim();
  const clientAddr =
    typeof matchedClient?.billingAddress === 'string'
      ? matchedClient.billingAddress
      : typeof matchedClient?.address === 'string'
        ? matchedClient.address
        : '';
  const gstinRaw = String(
    matchedClient?.gstin || matchedClient?.gstNumber || project?.clientGstin || ''
  ).trim();

  // Step 1: Match specific city from project.location / project.city first, then client city/address
  const cityHit =
    findCityInText(projCity) ||
    findCityInText(projLoc) ||
    findCityInText(clientCity) ||
    findCityInText(clientAddr);

  if (cityHit) {
    return {
      state: cityHit.state,
      city: cityHit.city,
      lon: cityHit.lon,
      lat: cityHit.lat,
      isCityResolved: true,
      source: 'city',
    };
  }

  // Step 2: Resolve State from GSTIN using INDIAN_GST_STATE_MAP
  let gstinState: string | null = null;
  const gstMatch = gstinRaw.match(/^(\d{2})/);
  if (gstMatch) {
    const code = gstMatch[1];
    const mapped = INDIAN_GST_STATE_MAP[code];
    if (mapped && INDIA_STATE_BY_NAME.has(mapped.toLowerCase())) {
      gstinState = INDIA_STATE_BY_NAME.get(mapped.toLowerCase())!.name;
    }
  }

  // Step 3: Resolve State from explicit state/location/address fields
  const resolvedState =
    findStateInText(projState) ||
    findStateInText(projLoc) ||
    findStateInText(clientState) ||
    gstinState ||
    findStateInText(clientCity) ||
    findStateInText(clientAddr);

  if (!resolvedState) {
    return null;
  }

  const stateFeature = INDIA_STATE_BY_NAME.get(resolvedState.toLowerCase());
  if (!stateFeature) return null;

  const fallbackCityLabel =
    projCity && projCity.toLowerCase() !== 'n/a' && projCity.toLowerCase() !== resolvedState.toLowerCase()
      ? titleCaseClean(projCity)
      : projLoc && projLoc.toLowerCase() !== 'n/a' && projLoc.length <= 28 && projLoc.toLowerCase() !== resolvedState.toLowerCase()
        ? titleCaseClean(projLoc)
        : clientCity && clientCity.toLowerCase() !== 'n/a' && clientCity.toLowerCase() !== resolvedState.toLowerCase()
          ? titleCaseClean(clientCity)
          : null;

  return {
    state: stateFeature.name,
    city: fallbackCityLabel,
    lon: stateFeature.center[0],
    lat: stateFeature.center[1],
    isCityResolved: false,
    source: gstinState && resolvedState === gstinState ? 'gstin' : 'state',
  };
}
