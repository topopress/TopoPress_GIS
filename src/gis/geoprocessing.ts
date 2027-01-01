/**
 * Geospatial Processing & Vector Geometry Engine
 * Pure TypeScript algorithms + Pluggable Adapter Registry for GDAL/OGR, PROJ, Turf, MBTiles.
 */
import type { BBox, GeoFeature, GeospatialEngineAdapter, LonLat, UnitsSystem } from './types';

export const FT_PER_M = 3.280839895013123;
export const SQM_PER_ACRE = 4046.8564224;
export const SQM_PER_HECTARE = 10000;

/** Build an elevation attribute key/value matching the active project unit system */
export function elevationAttributeForUnits(
  elevM: number,
  units: UnitsSystem
): { key: 'elevation_ft' | 'elevation_m'; value: number; unitLabel: 'ft' | 'm' } {
  if (units === 'imperial') {
    return {
      key: 'elevation_ft',
      value: Number((elevM * FT_PER_M).toFixed(2)),
      unitLabel: 'ft',
    };
  }
  return {
    key: 'elevation_m',
    value: Number(elevM.toFixed(2)),
    unitLabel: 'm',
  };
}

/** Build a linear distance/length/perimeter/buffer attribute key/value matching the active project units */
export function distanceAttributeForUnits(
  distM: number,
  units: UnitsSystem,
  prefix: 'length' | 'distance' | 'perimeter' | 'buffer' | 'width' | 'height' = 'length'
): { key: string; value: number; unitLabel: 'ft' | 'm' } {
  if (units === 'imperial') {
    return {
      key: `${prefix}_ft`,
      value: Number((distM * FT_PER_M).toFixed(1)),
      unitLabel: 'ft',
    };
  }
  return {
    key: `${prefix}_m`,
    value: Number(distM.toFixed(1)),
    unitLabel: 'm',
  };
}

/** Build a polygon area attribute key/value matching the active project units */
export function areaAttributeForUnits(
  areaSqM: number,
  units: UnitsSystem
): { key: 'area_acres' | 'area_ha'; value: number; unitLabel: 'ac' | 'ha' } {
  if (units === 'imperial') {
    return {
      key: 'area_acres',
      value: Number((areaSqM / SQM_PER_ACRE).toFixed(2)),
      unitLabel: 'ac',
    };
  }
  return {
    key: 'area_ha',
    value: Number((areaSqM / SQM_PER_HECTARE).toFixed(3)),
    unitLabel: 'ha',
  };
}

export const ENGINE_ADAPTERS: GeospatialEngineAdapter[] = [
  {
    id: 'topopress-vector-core',
    name: 'TopoPress Vector Geometry Kernel',
    capabilities: ['Buffer', 'Simplify (Douglas-Peucker)', 'Split', 'Merge', 'Dissolve', 'Clip', 'Snap'],
    mode: 'built-in-js',
    status: 'Active',
  },
  {
    id: 'gdal-ogr-wasm',
    name: 'GDAL / OGR Processing Bridge',
    capabilities: ['GeoTIFF', 'COG', 'Shapefile', 'GeoPackage', 'ASCII DEM', 'Warp/Reproject'],
    mode: 'wasm-ready',
    status: 'Adapter Ready',
  },
  {
    id: 'proj-crs-engine',
    name: 'PROJ Coordinate Engine',
    capabilities: ['EPSG:4326', 'EPSG:3857', 'NAD83', 'UTM', 'State Plane', 'Custom WKT/PROJ'],
    mode: 'built-in-js',
    status: 'Active',
  },
  {
    id: 'mbtiles-tile-packer',
    name: 'MBTiles & Offline Tile Cache Adapter',
    capabilities: ['XYZ Cache', 'MBTiles Manifest', 'Offline Verification', 'Fallback Shaders'],
    mode: 'wasm-ready',
    status: 'Active',
  },
];

const EARTH_RADIUS_M = 6371008.8;

export function haversineDistanceM(a: LonLat, b: LonLat): number {
  const dLat = ((b[1] - a[1]) * Math.PI) / 180;
  const dLon = ((b[0] - a[0]) * Math.PI) / 180;
  const lat1 = (a[1] * Math.PI) / 180;
  const lat2 = (b[1] * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function polylineLengthM(coords: LonLat[]): number {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += haversineDistanceM(coords[i - 1], coords[i]);
  }
  return total;
}

/** Planar geodesic polygon area in square meters using local equirectangular scaling */
export function polygonAreaSqM(ring: LonLat[]): number {
  if (ring.length < 3) return 0;
  const meanLat = ring.reduce((acc, p) => acc + p[1], 0) / ring.length;
  const kx = 111320 * Math.cos((meanLat * Math.PI) / 180);
  const ky = 110975;
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    area += x1 * kx * (y2 * ky) - x2 * kx * (y1 * ky);
  }
  return Math.abs(area) / 2;
}

