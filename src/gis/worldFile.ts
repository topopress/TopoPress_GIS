/**
 * TopoPress GIS — ESRI World File (.jgw / .jpgw / .pgw / .wld) + Image Georeferencing Importer
 *
 * Supports:
 * - Standard 6-line ESRI World Files: A (X scale), D (Y skew), B (X skew), E (Y scale), C (UL X), F (UL Y)
 * - Optional accompanying .prj WKT projection file
 * - Automatic CRS detection & conversion to WGS84 for:
 *     - Geographic WGS84 / NAD83 (EPSG:4326 / EPSG:4269)
 *     - Web Mercator (EPSG:3857)
 *     - UTM Zones 1–60 North & South (EPSG:326xx, 327xx, 269xx, 267xx)
 *     - Virginia South State Plane (EPSG:2284, US survey feet)
 * - Full affine support including rotated/skewed imagery
 */

import type { BBox, GeoreferencedImageData, GISLayer, LonLat } from './types';
import { webMercatorToLonLat } from './crs';

const FT_TO_M = 0.3048;
const US_FT_TO_M = 1200 / 3937;

export interface WorldFileParams {
  A: number; // pixel size in X direction
  D: number; // rotation about Y axis
  B: number; // rotation about X axis
  E: number; // pixel size in Y direction (usually negative)
  C: number; // X coordinate of center of upper-left pixel
  F: number; // Y coordinate of center of upper-left pixel
  fileName: string;
}

/** Parse a standard 6-line ESRI World File (.jgw, .jpgw, .pgw, .wld) */
export function parseWorldFileText(text: string, fileName: string): WorldFileParams {
  const nums = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => Number(line.split(/\s+/)[0]));

  if (nums.length < 6 || nums.slice(0, 6).some((v) => !Number.isFinite(v))) {
    throw new Error(
      `Invalid world file "${fileName}". Expected 6 numeric lines (X-scale, Y-skew, X-skew, Y-scale, X-origin, Y-origin).`
    );
  }

  const [A, D, B, E, C, F] = nums;
  if (Math.abs(A) < 1e-15 && Math.abs(B) < 1e-15) {
    throw new Error(`World file "${fileName}" has zero X pixel scale.`);
  }
  if (Math.abs(E) < 1e-15 && Math.abs(D) < 1e-15) {
    throw new Error(`World file "${fileName}" has zero Y pixel scale.`);
  }

  return { A, D, B, E, C, F, fileName };
}

/** Exact WGS84/GRS80 Inverse Transverse Mercator for UTM zones */
function utmToLonLat(
  easting: number,
  northing: number,
  zone: number,
  northern: boolean
): LonLat {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const eSq = f * (2 - f);
  const ePrimeSq = eSq / (1 - eSq);
  const k0 = 0.9996;

  const x = easting - 500000.0;
  const y = northern ? northing : northing - 10000000.0;

  const M = y / k0;
  const mu =
    M / (a * (1 - eSq / 4 - (3 * eSq * eSq) / 64 - (5 * eSq * eSq * eSq) / 256));

  const e1 = (1 - Math.sqrt(1 - eSq)) / (1 + Math.sqrt(1 - eSq));
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * Math.pow(e1, 3)) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * Math.pow(e1, 4)) / 32) * Math.sin(4 * mu) +
    ((151 * Math.pow(e1, 3)) / 96) * Math.sin(6 * mu) +
    ((1097 * Math.pow(e1, 4)) / 512) * Math.sin(8 * mu);

  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const tanPhi1 = Math.tan(phi1);

  const N1 = a / Math.sqrt(1 - eSq * sinPhi1 * sinPhi1);
  const T1 = tanPhi1 * tanPhi1;
  const C1 = ePrimeSq * cosPhi1 * cosPhi1;
  const R1 = (a * (1 - eSq)) / Math.pow(1 - eSq * sinPhi1 * sinPhi1, 1.5);
  const D = x / (N1 * k0);

  const latRad =
    phi1 -
    ((N1 * tanPhi1) / R1) *
      ((D * D) / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ePrimeSq) * Math.pow(D, 4)) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ePrimeSq - 3 * C1 * C1) *
          Math.pow(D, 6)) /
          720);

  const lonOriginDeg = (zone - 1) * 6 - 180 + 3;
  const lonRad =
    (D -
      ((1 + 2 * T1 + C1) * Math.pow(D, 3)) / 6 +
      ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ePrimeSq + 24 * T1 * T1) * Math.pow(D, 5)) /
        120) /
    cosPhi1;

  return [lonOriginDeg + (lonRad * 180) / Math.PI, (latRad * 180) / Math.PI];
}

