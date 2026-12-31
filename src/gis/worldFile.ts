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

import type { BBox, CRSDefinition, GeoreferencedImageData, GISLayer, LonLat } from './types';
import { projectToWGS84, resolveProj4Def } from './projectionEngine';

export interface WorldFileParams {
  A: number; // pixel size in X direction
  D: number; // rotation about Y axis
  B: number; // rotation about X axis
  E: number; // pixel size in Y direction (usually negative)
  C: number; // X coordinate of center of upper-left pixel
  F: number; // Y coordinate of center of upper-left pixel
  fileName: string;
}

/** Parse a standard 6-line ESRI World File (.jgw, .jpgw, .pgw, .tfw, .tifw, .wld) */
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

/** Detect whether 4 WGS84 corners have meaningful rotation/meridian convergence relative to geographic axes */
export function cornersHaveSkew(corners: [LonLat, LonLat, LonLat, LonLat]): boolean {
  const [tl, tr, , bl] = corners;
  const widthDeg = Math.hypot(tr[0] - tl[0], tr[1] - tl[1]);
  const heightDeg = Math.hypot(bl[0] - tl[0], bl[1] - tl[1]);
  if (widthDeg < 1e-12 || heightDeg < 1e-12) return false;
  return (
    Math.abs(tr[1] - tl[1]) / widthDeg > 0.0005 ||
    Math.abs(bl[0] - tl[0]) / heightDeg > 0.0005
  );
}

function projectRawCorners(
  rawCorners: [[number, number], [number, number], [number, number], [number, number]],
  defOrCode: string,
  customCrsList?: CRSDefinition[]
): [LonLat, LonLat, LonLat, LonLat] | null {
  const out: LonLat[] = [];
  for (const pt of rawCorners) {
    const ll = projectToWGS84(pt, defOrCode, customCrsList);
    if (!ll) return null;
    out.push(ll);
  }
  const tuple = out as [LonLat, LonLat, LonLat, LonLat];
  return isValidGeoCorners(tuple) ? tuple : null;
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
  prjText?: string | null,
  customCrsList?: CRSDefinition[]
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

  const affineSkewed = Math.abs(wf.B) > 1e-12 || Math.abs(wf.D) > 1e-12;

  // Priority 1: Explicit .prj sidecar WKT via proj4
  if (prjText && prjText.trim()) {
    const prjResolved = resolveProj4Def(prjText, customCrsList);
    if (prjResolved) {
      const geo = projectRawCorners(rawCorners, prjResolved.def, customCrsList);
      if (geo) {
        return {
          corners: geo,
          bbox: cornersToBBox(geo),
          crs: prjResolved.code,
          hasRotation: affineSkewed || cornersHaveSkew(geo),
          georeferenced: true,
        };
      }
    }
  }

  // Priority 2: Coordinates are directly geographic degrees (WGS84 / NAD83)
  const rawAsLonLat = rawCorners as [LonLat, LonLat, LonLat, LonLat];
  if (isValidGeoCorners(rawAsLonLat) && Math.abs(wf.A) < 5 && Math.abs(wf.E) < 5) {
    return {
      corners: rawAsLonLat,
      bbox: cornersToBBox(rawAsLonLat),
      crs: 'EPSG:4326',
      hasRotation: affineSkewed || cornersHaveSkew(rawAsLonLat),
      georeferenced: true,
    };
  }

  // Priority 3: Active Project CRS (exact proj4 — supports State Plane, UTM, Web Mercator, Albers, Custom)
  const projResolved = resolveProj4Def(projectCrs, customCrsList);
  if (projResolved && projResolved.units !== 'degrees') {
    const candidate = projectRawCorners(rawCorners, projResolved.def, customCrsList);
    if (candidate) {
      const bb = cornersToBBox(candidate);
      if (
        bb.maxLon - bb.minLon > 1e-7 &&
        bb.maxLon - bb.minLon < 40 &&
        bb.maxLat - bb.minLat > 1e-7 &&
        bb.maxLat - bb.minLat < 40
      ) {
        return {
          corners: candidate,
          bbox: bb,
          crs: projResolved.code,
          hasRotation: affineSkewed || cornersHaveSkew(candidate),
          georeferenced: true,
        };
      }
    }
  }

  // Priority 4: Heuristic UTM using map center's zone if Easting ~ [100k..900k] and Northing ~ [0..10M]
  const looksUTM = rawCorners.every(
    ([x, y]) => x >= 100000 && x <= 900000 && y >= 0 && y <= 10000000
  );
  if (looksUTM) {
    const centerLon = (fallbackBBox.minLon + fallbackBBox.maxLon) / 2;
    const centerLat = (fallbackBBox.minLat + fallbackBBox.maxLat) / 2;
    const zone = Math.max(1, Math.min(60, Math.floor((centerLon + 180) / 6) + 1));
    const northern = centerLat >= 0;
    const utmCode = northern ? `EPSG:${32600 + zone}` : `EPSG:${32700 + zone}`;
    const candidate = projectRawCorners(rawCorners, utmCode, customCrsList);
    if (candidate) {
      return {
        corners: candidate,
        bbox: cornersToBBox(candidate),
        crs: utmCode,
        hasRotation: affineSkewed || cornersHaveSkew(candidate),
        georeferenced: true,
      };
    }
  }

  // Priority 5: Heuristic Web Mercator (EPSG:3857) ONLY if resulting WGS84 center is in the same hemisphere as project view
  const looksWebMercator =
    rawCorners.every(([x, y]) => Math.abs(x) <= 20037509 && Math.abs(y) <= 20037509) &&
    rawCorners.some(([x, y]) => Math.abs(x) > 1000000 || Math.abs(y) > 1000000);

  if (looksWebMercator) {
    const candidate = projectRawCorners(rawCorners, 'EPSG:3857', customCrsList);
    if (candidate) {
      const bb = cornersToBBox(candidate);
      const viewLon = (fallbackBBox.minLon + fallbackBBox.maxLon) / 2;
      const candLon = (bb.minLon + bb.maxLon) / 2;
      // Guard against mistaking positive US State Plane Eastings (~10M ft) for positive Eastern Hemisphere Web Mercator!
      if (Math.abs(candLon - viewLon) < 45) {
        return {
          corners: candidate,
          bbox: bb,
          crs: 'EPSG:3857',
          hasRotation: affineSkewed || cornersHaveSkew(candidate),
          georeferenced: true,
        };
      }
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
  fallbackBBox: BBox,
  customCrsList?: CRSDefinition[]
): Promise<GISLayer> {
  const { image, imageUrl, width, height } = await decodeImageFile(imageFile);
  const ext = (imageFile.name.split('.').pop() || 'JPG').toUpperCase();
  const baseName = imageFile.name.replace(/\.[^.]+$/, '');

  let wf: WorldFileParams | undefined;
  let footprint: ReturnType<typeof computeWorldFileFootprint>;

  if (worldFileText && worldFileName) {
    try {
      wf = parseWorldFileText(worldFileText, worldFileName);
      footprint = computeWorldFileFootprint(
        width,
        height,
        wf,
        projectCrs,
        fallbackBBox,
        prjText,
        customCrsList
      );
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
  fallbackBBox: BBox,
  customCrsList?: CRSDefinition[]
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
    prjText,
    customCrsList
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