export function formatDistance(meters: number, units: 'metric' | 'imperial'): string {
  if (units === 'imperial') {
    const feet = meters * 3.28084;
    if (feet >= 5280) return `${(feet / 5280).toFixed(2)} mi`;
    return `${feet.toFixed(1)} ft`;
  }
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  return `${meters.toFixed(1)} m`;
}

export function formatArea(sqMeters: number, units: 'metric' | 'imperial'): string {
  if (units === 'imperial') {
    const acres = sqMeters / 4046.8564224;
    if (acres >= 640) return `${(acres / 640).toFixed(2)} sq mi`;
    return `${acres.toFixed(2)} ac`;
  }
  const hectares = sqMeters / 10000;
  if (hectares >= 100) return `${(sqMeters / 1e6).toFixed(2)} km²`;
  if (hectares >= 1) return `${hectares.toFixed(2)} ha`;
  return `${sqMeters.toFixed(0)} m²`;
}

/** Compute bounding box for a feature collection */
export function computeFeaturesBBox(features: GeoFeature[]): BBox | null {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;

  const visit = (pt: LonLat) => {
    if (pt[0] < minLon) minLon = pt[0];
    if (pt[0] > maxLon) maxLon = pt[0];
    if (pt[1] < minLat) minLat = pt[1];
    if (pt[1] > maxLat) maxLat = pt[1];
  };

  for (const f of features) {
    if (f.geometry.type === 'Point') {
      visit(f.geometry.coordinates as LonLat);
    } else if (f.geometry.type === 'LineString') {
      (f.geometry.coordinates as LonLat[]).forEach(visit);
    } else if (f.geometry.type === 'Polygon') {
      (f.geometry.coordinates as LonLat[][]).forEach((ring) => ring.forEach(visit));
    }
  }

  if (!Number.isFinite(minLon)) return null;
  return { minLon, minLat, maxLon, maxLat };
}

/** Douglas-Peucker LineString/Polygon simplification */
function perpDist(p: LonLat, a: LonLat, b: LonLat): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export function douglasPeucker(pts: LonLat[], tolDeg: number): LonLat[] {
  if (pts.length <= 2) return pts;
  let maxD = 0;
  let idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpDist(pts[i], pts[0], pts[pts.length - 1]);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD > tolDeg) {
    const left = douglasPeucker(pts.slice(0, idx + 1), tolDeg);
    const right = douglasPeucker(pts.slice(idx), tolDeg);
    return [...left.slice(0, -1), ...right];
  }
  return [pts[0], pts[pts.length - 1]];
}

export function simplifyFeature(feature: GeoFeature, toleranceMeters = 35): GeoFeature {
  const tolDeg = toleranceMeters / 100000;
  if (feature.geometry.type === 'LineString') {
    const simplified = douglasPeucker(feature.geometry.coordinates as LonLat[], tolDeg);
    return {
      ...feature,
      geometry: { type: 'LineString', coordinates: simplified },
    };
  }
  if (feature.geometry.type === 'Polygon') {
    const rings = (feature.geometry.coordinates as LonLat[][]).map((ring) => {
      const s = douglasPeucker(ring, tolDeg);
      return s.length >= 4 ? s : ring;
    });
    return {
      ...feature,
      geometry: { type: 'Polygon', coordinates: rings },
    };
  }
  return feature;
}

