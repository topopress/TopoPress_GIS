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

export type BufferDirection = 'outside' | 'inside';
export type BufferCornerJoin = 'miter' | 'bevel' | 'round';

export interface BufferOptions {
  distanceMeters: number;
  direction?: BufferDirection;
  cornerJoin?: BufferCornerJoin;
  miterLimit?: number;
  units?: UnitsSystem;
}

interface Vec2 {
  x: number;
  y: number;
}

interface OffsetEdge {
  /** Original corner vertex at start of edge */
  p: Vec2;
  /** Unit tangent along edge */
  u: Vec2;
  /** Unit outward normal (for CCW ring) */
  n: Vec2;
  /** Point on shifted infinite offset line */
  a: Vec2;
}

function getLocalMetricProjection(originLon: number, originLat: number) {
  const latRad = (originLat * Math.PI) / 180;
  // WGS84 ellipsoidal meters-per-degree at originLat
  const kx =
    111412.84 * Math.cos(latRad) -
    93.5 * Math.cos(3 * latRad) +
    0.118 * Math.cos(5 * latRad);
  const ky =
    111132.92 -
    559.82 * Math.cos(2 * latRad) +
    1.175 * Math.cos(4 * latRad) -
    0.0023 * Math.cos(6 * latRad);
  const safeKx = Math.max(1e-3, Math.abs(kx));
  return {
    toLocal: ([lon, lat]: LonLat): Vec2 => ({
      x: (lon - originLon) * safeKx,
      y: (lat - originLat) * ky,
    }),
    toLonLat: ({ x, y }: Vec2): LonLat => [originLon + x / safeKx, originLat + y / ky],
  };
}

function signedArea2D(pts: Vec2[]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

function cross2D(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x;
}

function dot2D(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

function intersectOffsetLines(prev: OffsetEdge, curr: OffsetEdge, signedDist: number): Vec2 {
  const denom = cross2D(prev.u, curr.u);
  if (Math.abs(denom) < 1e-7) {
    // Nearly collinear edges: direct normal offset from the shared vertex
    return {
      x: curr.p.x + curr.n.x * signedDist,
      y: curr.p.y + curr.n.y * signedDist,
    };
  }
  const dx = curr.a.x - prev.a.x;
  const dy = curr.a.y - prev.a.y;
  const t = (dx * curr.u.y - dy * curr.u.x) / denom;
  return {
    x: prev.a.x + t * prev.u.x,
    y: prev.a.y + t * prev.u.y,
  };
}

function segmentIntersection2D(
  a1: Vec2,
  a2: Vec2,
  b1: Vec2,
  b2: Vec2
): { pt: Vec2; t: number; u: number } | null {
  const r = { x: a2.x - a1.x, y: a2.y - a1.y };
  const s = { x: b2.x - b1.x, y: b2.y - b1.y };
  const denom = cross2D(r, s);
  if (Math.abs(denom) < 1e-9) return null;
  const qp = { x: b1.x - a1.x, y: b1.y - a1.y };
  const t = cross2D(qp, s) / denom;
  const u = cross2D(qp, r) / denom;
  const eps = 1e-5;
  if (t > eps && t < 1 - eps && u > eps && u < 1 - eps) {
    return {
      pt: { x: a1.x + t * r.x, y: a1.y + t * r.y },
      t,
      u,
    };
  }
  return null;
}

/** Trim self-intersecting negative-area bow-tie loops created during large offsets */
function untanglePolygonLoops(pts: Vec2[], depth = 0): Vec2[] | null {
  if (pts.length < 3) return null;
  if (depth > 16) return signedArea2D(pts) > 1e-4 ? pts : null;

  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b1 = pts[j];
      const b2 = pts[(j + 1) % n];
      const hit = segmentIntersection2D(a1, a2, b1, b2);
      if (hit) {
        const loop1: Vec2[] = [hit.pt];
        for (let k = i + 1; k <= j; k++) loop1.push(pts[k]);

        const loop2: Vec2[] = [hit.pt];
        for (let k = j + 1; k < n; k++) loop2.push(pts[k]);
        for (let k = 0; k <= i; k++) loop2.push(pts[k]);

        const clean1 = signedArea2D(loop1) > 1e-4 ? untanglePolygonLoops(loop1, depth + 1) : null;
        const clean2 = signedArea2D(loop2) > 1e-4 ? untanglePolygonLoops(loop2, depth + 1) : null;
        if (clean1 && clean2) {
          return signedArea2D(clean1) >= signedArea2D(clean2) ? clean1 : clean2;
        }
        return clean1 ?? clean2;
      }
    }
  }
  return signedArea2D(pts) > 1e-4 ? pts : null;
}