/** Inverse of Virginia South State Plane (EPSG:2284, US Survey Feet) matching crs.ts */
function vaStatePlaneToLonLat(eastingFt: number, northingFt: number): LonLat {
  const lat0 = 36.3333333333;
  const lon0 = -78.5;
  const mPerDegLat = 110975.0;
  const eastingM = eastingFt * US_FT_TO_M;
  const northingM = northingFt * US_FT_TO_M;
  const lat = lat0 + (northingM - 1000000.0) / mPerDegLat;
  const mPerDegLon = Math.max(1000, 111320.0 * Math.cos((lat * Math.PI) / 180));
  const lon = lon0 + (eastingM - 3500000.0) / mPerDegLon;
  return [lon, lat];
}

interface DetectedPrj {
  crs: string;
  mode: 'geo' | 'mercator' | 'utm' | 'va2284';
  utmZone?: number;
  utmNorth?: boolean;
  unitToMeters: number;
}

function detectProjectionFromPrj(prjText: string): DetectedPrj | null {
  const up = prjText.toUpperCase();
  const isUsFoot = up.includes('FOOT_US') || up.includes('US_SURVEY_FOOT') || up.includes('0.3048006');
  const isFoot = isUsFoot || up.includes('UNIT["FOOT') || up.includes('0.3048');
  const unitToMeters = isUsFoot ? US_FT_TO_M : isFoot ? FT_TO_M : 1.0;

  if (up.includes('PSEUDO_MERCATOR') || up.includes('AUXILIARY_SPHERE') || up.includes('3857')) {
    return { crs: 'EPSG:3857', mode: 'mercator', unitToMeters };
  }

  if (up.includes('VIRGINIA') && up.includes('SOUTH')) {
    return { crs: 'EPSG:2284', mode: 'va2284', unitToMeters: US_FT_TO_M };
  }

  const utmMatch = up.match(/UTM[\s_]*ZONE[\s_]*(\d{1,2})\s*([NS])?/);
  if (utmMatch) {
    const zone = Number(utmMatch[1]);
    const north = utmMatch[2] !== 'S';
    if (zone >= 1 && zone <= 60) {
      const code = north
        ? up.includes('NAD83') || up.includes('NAD_1983')
          ? `EPSG:${26900 + zone}`
          : `EPSG:${32600 + zone}`
        : `EPSG:${32700 + zone}`;
      return { crs: code, mode: 'utm', utmZone: zone, utmNorth: north, unitToMeters };
    }
  }

  if (up.startsWith('GEOGCS[') || (!up.includes('PROJCS[') && (up.includes('WGS_1984') || up.includes('WGS 84') || up.includes('NAD83') || up.includes('NAD_1983')))) {
    return {
      crs: up.includes('NAD83') || up.includes('NAD_1983') ? 'EPSG:4269' : 'EPSG:4326',
      mode: 'geo',
      unitToMeters: 1.0,
    };
  }

  return null;
}

function parseProjectCrs(crs: string): DetectedPrj | null {
  const code = crs.trim().toUpperCase();
  if (code === 'EPSG:4326' || code === 'EPSG:4269') {
    return { crs: code, mode: 'geo', unitToMeters: 1.0 };
  }
  if (code === 'EPSG:3857') {
    return { crs: 'EPSG:3857', mode: 'mercator', unitToMeters: 1.0 };
  }
  if (code === 'EPSG:2284') {
    return { crs: 'EPSG:2284', mode: 'va2284', unitToMeters: US_FT_TO_M };
  }
  const m = code.match(/^EPSG:(\d+)$/);
  if (m) {
    const num = Number(m[1]);
    if (num >= 32601 && num <= 32660) {
      return { crs: code, mode: 'utm', utmZone: num - 32600, utmNorth: true, unitToMeters: 1.0 };
    }
    if (num >= 32701 && num <= 32760) {
      return { crs: code, mode: 'utm', utmZone: num - 32700, utmNorth: false, unitToMeters: 1.0 };
    }
    if (num >= 26901 && num <= 26923) {
      return { crs: code, mode: 'utm', utmZone: num - 26900, utmNorth: true, unitToMeters: 1.0 };
    }
  }
  return null;
}