/** Generate circular/offset polygon buffer around a Point, LineString, or Polygon */
export function bufferFeature(
  feature: GeoFeature,
  radiusMeters: number,
  units: UnitsSystem = 'metric'
): GeoFeature {
  const radiusLat = radiusMeters / 110975;

  const getLonScale = (lat: number) => radiusMeters / (111320 * Math.cos((lat * Math.PI) / 180));
  const bufAttr = distanceAttributeForUnits(radiusMeters, units, 'buffer');

  if (feature.geometry.type === 'Point') {
    const [lon, lat] = feature.geometry.coordinates as LonLat;
    const rx = getLonScale(lat);
    const ring: LonLat[] = [];
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      ring.push([lon + Math.cos(a) * rx, lat + Math.sin(a) * radiusLat]);
    }
    const areaAttr = areaAttributeForUnits(polygonAreaSqM(ring), units);
    return {
      id: `${feature.id}-buf`,
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: {
        ...feature.properties,
        [bufAttr.key]: bufAttr.value,
        [areaAttr.key]: areaAttr.value,
        source_id: feature.id,
      },
    };
  }

  if (feature.geometry.type === 'LineString') {
    const pts = feature.geometry.coordinates as LonLat[];
    const leftSide: LonLat[] = [];
    const rightSide: LonLat[] = [];
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      const dx = next[0] - prev[0];
      const dy = next[1] - prev[1];
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const rx = getLonScale(pts[i][1]);
      leftSide.push([pts[i][0] + nx * rx, pts[i][1] + ny * radiusLat]);
      rightSide.unshift([pts[i][0] - nx * rx, pts[i][1] - ny * radiusLat]);
    }
    const ring = [...leftSide, ...rightSide, leftSide[0]];
    const areaAttr = areaAttributeForUnits(polygonAreaSqM(ring), units);
    return {
      id: `${feature.id}-buf`,
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: {
        ...feature.properties,
        [bufAttr.key]: bufAttr.value,
        [areaAttr.key]: areaAttr.value,
        source_id: feature.id,
      },
    };
  }

  // Polygon outward offset from centroid
  const ring = (feature.geometry.coordinates as LonLat[][])[0];
  const cx = ring.reduce((a, p) => a + p[0], 0) / ring.length;
  const cy = ring.reduce((a, p) => a + p[1], 0) / ring.length;
  const rx = getLonScale(cy);
  const expanded: LonLat[] = ring.map(([x, y]) => {
    const dx = x - cx;
    const dy = y - cy;
    const len = Math.hypot(dx, dy) || 1;
    return [x + (dx / len) * rx, y + (dy / len) * radiusLat];
  });
  const areaAttr = areaAttributeForUnits(polygonAreaSqM(expanded), units);
  return {
    id: `${feature.id}-buf`,
    geometry: { type: 'Polygon', coordinates: [expanded] },
    properties: {
      ...feature.properties,
      [bufAttr.key]: bufAttr.value,
      [areaAttr.key]: areaAttr.value,
      source_id: feature.id,
    },
  };
}

/** Clip features to a bounding box */
export function clipFeaturesToBBox(features: GeoFeature[], bbox: BBox): GeoFeature[] {
  const clampPt = ([lon, lat]: LonLat): LonLat => [
    Math.max(bbox.minLon, Math.min(bbox.maxLon, lon)),
    Math.max(bbox.minLat, Math.min(bbox.maxLat, lat)),
  ];
  const inside = ([lon, lat]: LonLat) =>
    lon >= bbox.minLon && lon <= bbox.maxLon && lat >= bbox.minLat && lat <= bbox.maxLat;

  const out: GeoFeature[] = [];
  for (const f of features) {
    if (f.geometry.type === 'Point') {
      if (inside(f.geometry.coordinates as LonLat)) out.push(f);
    } else if (f.geometry.type === 'LineString') {
      const pts = f.geometry.coordinates as LonLat[];
      if (pts.some(inside)) {
        out.push({
          ...f,
          id: `${f.id}-clip`,
          geometry: { type: 'LineString', coordinates: pts.map(clampPt) },
        });
      }
    } else if (f.geometry.type === 'Polygon') {
      const ring = (f.geometry.coordinates as LonLat[][])[0];
      if (ring.some(inside)) {
        out.push({
          ...f,
          id: `${f.id}-clip`,
          geometry: { type: 'Polygon', coordinates: [ring.map(clampPt)] },
        });
      }
    }
  }
  return out;
}