/**
 * Exact parallel-edge polygon ring offset in local metric coordinates.
 * Every edge is shifted perpendicularly by exact `signedDist` (+ outward, - inward),
 * and each corner vertex is solved by exact line-line intersection (with optional bevel/round joins).
 */
function offsetPolygonRingLocal(
  rawPts: Vec2[],
  signedDist: number,
  cornerJoin: BufferCornerJoin,
  miterLimit: number
): Vec2[] | null {
  // Remove closing duplicate and consecutive micro-duplicates
  const cleaned: Vec2[] = [];
  for (const pt of rawPts) {
    const prev = cleaned[cleaned.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 1e-5) {
      cleaned.push(pt);
    }
  }
  if (
    cleaned.length > 1 &&
    Math.hypot(
      cleaned[0].x - cleaned[cleaned.length - 1].x,
      cleaned[0].y - cleaned[cleaned.length - 1].y
    ) <= 1e-5
  ) {
    cleaned.pop();
  }
  if (cleaned.length < 3) return null;

  const origArea = signedArea2D(cleaned);
  if (Math.abs(origArea) < 1e-4) return null;

  // Normalize to CCW so outward normal is always (u.y, -u.x)
  const ccw = origArea > 0 ? cleaned : [...cleaned].reverse();

  if (Math.abs(signedDist) < 1e-6) {
    return origArea > 0 ? ccw : [...ccw].reverse();
  }

  // Build shifted offset edges
  let edges: OffsetEdge[] = [];
  for (let i = 0; i < ccw.length; i++) {
    const p1 = ccw[i];
    const p2 = ccw[(i + 1) % ccw.length];
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const u: Vec2 = { x: dx / len, y: dy / len };
    const n: Vec2 = { x: u.y, y: -u.x };
    const a: Vec2 = { x: p1.x + n.x * signedDist, y: p1.y + n.y * signedDist };
    edges.push({ p: p1, u, n, a });
  }
  if (edges.length < 3) return null;

  // Iteratively collapse edges that invert past zero length (critical for exact inward offsets)
  let guard = edges.length + 2;
  let miterVerts: Vec2[] = [];
  while (guard-- > 0 && edges.length >= 3) {
    const m = edges.length;
    miterVerts = new Array<Vec2>(m);
    for (let i = 0; i < m; i++) {
      miterVerts[i] = intersectOffsetLines(edges[(i - 1 + m) % m], edges[i], signedDist);
    }

    let worstIdx = -1;
    let worstForward = 1e-6;
    for (let i = 0; i < m; i++) {
      const v0 = miterVerts[i];
      const v1 = miterVerts[(i + 1) % m];
      const fwd = dot2D({ x: v1.x - v0.x, y: v1.y - v0.y }, edges[i].u);
      if (fwd < worstForward) {
        worstForward = fwd;
        worstIdx = i;
      }
    }

    if (worstIdx === -1) break;
    edges.splice(worstIdx, 1);
  }

  if (edges.length < 3) return null;

  // Recompute final miter vertices for surviving edges
  const m = edges.length;
  miterVerts = new Array<Vec2>(m);
  for (let i = 0; i < m; i++) {
    miterVerts[i] = intersectOffsetLines(edges[(i - 1 + m) % m], edges[i], signedDist);
  }

  // Apply corner join styling on outer turns (inner turns always remain exact line intersections)
  const absDist = Math.abs(signedDist);
  const maxMiterDist = absDist * Math.max(1.5, miterLimit);
  const outPts: Vec2[] = [];

  for (let i = 0; i < m; i++) {
    const prev = edges[(i - 1 + m) % m];
    const curr = edges[i];
    const vMiter = miterVerts[i];
    const turnCross = cross2D(prev.u, curr.u);
    const isOuterTurn = turnCross * signedDist > 1e-7;
    const corner = curr.p;

    const pPrevEnd: Vec2 = {
      x: corner.x + prev.n.x * signedDist,
      y: corner.y + prev.n.y * signedDist,
    };
    const pCurrStart: Vec2 = {
      x: corner.x + curr.n.x * signedDist,
      y: corner.y + curr.n.y * signedDist,
    };

    if (!isOuterTurn) {
      outPts.push(vMiter);
      continue;
    }

    if (cornerJoin === 'round') {
      const a0 = Math.atan2(pPrevEnd.y - corner.y, pPrevEnd.x - corner.x);
      const a1 = Math.atan2(pCurrStart.y - corner.y, pCurrStart.x - corner.x);
      let delta = a1 - a0;
      if (signedDist > 0) {
        if (delta <= 0) delta += Math.PI * 2;
      } else {
        if (delta >= 0) delta -= Math.PI * 2;
      }
      const steps = Math.max(3, Math.ceil(Math.abs(delta) / (Math.PI / 16)));
      for (let s = 0; s <= steps; s++) {
        const ang = a0 + (delta * s) / steps;
        outPts.push({
          x: corner.x + Math.cos(ang) * absDist,
          y: corner.y + Math.sin(ang) * absDist,
        });
      }
    } else if (cornerJoin === 'bevel') {
      outPts.push(pPrevEnd, pCurrStart);
    } else {
      // Exact miter vertex offset (with safety miter limit only for extreme needle spikes)
      const miterLen = Math.hypot(vMiter.x - corner.x, vMiter.y - corner.y);
      if (Number.isFinite(miterLen) && miterLen <= maxMiterDist) {
        outPts.push(vMiter);
      } else {
        outPts.push(pPrevEnd, pCurrStart);
      }
    }
  }

  // Filter near-duplicate adjacent vertices
  const deduped: Vec2[] = [];
  for (const pt of outPts) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 1e-5) {
      deduped.push(pt);
    }
  }
  if (
    deduped.length > 1 &&
    Math.hypot(
      deduped[0].x - deduped[deduped.length - 1].x,
      deduped[0].y - deduped[deduped.length - 1].y
    ) <= 1e-5
  ) {
    deduped.pop();
  }

  if (deduped.length < 3) return null;

  const resolved = untanglePolygonLoops(deduped);
  if (!resolved || resolved.length < 3 || signedArea2D(resolved) <= 1e-4) {
    return null;
  }

  // Restore original winding order if caller passed CW
  return origArea > 0 ? resolved : [...resolved].reverse();
}