function isValidGeoCorners(corners: LonLat[]): boolean {
  return corners.every(
    ([lon, lat]) =>
      Number.isFinite(lon) &&
      Number.isFinite(lat) &&
      lon >= -180.5 &&
      lon <= 180.5 &&
      lat >= -89.5 &&
      lat <= 89.5
  );
}

function transformRawPoint(x: number, y: number, proj: DetectedPrj): LonLat {
  if (proj.mode === 'geo') return [x, y];
  if (proj.mode === 'mercator') {
    return webMercatorToLonLat([x * proj.unitToMeters, y * proj.unitToMeters]);
  }
  if (proj.mode === 'va2284') {
    return vaStatePlaneToLonLat(x, y);
  }
  return utmToLonLat(
    x * proj.unitToMeters,
    y * proj.unitToMeters,
    proj.utmZone ?? 17,
    proj.utmNorth ?? true
  );
}

function cornersToBBox(corners: [LonLat, LonLat, LonLat, LonLat]): BBox {
  const lons = corners.map((c) => c[0]);
  const lats = corners.map((c) => c[1]);
  return {
    minLon: Math.min(...lons),
    maxLon: Math.max(...lons),
    minLat: Math.min(...lats),
    maxLat: Math.max(...lats),
  };
}

/**
 * Compute geographic WGS84 footprint from image pixel dimensions and 6-line ESRI World File.
 */
export function computeWorldFileFootprint(
  width: number,
  height: number,
  wf: WorldFileParams,
  projectCrs: string,
  fallbackBBox: BBox,
  prjText?: string | null
): {
  corners: [LonLat, LonLat, LonLat, LonLat];
  bbox: BBox;
  crs: string;
  hasRotation: boolean;
  georeferenced: boolean;
} {
  // Per ESRI World File spec: (C, F) is the CENTER of pixel (0, 0).
  // Outer raster corners lie at pixel coordinates (-0.5, -0.5) .. (width - 0.5, height - 0.5).
  const rawCorner = (px: number, py: number): [number, number] => [
    wf.C + wf.A * px + wf.B * py,
    wf.F + wf.D * px + wf.E * py,
  ];

  const rawCorners: [[number, number], [number, number], [number, number], [number, number]] = [
    rawCorner(-0.5, -0.5),
    rawCorner(width - 0.5, -0.5),
    rawCorner(width - 0.5, height - 0.5),
    rawCorner(-0.5, height - 0.5),
  ];

  const hasRotation = Math.abs(wf.B) > 1e-12 || Math.abs(wf.D) > 1e-12;

  // Priority 1: Explicit .prj sidecar WKT
  if (prjText && prjText.trim()) {
    const prjDetected = detectProjectionFromPrj(prjText);
    if (prjDetected) {
      const geo = rawCorners.map(([x, y]) => transformRawPoint(x, y, prjDetected)) as [
        LonLat,
        LonLat,
        LonLat,
        LonLat,
      ];
      if (isValidGeoCorners(geo)) {
        return {
          corners: geo,
          bbox: cornersToBBox(geo),
          crs: prjDetected.crs,
          hasRotation,
          georeferenced: true,
        };
      }
    }
  }

  // Priority 2: Coordinates are directly geographic degrees (WGS84 / NAD83)
  const rawAsLonLat = rawCorners as [LonLat, LonLat, LonLat, LonLat];
  if (
    isValidGeoCorners(rawAsLonLat) &&
    Math.abs(wf.A) < 5 &&
    Math.abs(wf.E) < 5
  ) {
    return {
      corners: rawAsLonLat,
      bbox: cornersToBBox(rawAsLonLat),
      crs: 'EPSG:4326',
      hasRotation,
      georeferenced: true,
    };
  }

  // Priority 3: Active Project CRS (if projected)
  const projCrs = parseProjectCrs(projectCrs);
  if (projCrs && projCrs.mode !== 'geo') {
    const candidate = rawCorners.map(([x, y]) => transformRawPoint(x, y, projCrs)) as [
      LonLat,
      LonLat,
      LonLat,
      LonLat,
    ];
    if (isValidGeoCorners(candidate)) {
      const bb = cornersToBBox(candidate);
      if (bb.maxLon - bb.minLon > 1e-6 && bb.maxLon - bb.minLon < 40 && bb.maxLat - bb.minLat < 40) {
        return {
          corners: candidate,
          bbox: bb,
          crs: projCrs.crs,
          hasRotation,
          georeferenced: true,
        };
      }
    }
  }

  // Priority 4: Heuristic Web Mercator (EPSG:3857) when coordinates are in [-20,037,509 .. +20,037,509]
  const looksWebMercator = rawCorners.every(
    ([x, y]) => Math.abs(x) <= 20037509 && Math.abs(y) <= 20037509
  ) && rawCorners.some(([x, y]) => Math.abs(x) > 1000000 || Math.abs(y) > 1000000);

  if (looksWebMercator) {
    const mercProj: DetectedPrj = { crs: 'EPSG:3857', mode: 'mercator', unitToMeters: 1.0 };
    const candidate = rawCorners.map(([x, y]) => transformRawPoint(x, y, mercProj)) as [
      LonLat,
      LonLat,
      LonLat,
      LonLat,
    ];
    if (isValidGeoCorners(candidate)) {
      return {
        corners: candidate,
        bbox: cornersToBBox(candidate),
        crs: 'EPSG:3857',
        hasRotation,
        georeferenced: true,
      };
    }
  }

  // Priority 5: Heuristic UTM using map center's zone if Easting ~ [100k..900k] and Northing ~ [0..10M]
  const looksUTM = rawCorners.every(
    ([x, y]) => x >= 100000 && x <= 900000 && y >= 0 && y <= 10000000
  );
  if (looksUTM) {
    const centerLon = (fallbackBBox.minLon + fallbackBBox.maxLon) / 2;
    const centerLat = (fallbackBBox.minLat + fallbackBBox.maxLat) / 2;
    const zone = Math.max(1, Math.min(60, Math.floor((centerLon + 180) / 6) + 1));
    const northern = centerLat >= 0;
    const utmProj: DetectedPrj = {
      crs: northern ? `EPSG:${32600 + zone}` : `EPSG:${32700 + zone}`,
      mode: 'utm',
      utmZone: zone,
      utmNorth: northern,
      unitToMeters: 1.0,
    };
    const candidate = rawCorners.map(([x, y]) => transformRawPoint(x, y, utmProj)) as [
      LonLat,
      LonLat,
      LonLat,
      LonLat,
    ];
    if (isValidGeoCorners(candidate)) {
      return {
        corners: candidate,
        bbox: cornersToBBox(candidate),
        crs: utmProj.crs,
        hasRotation,
        georeferenced: true,
      };
    }
  }

  // Fallback: Unrecognized local projection — place proportionally in current view
  return buildUnreferencedFootprint(width, height, fallbackBBox);
}