/** Dissolve polygon features by an attribute field (computes convex hull per group) */
function convexHull(points: LonLat[]): LonLat[] {
  if (points.length <= 3) return points;
  const sorted = [...points].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross = (o: LonLat, a: LonLat, b: LonLat) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: LonLat[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: LonLat[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  const hull = [...lower, ...upper];
  if (hull.length > 0) hull.push(hull[0]);
  return hull;
}

export function dissolveFeatures(
  features: GeoFeature[],
  groupField?: string,
  units: UnitsSystem = 'metric'
): GeoFeature[] {
  const groups = new Map<string, GeoFeature[]>();
  for (const f of features) {
    const key = groupField ? String(f.properties[groupField] ?? 'Ungrouped') : 'Dissolved';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(f);
  }

  const dissolved: GeoFeature[] = [];
  let idx = 1;
  for (const [key, list] of groups.entries()) {
    const allPts: LonLat[] = [];
    for (const f of list) {
      if (f.geometry.type === 'Polygon') {
        (f.geometry.coordinates as LonLat[][])[0].forEach((p) => allPts.push(p));
      } else if (f.geometry.type === 'LineString') {
        (f.geometry.coordinates as LonLat[]).forEach((p) => allPts.push(p));
      } else {
        allPts.push(f.geometry.coordinates as LonLat);
      }
    }
    const hull = convexHull(allPts);
    if (hull.length >= 4) {
      const areaAttr = areaAttributeForUnits(polygonAreaSqM(hull), units);
      const perimAttr = distanceAttributeForUnits(polylineLengthM(hull), units, 'perimeter');
      dissolved.push({
        id: `dissolve-${idx++}`,
        geometry: { type: 'Polygon', coordinates: [hull] },
        properties: {
          group: key,
          source_count: list.length,
          [areaAttr.key]: areaAttr.value,
          [perimAttr.key]: perimAttr.value,
        },
      });
    }
  }
  return dissolved;
}

/** Merge multiple selected features into one unified feature */
export function mergeFeatures(
  features: GeoFeature[],
  units: UnitsSystem = 'metric'
): GeoFeature | null {
  if (features.length < 2) return null;
  const first = features[0];
  if (first.geometry.type === 'LineString') {
    const mergedCoords: LonLat[] = [];
    features.forEach((f) => {
      if (f.geometry.type === 'LineString') {
        mergedCoords.push(...(f.geometry.coordinates as LonLat[]));
      }
    });
    const lenAttr = distanceAttributeForUnits(polylineLengthM(mergedCoords), units, 'length');
    const nextProps = { ...first.properties };
    delete nextProps.length_m;
    delete nextProps.length_ft;
    return {
      id: `merged-${Date.now()}`,
      geometry: { type: 'LineString', coordinates: mergedCoords },
      properties: {
        ...nextProps,
        name: `${String(first.properties.name ?? 'Line')} (Merged ${features.length})`,
        [lenAttr.key]: lenAttr.value,
      },
    };
  }
  if (first.geometry.type === 'Polygon') {
    const pts: LonLat[] = [];
    features.forEach((f) => {
      if (f.geometry.type === 'Polygon') {
        pts.push(...(f.geometry.coordinates as LonLat[][])[0]);
      }
    });
    const hull = convexHull(pts);
    const areaAttr = areaAttributeForUnits(polygonAreaSqM(hull), units);
    const perimAttr = distanceAttributeForUnits(polylineLengthM(hull), units, 'perimeter');
    const nextProps = { ...first.properties };
    delete nextProps.area_acres;
    delete nextProps.area_ha;
    delete nextProps.acreage;
    delete nextProps.perimeter_m;
    delete nextProps.perimeter_ft;
    return {
      id: `merged-${Date.now()}`,
      geometry: { type: 'Polygon', coordinates: [hull] },
      properties: {
        ...nextProps,
        name: `${String(first.properties.name ?? 'Polygon')} (Merged ${features.length})`,
        [areaAttr.key]: areaAttr.value,
        [perimAttr.key]: perimAttr.value,
      },
    };
  }
  return null;
}

/** Split a LineString at its nearest vertex to clickPt */
export function splitLineFeatureAtPoint(
  feature: GeoFeature,
  clickPt: LonLat,
  units: UnitsSystem = 'metric'
): [GeoFeature, GeoFeature] | null {
  if (feature.geometry.type !== 'LineString') return null;
  const coords = feature.geometry.coordinates as LonLat[];
  if (coords.length < 3) return null;

  let bestIdx = 1;
  let bestDist = Infinity;
  for (let i = 1; i < coords.length - 1; i++) {
    const d = Math.hypot(coords[i][0] - clickPt[0], coords[i][1] - clickPt[1]);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }

  const coordsA = coords.slice(0, bestIdx + 1);
  const coordsB = coords.slice(bestIdx);
  const lenA = distanceAttributeForUnits(polylineLengthM(coordsA), units, 'length');
  const lenB = distanceAttributeForUnits(polylineLengthM(coordsB), units, 'length');

  const baseProps = { ...feature.properties };
  delete baseProps.length_m;
  delete baseProps.length_ft;

  const partA: GeoFeature = {
    id: `${feature.id}-A`,
    geometry: { type: 'LineString', coordinates: coordsA },
    properties: { ...baseProps, segment: 'Part A', [lenA.key]: lenA.value },
  };
  const partB: GeoFeature = {
    id: `${feature.id}-B`,
    geometry: { type: 'LineString', coordinates: coordsB },
    properties: { ...baseProps, segment: 'Part B', [lenB.key]: lenB.value },
  };
  return [partA, partB];
}