/**
 * Generate an exact metric offset buffer around a Point, LineString, or Polygon.
 * Polygons use exact parallel-edge intersection (mitered, beveled, or rounded) in a local WGS84 tangent plane,
 * supporting both 'outside' (expand) and 'inside' (inset) directions.
 * Returns null if an inward buffer collapses a polygon completely to zero area.
 */
export function bufferFeature(
  feature: GeoFeature,
  radiusMetersOrOptions: number | BufferOptions,
  legacyUnits: UnitsSystem = 'metric'
): GeoFeature | null {
  const opts: Required<BufferOptions> =
    typeof radiusMetersOrOptions === 'number'
      ? {
          distanceMeters: Math.abs(radiusMetersOrOptions),
          direction: radiusMetersOrOptions < 0 ? 'inside' : 'outside',
          cornerJoin: 'miter',
          miterLimit: 10,
          units: legacyUnits,
        }
      : {
          distanceMeters: Math.abs(radiusMetersOrOptions.distanceMeters),
          direction: radiusMetersOrOptions.direction ?? 'outside',
          cornerJoin: radiusMetersOrOptions.cornerJoin ?? 'miter',
          miterLimit: radiusMetersOrOptions.miterLimit ?? 10,
          units: radiusMetersOrOptions.units ?? legacyUnits,
        };

  const { distanceMeters, direction, cornerJoin, miterLimit, units } = opts;
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) return null;

  const bufAttr = distanceAttributeForUnits(distanceMeters, units, 'buffer');
  const baseProps: Record<string, string | number | boolean | null> = { ...feature.properties };
  delete baseProps.area_acres;
  delete baseProps.area_ha;
  delete baseProps.acreage;
  delete baseProps.perimeter_m;
  delete baseProps.perimeter_ft;
  delete baseProps.buffer_m;
  delete baseProps.buffer_ft;

  if (feature.geometry.type === 'Point') {
    const [lon, lat] = feature.geometry.coordinates as LonLat;
    const proj = getLocalMetricProjection(lon, lat);
    const ring: LonLat[] = [];
    const steps = 48;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      ring.push(
        proj.toLonLat({
          x: Math.cos(a) * distanceMeters,
          y: Math.sin(a) * distanceMeters,
        })
      );
    }
    const areaAttr = areaAttributeForUnits(polygonAreaSqM(ring), units);
    const perimAttr = distanceAttributeForUnits(polylineLengthM(ring), units, 'perimeter');
    return {
      id: `${feature.id}-buf-${Date.now().toString(36).slice(-4)}`,
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: {
        ...baseProps,
        [bufAttr.key]: bufAttr.value,
        buffer_side: 'outside',
        [areaAttr.key]: areaAttr.value,
        [perimAttr.key]: perimAttr.value,
        source_id: feature.id,
      },
    };
  }

  if (feature.geometry.type === 'LineString') {
    const rawPts = feature.geometry.coordinates as LonLat[];
    if (rawPts.length < 2) return null;
    const meanLon = rawPts.reduce((s, p) => s + p[0], 0) / rawPts.length;
    const meanLat = rawPts.reduce((s, p) => s + p[1], 0) / rawPts.length;
    const proj = getLocalMetricProjection(meanLon, meanLat);
    const localPts: Vec2[] = [];
    for (const p of rawPts) {
      const lp = proj.toLocal(p);
      const prev = localPts[localPts.length - 1];
      if (!prev || Math.hypot(lp.x - prev.x, lp.y - prev.y) > 1e-5) {
        localPts.push(lp);
      }
    }
    if (localPts.length < 2) return null;

    const buildSide = (pts: Vec2[], sign: 1 | -1): Vec2[] => {
      const segs: OffsetEdge[] = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const dx = pts[i + 1].x - pts[i].x;
        const dy = pts[i + 1].y - pts[i].y;
        const len = Math.hypot(dx, dy);
        if (len < 1e-6) continue;
        const u = { x: dx / len, y: dy / len };
        const n = { x: -u.y * sign, y: u.x * sign };
        const a = { x: pts[i].x + n.x * distanceMeters, y: pts[i].y + n.y * distanceMeters };
        segs.push({ p: pts[i], u, n, a });
      }
      if (segs.length === 0) return [];
      const out: Vec2[] = [
        { x: segs[0].a.x, y: segs[0].a.y },
      ];
      const maxMiter = distanceMeters * Math.max(1.5, miterLimit);
      for (let i = 1; i < segs.length; i++) {
        const prev = segs[i - 1];
        const curr = segs[i];
        const v = intersectOffsetLines(prev, curr, distanceMeters);
        const corner = curr.p;
        const isOuter = cross2D(prev.u, curr.u) * -sign > 1e-7;
        const pPrevEnd = { x: corner.x + prev.n.x * distanceMeters, y: corner.y + prev.n.y * distanceMeters };
        const pCurrStart = { x: corner.x + curr.n.x * distanceMeters, y: corner.y + curr.n.y * distanceMeters };
        if (!isOuter) {
          out.push(v);
        } else if (cornerJoin === 'bevel') {
          out.push(pPrevEnd, pCurrStart);
        } else if (cornerJoin === 'round') {
          const a0 = Math.atan2(pPrevEnd.y - corner.y, pPrevEnd.x - corner.x);
          const a1 = Math.atan2(pCurrStart.y - corner.y, pCurrStart.x - corner.x);
          let delta = a1 - a0;
          if (-sign > 0 && delta <= 0) delta += Math.PI * 2;
          if (-sign < 0 && delta >= 0) delta -= Math.PI * 2;
          const steps = Math.max(3, Math.ceil(Math.abs(delta) / (Math.PI / 14)));
          for (let s = 0; s <= steps; s++) {
            const ang = a0 + (delta * s) / steps;
            out.push({
              x: corner.x + Math.cos(ang) * distanceMeters,
              y: corner.y + Math.sin(ang) * distanceMeters,
            });
          }
        } else {
          const miterDist = Math.hypot(v.x - corner.x, v.y - corner.y);
          if (Number.isFinite(miterDist) && miterDist <= maxMiter) {
            out.push(v);
          } else {
            out.push(pPrevEnd, pCurrStart);
          }
        }
      }
      const lastSeg = segs[segs.length - 1];
      const lastPt = pts[pts.length - 1];
      out.push({
        x: lastPt.x + lastSeg.n.x * distanceMeters,
        y: lastPt.y + lastSeg.n.y * distanceMeters,
      });
      return out;
    };

    const leftPts = buildSide(localPts, 1);
    const rightPts = buildSide([...localPts].reverse(), 1);
    const combinedLocal: Vec2[] = [];
    combinedLocal.push(...leftPts);

    if (cornerJoin === 'round' && leftPts.length > 0 && rightPts.length > 0) {
      const endCenter = localPts[localPts.length - 1];
      const a0 = Math.atan2(leftPts[leftPts.length - 1].y - endCenter.y, leftPts[leftPts.length - 1].x - endCenter.x);
      const a1 = Math.atan2(rightPts[0].y - endCenter.y, rightPts[0].x - endCenter.x);
      let delta = a1 - a0;
      if (delta > 0) delta -= Math.PI * 2;
      const steps = 10;
      for (let s = 1; s < steps; s++) {
        const ang = a0 + (delta * s) / steps;
        combinedLocal.push({
          x: endCenter.x + Math.cos(ang) * distanceMeters,
          y: endCenter.y + Math.sin(ang) * distanceMeters,
        });
      }
    }

    combinedLocal.push(...rightPts);

    if (cornerJoin === 'round' && leftPts.length > 0 && rightPts.length > 0) {
      const startCenter = localPts[0];
      const a0 = Math.atan2(rightPts[rightPts.length - 1].y - startCenter.y, rightPts[rightPts.length - 1].x - startCenter.x);
      const a1 = Math.atan2(leftPts[0].y - startCenter.y, leftPts[0].x - startCenter.x);
      let delta = a1 - a0;
      if (delta > 0) delta -= Math.PI * 2;
      const steps = 10;
      for (let s = 1; s < steps; s++) {
        const ang = a0 + (delta * s) / steps;
        combinedLocal.push({
          x: startCenter.x + Math.cos(ang) * distanceMeters,
          y: startCenter.y + Math.sin(ang) * distanceMeters,
        });
      }
    }

    if (combinedLocal.length < 3) return null;
    const ring = combinedLocal.map((pt) => proj.toLonLat(pt));
    ring.push(ring[0]);
    const areaAttr = areaAttributeForUnits(polygonAreaSqM(ring), units);
    const perimAttr = distanceAttributeForUnits(polylineLengthM(ring), units, 'perimeter');
    return {
      id: `${feature.id}-buf-${Date.now().toString(36).slice(-4)}`,
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: {
        ...baseProps,
        [bufAttr.key]: bufAttr.value,
        buffer_side: 'outside',
        [areaAttr.key]: areaAttr.value,
        [perimAttr.key]: perimAttr.value,
        source_id: feature.id,
      },
    };
  }

  // Exact parallel-edge Polygon offset (supports outside & inside, plus interior holes)
  const rings = feature.geometry.coordinates as LonLat[][];
  const outerRing = rings[0];
  if (!outerRing || outerRing.length < 3) return null;

  const uniqueOuter =
    outerRing.length > 1 &&
    outerRing[0][0] === outerRing[outerRing.length - 1][0] &&
    outerRing[0][1] === outerRing[outerRing.length - 1][1]
      ? outerRing.slice(0, -1)
      : outerRing;
  if (uniqueOuter.length < 3) return null;

  const meanLon = uniqueOuter.reduce((acc, p) => acc + p[0], 0) / uniqueOuter.length;
  const meanLat = uniqueOuter.reduce((acc, p) => acc + p[1], 0) / uniqueOuter.length;
  const proj = getLocalMetricProjection(meanLon, meanLat);

  const outerSignedDist = direction === 'inside' ? -distanceMeters : distanceMeters;
  const offsetOuterLocal = offsetPolygonRingLocal(
    uniqueOuter.map((p) => proj.toLocal(p)),
    outerSignedDist,
    cornerJoin,
    miterLimit
  );
  if (!offsetOuterLocal || offsetOuterLocal.length < 3) {
    return null;
  }

  const outOuterRing = offsetOuterLocal.map((p) => proj.toLonLat(p));
  outOuterRing.push(outOuterRing[0]);

  // Offset any interior holes in the opposite direction (an outside buffer shrinks holes; an inside buffer expands holes)
  const outRings: LonLat[][] = [outOuterRing];
  const holeSignedDist = -outerSignedDist;
  for (let h = 1; h < rings.length; h++) {
    const hole = rings[h];
    if (!hole || hole.length < 3) continue;
    const holeLocal = offsetPolygonRingLocal(
      hole.map((p) => proj.toLocal(p)),
      holeSignedDist,
      cornerJoin,
      miterLimit
    );
    if (holeLocal && holeLocal.length >= 3) {
      const outHole = holeLocal.map((p) => proj.toLonLat(p));
      outHole.push(outHole[0]);
      outRings.push(outHole);
    }
  }

  let netAreaSqM = polygonAreaSqM(outOuterRing);
  for (let h = 1; h < outRings.length; h++) {
    netAreaSqM = Math.max(0, netAreaSqM - polygonAreaSqM(outRings[h]));
  }
  const areaAttr = areaAttributeForUnits(netAreaSqM, units);
  const perimAttr = distanceAttributeForUnits(polylineLengthM(outOuterRing), units, 'perimeter');

  return {
    id: `${feature.id}-buf-${Date.now().toString(36).slice(-4)}`,
    geometry: { type: 'Polygon', coordinates: outRings },
    properties: {
      ...baseProps,
      name: `${String(feature.properties.name ?? 'Polygon')} (${direction === 'inside' ? 'Inside' : 'Outside'} ${bufAttr.value} ${bufAttr.unitLabel})`,
      [bufAttr.key]: direction === 'inside' ? -bufAttr.value : bufAttr.value,
      buffer_side: direction,
      [areaAttr.key]: areaAttr.value,
      [perimAttr.key]: perimAttr.value,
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