function buildUnreferencedFootprint(
  width: number,
  height: number,
  fallbackBBox: BBox
): {
  corners: [LonLat, LonLat, LonLat, LonLat];
  bbox: BBox;
  crs: string;
  hasRotation: boolean;
  georeferenced: boolean;
} {
  const aspect = width / Math.max(1, height);
  const centerLon = (fallbackBBox.minLon + fallbackBBox.maxLon) / 2;
  const centerLat = (fallbackBBox.minLat + fallbackBBox.maxLat) / 2;
  const spanLat = Math.max(0.002, (fallbackBBox.maxLat - fallbackBBox.minLat) * 0.65);
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
  const spanLon = (spanLat * aspect) / cosLat;

  const bbox: BBox = {
    minLon: centerLon - spanLon / 2,
    maxLon: centerLon + spanLon / 2,
    minLat: centerLat - spanLat / 2,
    maxLat: centerLat + spanLat / 2,
  };
  return {
    corners: [
      [bbox.minLon, bbox.maxLat],
      [bbox.maxLon, bbox.maxLat],
      [bbox.maxLon, bbox.minLat],
      [bbox.minLon, bbox.minLat],
    ],
    bbox,
    crs: 'EPSG:4326',
    hasRotation: false,
    georeferenced: false,
  };
}

function decodeImageFile(file: File): Promise<{ image: HTMLImageElement; imageUrl: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const imageUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      if (width < 1 || height < 1) {
        URL.revokeObjectURL(imageUrl);
        reject(new Error(`Image "${file.name}" has invalid dimensions.`));
        return;
      }
      resolve({ image: img, imageUrl, width, height });
    };
    img.onerror = () => {
      URL.revokeObjectURL(imageUrl);
      reject(new Error(`Could not decode image "${file.name}". Ensure it is a valid JPG or PNG file.`));
    };
    img.src = imageUrl;
  });
}

/**
 * Load a local .jpg/.jpeg/.png file with an optional paired ESRI world file (.jgw/.jpgw/.pgw/.wld)
 * and optional .prj file into a first-class Georeferenced Raster GISLayer.
 */
export async function loadGeoreferencedImageLayer(
  imageFile: File,
  worldFileText: string | null,
  worldFileName: string | null,
  prjText: string | null,
  projectCrs: string,
  fallbackBBox: BBox
): Promise<GISLayer> {
  const { image, imageUrl, width, height } = await decodeImageFile(imageFile);
  const ext = (imageFile.name.split('.').pop() || 'JPG').toUpperCase();
  const baseName = imageFile.name.replace(/\.[^.]+$/, '');

  let wf: WorldFileParams | undefined;
  let footprint: ReturnType<typeof computeWorldFileFootprint>;

  if (worldFileText && worldFileName) {
    try {
      wf = parseWorldFileText(worldFileText, worldFileName);
      footprint = computeWorldFileFootprint(width, height, wf, projectCrs, fallbackBBox, prjText);
    } catch (err) {
      URL.revokeObjectURL(imageUrl);
      throw err;
    }
  } else {
    footprint = buildUnreferencedFootprint(width, height, fallbackBBox);
  }

  const wfExt = worldFileName ? (worldFileName.split('.').pop() || 'JGW').toUpperCase() : null;
  const formatLabel = wfExt ? `${ext} + ${wfExt}` : `${ext} (Unreferenced)`;

  const imgData: GeoreferencedImageData = {
    imageUrl,
    image,
    width,
    height,
    bbox: footprint.bbox,
    corners: footprint.corners,
    hasRotation: footprint.hasRotation,
    worldFile: wf,
    georeferenced: footprint.georeferenced,
    sourceFileName: imageFile.name,
  };

  return {
    id: `geoimg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: baseName,
    kind: 'raster',
    group: 'Imported Rasters',
    visible: true,
    opacity: 1,
    blendMode: 'source-over',
    crs: footprint.crs,
    format: formatLabel,
    bounds: footprint.bbox,
    georeferencedImage: imgData,
    metadata: {
      Dimensions: `${width.toLocaleString()} × ${height.toLocaleString()} px`,
      'World File': wf ? `${wf.fileName}${footprint.hasRotation ? ' (rotated)' : ''}` : 'None (import matching .jgw to georeference)',
      Georeferenced: footprint.georeferenced ? `Yes (${footprint.crs})` : 'No (placed in view)',
      Source: imageFile.name,
    },
  };
}

/**
 * Apply a newly imported .jgw / .pgw / .wld world file (and optional .prj) to an existing
 * georeferencedImage GISLayer in-place.
 */
export function applyWorldFileToImageLayer(
  layer: GISLayer,
  worldFileText: string,
  worldFileName: string,
  prjText: string | null,
  projectCrs: string,
  fallbackBBox: BBox
): GISLayer {
  const existing = layer.georeferencedImage;
  if (!existing) return layer;

  const wf = parseWorldFileText(worldFileText, worldFileName);
  const footprint = computeWorldFileFootprint(
    existing.width,
    existing.height,
    wf,
    projectCrs,
    fallbackBBox,
    prjText
  );

  const imgExt = (existing.sourceFileName.split('.').pop() || 'JPG').toUpperCase();
  const wfExt = (worldFileName.split('.').pop() || 'JGW').toUpperCase();

  return {
    ...layer,
    crs: footprint.crs,
    format: `${imgExt} + ${wfExt}`,
    bounds: footprint.bbox,
    georeferencedImage: {
      ...existing,
      bbox: footprint.bbox,
      corners: footprint.corners,
      hasRotation: footprint.hasRotation,
      worldFile: wf,
      georeferenced: footprint.georeferenced,
    },
    metadata: {
      ...(layer.metadata ?? {}),
      'World File': `${wf.fileName}${footprint.hasRotation ? ' (rotated)' : ''}`,
      Georeferenced: footprint.georeferenced ? `Yes (${footprint.crs})` : 'Local fallback',
    },
  };
}
