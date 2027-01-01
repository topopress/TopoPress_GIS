/**
 * TopoPress GIS — Create Elevation Grid from 3D Vector Data Engine
 *
 * Implements Global Mapper–style elevation gridding from multi-layer 3D vector
 * features (Points, Contours / 3D Lines, and 3D Polygons):
 *  - Delaunay Triangulation (TIN) via O(N log N) Delaunator with barycentric rasterization
 *  - TIN + Smoothing pass
 *  - Binning (Minimum, Maximum, Average) with tightness-controlled gap filling
 *  - Inverse Distance Weighted (IDW) with spatial-hash acceleration
 *  - Grid Tightness (No-Data distance criteria)
 *  - Ignore Zero Elevations, Flatten 3D Area Features (Polygons), Breakline Densification
 *  - Min/Max Elevation Clamping, Polygon Crop Masking, and Optional TIN Mesh Vector Layer
 */

import Delaunator from 'delaunator';
import type {
  BBox,
  CropPolygonMask,
  ElevationGridData,
  GeoFeature,
  GISLayer,
  LonLat,
  TerrainShaderMode,
  UnitsSystem,
} from './types';
import { createDEMLayerFromGrid } from './demCompare';
import { haversineDistanceM } from './geoprocessing';
import { pointInCropMask, pointInPolygonRings } from './polygonCrop';

const FT_TO_M = 0.3048;
const M_TO_FT = 3.280839895;

export type VectorGridMethod =
  | 'tin'
  | 'tin-smooth'
  | 'bin-min'
  | 'bin-max'
  | 'bin-avg'
  | 'idw';

export type VectorGridBoundsMode = 'all-data' | 'current-view' | 'crop-polygon';
export type VectorGridSpacingMode = 'auto' | 'manual';
export type InputElevationUnitMode = 'auto' | 'm' | 'ft';

export interface VectorLayerElevationSummary {
  layerId: string;
  name: string;
  geometryType: string;
  featureCount: number;
  elevatedFeatureCount: number;
  elevatedVertexCount: number;
  has3DZ: boolean;
  numericFields: string[];
  minM: number | null;
  maxM: number | null;
  bbox: BBox | null;
}

export interface CreateVectorElevationGridOptions {
  layerName: string;
  layers: GISLayer[];
  /** 'auto' checks 3D Z coord + standard elevation fields, or specify an exact attribute key */
  elevationField: 'auto' | string;
  inputElevationUnit: InputElevationUnitMode;
  projectUnits: UnitsSystem;
  outputVerticalUnit: 'm' | 'ft';
  method: VectorGridMethod;
  spacingMode: VectorGridSpacingMode;
  /** Manual cell spacing in meters when spacingMode === 'manual' */
  manualSpacingXM?: number;
  manualSpacingYM?: number;
  /** 0.05 (very tight) .. 1.0 (loose / full convex hull) */
  tightness: number;
  /** IDW distance exponent (default 2) */
  idwPower?: number;
  ignoreZeroElevations: boolean;
  flattenPolygons: boolean;
  densifyBreaklines: boolean;
  minElevClampM?: number | null;
  maxElevClampM?: number | null;
  boundsMode: VectorGridBoundsMode;
  currentViewBBox: BBox;
  cropPolygon?: CropPolygonMask | null;
  shaderMode: TerrainShaderMode;
  createTinLayer: boolean;
  maxDimension?: number;
}

export interface VectorElevationGridStats {
  cols: number;
  rows: number;
  validCells: number;
  noDataCells: number;
  totalCells: number;
  coveragePct: number;
  sourceLayersUsed: number;
  sourceFeaturesUsed: number;
  inputVertices: number;
  densifiedVertices: number;
  trianglesCreated: number;
  trianglesKept: number;
  minM: number;
  maxM: number;
  meanM: number;
  cellSizeXM: number;
  cellSizeYM: number;
  croppedByLabel?: string;
  elapsedMs: number;
}

export interface CreateVectorElevationGridResult {
  demLayer: GISLayer;
  tinLayer: GISLayer | null;
  grid: ElevationGridData;
  stats: VectorElevationGridStats;
}

interface SamplePoint {
  lon: number;
  lat: number;
  xM: number;
  yM: number;
  zM: number;
}

interface ElevatedPolygonRecord {
  rings: LonLat[][];
  bbox: BBox;
  constantZM: number | null;
  vertices: Array<{ xM: number; yM: number; zM: number }>;
}

const METRIC_ELEV_KEYS = new Set([
  'elevation_m',
  'elev_m',
  'alt_m',
  'altitude_m',
  'height_m',
  'z_m',
  'contour_m',
  'ele_m',
]);

const IMPERIAL_ELEV_KEYS = new Set([
  'elevation_ft',
  'elev_ft',
  'alt_ft',
  'altitude_ft',
  'height_ft',
  'z_ft',
  'contour_ft',
  'ele_ft',
  'feet',
]);

const AMBIGUOUS_ELEV_KEYS = [
  'elevation',
  'elev',
  'ele',
  'contour',
  'altitude',
  'alt',
  'z',
  'height',
  'spot_elev',
  'elev_value',
  'level',
];

function parseNumericValueWithUnit(
  raw: unknown,
  keyLower: string,
  unitOverride: InputElevationUnitMode,
  projectUnits: UnitsSystem
): number | null {
  let val: number | null = null;
  let inferredUnit: 'm' | 'ft' | null = null;

  if (typeof raw === 'number' && Number.isFinite(raw)) {
    val = raw;
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    const lower = raw.trim().toLowerCase();
    const num = parseFloat(lower.replace(/,/g, ''));
    if (Number.isFinite(num)) {
      val = num;
      if (lower.includes('ft') || lower.includes('feet') || lower.includes("'")) {
        inferredUnit = 'ft';
      } else if (/\bm\b|meter|metre/.test(lower)) {
        inferredUnit = 'm';
      }
    }
  }

  if (val === null) return null;

  if (unitOverride === 'ft') return val * FT_TO_M;
  if (unitOverride === 'm') return val;

  // Auto unit resolution
  if (inferredUnit === 'ft' || IMPERIAL_ELEV_KEYS.has(keyLower) || keyLower.endsWith('_ft')) {
    return val * FT_TO_M;
  }
  if (inferredUnit === 'm' || METRIC_ELEV_KEYS.has(keyLower) || keyLower.endsWith('_m')) {
    return val;
  }
  return projectUnits === 'imperial' ? val * FT_TO_M : val;
}

/** Extract elevation in meters for a single feature + optional vertex coordinate */
function resolveVertexElevationM(
  feature: GeoFeature,
  coord: number[] | undefined,
  elevationField: 'auto' | string,
  unitOverride: InputElevationUnitMode,
  projectUnits: UnitsSystem,
  ignoreZero: boolean
): number | null {
  const props = feature.properties ?? {};
  const entries = Object.entries(props);

  // Explicit user-selected attribute field takes highest priority
  if (elevationField !== 'auto') {
    const lowerTarget = elevationField.toLowerCase();
    const found = entries.find(([k]) => k.toLowerCase() === lowerTarget);
    if (!found) return null;
    const zM = parseNumericValueWithUnit(found[1], lowerTarget, unitOverride, projectUnits);
    if (zM === null || (ignoreZero && Math.abs(zM) < 1e-7)) return null;
    return zM;
  }

  // Auto mode: 1) Check 3D coordinate Z element first (GeoJSON/KML/GPX/DXF Z)
  if (coord && coord.length >= 3) {
    const rawZ = Number(coord[2]);
    if (Number.isFinite(rawZ) && rawZ > -12000 && rawZ < 30000) {
      const zM = unitOverride === 'ft' ? rawZ * FT_TO_M : rawZ;
      if (Math.abs(zM) >= 1e-7) return zM;
      // If Z === 0, check if an explicit non-zero elevation attribute exists before accepting 0
    }
  }

  // 2) Explicit metric or imperial keys
  for (const [k, v] of entries) {
    const kl = k.toLowerCase();
    if (METRIC_ELEV_KEYS.has(kl) || IMPERIAL_ELEV_KEYS.has(kl)) {
      const zM = parseNumericValueWithUnit(v, kl, unitOverride, projectUnits);
      if (zM !== null) {
        if (ignoreZero && Math.abs(zM) < 1e-7) return null;
        return zM;
      }
    }
  }

  // 3) Standard unit-ambiguous elevation keys
  for (const candidate of AMBIGUOUS_ELEV_KEYS) {
    const found = entries.find(([k]) => k.toLowerCase() === candidate);
    if (!found) continue;
    const zM = parseNumericValueWithUnit(found[1], candidate, unitOverride, projectUnits);
    if (zM !== null) {
      if (ignoreZero && Math.abs(zM) < 1e-7) return null;
      return zM;
    }
  }

  // 4) Accept Z === 0 if ignoreZero is disabled and a 3D coord was explicitly present
  if (!ignoreZero && coord && coord.length >= 3 && Number.isFinite(Number(coord[2]))) {
    return unitOverride === 'ft' ? Number(coord[2]) * FT_TO_M : Number(coord[2]);
  }

  return null;
}

function iterateFeatureRingsOrPaths(feature: GeoFeature): number[][][] {
  if (feature.geometry.type === 'Point') {
    return [[feature.geometry.coordinates as number[]]];
  }
  if (feature.geometry.type === 'LineString') {
    return [feature.geometry.coordinates as number[][]];
  }
  if (feature.geometry.type === 'Polygon') {
    return feature.geometry.coordinates as number[][][];
  }
  return [];
}

/**
 * Inspect all vector layers in the project to report which layers carry elevations,
 * available numeric fields, vertex counts, and bounding boxes.
 */
export function inspectVectorLayersForGridding(
  layers: GISLayer[],
  projectUnits: UnitsSystem,
  elevationField: 'auto' | string = 'auto',
  unitOverride: InputElevationUnitMode = 'auto',
  ignoreZero = false
): VectorLayerElevationSummary[] {
  const summaries: VectorLayerElevationSummary[] = [];

  for (const layer of layers) {
    if (layer.kind !== 'vector') continue;
    const features = layer.features ?? [];
    let elevatedFeatureCount = 0;
    let elevatedVertexCount = 0;
    let has3DZ = false;
    let minM = Infinity;
    let maxM = -Infinity;
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    const numericFieldSet = new Set<string>();

    for (const f of features) {
      // Discover numeric fields
      for (const [k, v] of Object.entries(f.properties ?? {})) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          numericFieldSet.add(k);
        } else if (typeof v === 'string' && v.trim() !== '') {
          const parsed = parseFloat(v.replace(/,/g, ''));
          if (Number.isFinite(parsed) && /^[-+]?\d/.test(v.trim())) {
            numericFieldSet.add(k);
          }
        }
      }

      const paths = iterateFeatureRingsOrPaths(f);
      let featureHasElev = false;
      for (const path of paths) {
        for (const coord of path) {
          if (!coord || coord.length < 2) continue;
          const lon = Number(coord[0]);
          const lat = Number(coord[1]);
          if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
          if (coord.length >= 3 && Number.isFinite(Number(coord[2]))) {
            has3DZ = true;
          }
          const zM = resolveVertexElevationM(
            f,
            coord,
            elevationField,
            unitOverride,
            projectUnits,
            ignoreZero
          );
          if (zM !== null) {
            featureHasElev = true;
            elevatedVertexCount++;
            if (zM < minM) minM = zM;
            if (zM > maxM) maxM = zM;
            if (lon < minLon) minLon = lon;
            if (lon > maxLon) maxLon = lon;
            if (lat < minLat) minLat = lat;
            if (lat > maxLat) maxLat = lat;
          }
        }
      }
      if (featureHasElev) elevatedFeatureCount++;
    }

    summaries.push({
      layerId: layer.id,
      name: layer.name,
      geometryType: layer.geometryType ?? 'Mixed',
      featureCount: features.length,
      elevatedFeatureCount,
      elevatedVertexCount,
      has3DZ,
      numericFields: Array.from(numericFieldSet).sort(),
      minM: Number.isFinite(minM) ? minM : null,
      maxM: Number.isFinite(maxM) ? maxM : null,
      bbox:
        Number.isFinite(minLon) && Number.isFinite(minLat)
          ? { minLon, minLat, maxLon, maxLat }
          : null,
    });
  }

  return summaries;
}

/** Compute recommended automatic grid spacing in meters given bbox and vertex count */
export function estimateAutoGridSpacingM(
  bbox: BBox,
  vertexCount: number,
  maxDim = 512
): { spacingM: number; cols: number; rows: number } {
  const midLon = (bbox.minLon + bbox.maxLon) / 2;
  const midLat = (bbox.minLat + bbox.maxLat) / 2;
  const widthM = Math.max(1, haversineDistanceM([bbox.minLon, midLat], [bbox.maxLon, midLat]));
  const heightM = Math.max(1, haversineDistanceM([midLon, bbox.minLat], [midLon, bbox.maxLat]));
  const areaM2 = widthM * heightM;

  // Estimate spacing from point density, clamped to a crisp 160–384 cells on the long axis
  const densitySpacing =
    vertexCount >= 4 ? Math.sqrt(areaM2 / Math.max(16, vertexCount * 2.5)) : Math.max(widthM, heightM) / 160;
  const longSideM = Math.max(widthM, heightM);
  const minSpacing = longSideM / Math.min(maxDim, 384);
  const maxSpacing = longSideM / 120;
  const spacingM = Math.max(0.05, Math.min(maxSpacing, Math.max(minSpacing, densitySpacing)));

  const cols = Math.max(8, Math.min(maxDim, Math.round(widthM / spacingM)));
  const rows = Math.max(8, Math.min(maxDim, Math.round(heightM / spacingM)));
  return { spacingM, cols, rows };
}

/** Deduplicate co-located vertices within tolM meters to keep triangulation clean */
function deduplicateSamples(
  raw: SamplePoint[],
  combine: 'avg' | 'min' | 'max' = 'avg',
  tolM = 0.01
): SamplePoint[] {
  const invTol = 1 / Math.max(1e-5, tolM);
  const buckets = new Map<
    string,
    { sumLon: number; sumLat: number; sumX: number; sumY: number; z: number; count: number }
  >();

  for (const pt of raw) {
    const key = `${Math.round(pt.xM * invTol)},${Math.round(pt.yM * invTol)}`;
    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, {
        sumLon: pt.lon,
        sumLat: pt.lat,
        sumX: pt.xM,
        sumY: pt.yM,
        z: pt.zM,
        count: 1,
      });
    } else {
      existing.sumLon += pt.lon;
      existing.sumLat += pt.lat;
      existing.sumX += pt.xM;
      existing.sumY += pt.yM;
      existing.count++;
      if (combine === 'min') existing.z = Math.min(existing.z, pt.zM);
      else if (combine === 'max') existing.z = Math.max(existing.z, pt.zM);
      else existing.z += pt.zM;
    }
  }

  const out: SamplePoint[] = [];
  for (const b of buckets.values()) {
    out.push({
      lon: b.sumLon / b.count,
      lat: b.sumLat / b.count,
      xM: b.sumX / b.count,
      yM: b.sumY / b.count,
      zM: combine === 'avg' ? b.z / b.count : b.z,
    });
  }
  return out;
}

/** Optional 3x3 edge-preserving Gaussian smoothing pass over valid cells (respects NoData) */
function smoothGridPass(values: Float32Array, cols: number, rows: number): void {
  const copy = new Float32Array(values);
  const weights = [1, 2, 1, 2, 4, 2, 1, 2, 1];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (!Number.isFinite(copy[idx])) continue;
      let sum = 0;
      let wSum = 0;
      let k = 0;
      for (let dr = -1; dr <= 1; dr++) {
        const nr = r + dr;
        for (let dc = -1; dc <= 1; dc++) {
          const nc = c + dc;
          const w = weights[k++];
          if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
            const v = copy[nr * cols + nc];
            if (Number.isFinite(v)) {
              sum += v * w;
              wSum += w;
            }
          }
        }
      }
      if (wSum > 0) values[idx] = sum / wSum;
    }
  }
}

/**
 * Main Global Mapper–style Create Elevation Grid from 3D Vector Data entry point.
 */
export function createElevationGridFromVectors(
  opts: CreateVectorElevationGridOptions
): CreateVectorElevationGridResult {
  const t0 = performance.now();
  const maxDim = Math.max(64, Math.min(1024, opts.maxDimension ?? 1024));
  const tightness = Math.max(0.05, Math.min(1.0, opts.tightness));

  // 1. Collect raw 3D points, line segments (for breakline densification), and elevated polygons
  let rawMinLon = Infinity;
  let rawMinLat = Infinity;
  let rawMaxLon = -Infinity;
  let rawMaxLat = -Infinity;

  interface RawVertex {
    lon: number;
    lat: number;
    zM: number;
  }
  interface RawSegment {
    a: RawVertex;
    b: RawVertex;
  }

  const rawVertices: RawVertex[] = [];
  const rawSegments: RawSegment[] = [];
  const rawPolygons: Array<{
    rings: LonLat[][];
    bbox: BBox;
    verts: RawVertex[];
  }> = [];

  let sourceFeaturesUsed = 0;
  const usedLayerIds = new Set<string>();

  const clampZ = (zM: number): number | null => {
    if (opts.minElevClampM !== null && opts.minElevClampM !== undefined && zM < opts.minElevClampM) {
      return null;
    }
    if (opts.maxElevClampM !== null && opts.maxElevClampM !== undefined && zM > opts.maxElevClampM) {
      return null;
    }
    return zM;
  };

  for (const layer of opts.layers) {
    if (layer.kind !== 'vector' || !layer.features) continue;
    for (const feature of layer.features) {
      const paths = iterateFeatureRingsOrPaths(feature);
      let featureContributed = false;

      if (feature.geometry.type === 'Point') {
        const coord = feature.geometry.coordinates as number[];
        if (coord && coord.length >= 2) {
          const lon = Number(coord[0]);
          const lat = Number(coord[1]);
          const zRaw = resolveVertexElevationM(
            feature,
            coord,
            opts.elevationField,
            opts.inputElevationUnit,
            opts.projectUnits,
            opts.ignoreZeroElevations
          );
          const zM = zRaw !== null ? clampZ(zRaw) : null;
          if (Number.isFinite(lon) && Number.isFinite(lat) && zM !== null) {
            rawVertices.push({ lon, lat, zM });
            if (lon < rawMinLon) rawMinLon = lon;
            if (lon > rawMaxLon) rawMaxLon = lon;
            if (lat < rawMinLat) rawMinLat = lat;
            if (lat > rawMaxLat) rawMaxLat = lat;
            featureContributed = true;
          }
        }
      } else {
        const polyVerts: RawVertex[] = [];
        let pMinLon = Infinity;
        let pMinLat = Infinity;
        let pMaxLon = -Infinity;
        let pMaxLat = -Infinity;

        for (const path of paths) {
          let prevV: RawVertex | null = null;
          for (const coord of path) {
            if (!coord || coord.length < 2) {
              prevV = null;
              continue;
            }
            const lon = Number(coord[0]);
            const lat = Number(coord[1]);
            const zRaw = resolveVertexElevationM(
              feature,
              coord,
              opts.elevationField,
              opts.inputElevationUnit,
              opts.projectUnits,
              opts.ignoreZeroElevations
            );
            const zM = zRaw !== null ? clampZ(zRaw) : null;
            if (!Number.isFinite(lon) || !Number.isFinite(lat) || zM === null) {
              prevV = null;
              continue;
            }

            const v: RawVertex = { lon, lat, zM };
            rawVertices.push(v);
            if (lon < rawMinLon) rawMinLon = lon;
            if (lon > rawMaxLon) rawMaxLon = lon;
            if (lat < rawMinLat) rawMinLat = lat;
            if (lat > rawMaxLat) rawMaxLat = lat;

            if (feature.geometry.type === 'Polygon') {
              polyVerts.push(v);
              if (lon < pMinLon) pMinLon = lon;
              if (lon > pMaxLon) pMaxLon = lon;
              if (lat < pMinLat) pMinLat = lat;
              if (lat > pMaxLat) pMaxLat = lat;
            }

            if (prevV && opts.densifyBreaklines) {
              rawSegments.push({ a: prevV, b: v });
            }
            prevV = v;
            featureContributed = true;
          }
        }

        if (
          feature.geometry.type === 'Polygon' &&
          opts.flattenPolygons &&
          polyVerts.length >= 3 &&
          Number.isFinite(pMinLon)
        ) {
          rawPolygons.push({
            rings: feature.geometry.coordinates as LonLat[][],
            bbox: { minLon: pMinLon, minLat: pMinLat, maxLon: pMaxLon, maxLat: pMaxLat },
            verts: polyVerts,
          });
        }
      }

      if (featureContributed) {
        sourceFeaturesUsed++;
        usedLayerIds.add(layer.id);
      }
    }
  }

  const inputVerticesCount = rawVertices.length;
  if (inputVerticesCount < 3) {
    throw new Error(
      `Need at least 3 elevated vector vertices to build an elevation grid (found ${inputVerticesCount}). Check that your selected layers have 3D Z coordinates or choose the elevation attribute column.`
    );
  }

  // Expand degenerate zero-width or zero-height data bbox slightly
  if (rawMaxLon - rawMinLon < 1e-6) {
    rawMinLon -= 0.0005;
    rawMaxLon += 0.0005;
  }
  if (rawMaxLat - rawMinLat < 1e-6) {
    rawMinLat -= 0.0005;
    rawMaxLat += 0.0005;
  }

  const dataBBox: BBox = {
    minLon: rawMinLon,
    minLat: rawMinLat,
    maxLon: rawMaxLon,
    maxLat: rawMaxLat,
  };

  // 2. Determine target output Grid Bounds (strictly clipped to cropPolygon if provided)
  let outBBox: BBox;
  if (opts.cropPolygon) {
    outBBox = { ...opts.cropPolygon.bbox };
  } else if (opts.boundsMode === 'current-view') {
    outBBox = { ...opts.currentViewBBox };
  } else {
    outBBox = dataBBox;
  }

  const midLon = (outBBox.minLon + outBBox.maxLon) / 2;
  const midLat = (outBBox.minLat + outBBox.maxLat) / 2;
  const cosLat = Math.max(0.05, Math.cos((midLat * Math.PI) / 180));
  const mPerDegLon = 111319.49 * cosLat;
  const mPerDegLat = 110574.0;

  const toLocalM = (lon: number, lat: number): [number, number] => [
    (lon - midLon) * mPerDegLon,
    (lat - midLat) * mPerDegLat,
  ];

  const widthM = Math.max(1, (outBBox.maxLon - outBBox.minLon) * mPerDegLon);
  const heightM = Math.max(1, (outBBox.maxLat - outBBox.minLat) * mPerDegLat);

  // 3. Determine grid dimensions (cols x rows)
  let cols: number;
  let rows: number;
  if (opts.spacingMode === 'manual' && opts.manualSpacingXM && opts.manualSpacingXM > 0) {
    const sx = opts.manualSpacingXM;
    const sy = opts.manualSpacingYM && opts.manualSpacingYM > 0 ? opts.manualSpacingYM : sx;
    cols = Math.max(4, Math.min(maxDim, Math.round(widthM / sx)));
    rows = Math.max(4, Math.min(maxDim, Math.round(heightM / sy)));
  } else {
    const auto = estimateAutoGridSpacingM(outBBox, inputVerticesCount, maxDim);
    cols = auto.cols;
    rows = auto.rows;
  }

  const cellSizeXM = widthM / cols;
  const cellSizeYM = heightM / rows;
  const avgCellM = (cellSizeXM + cellSizeYM) * 0.5;
  const dLon = (outBBox.maxLon - outBBox.minLon) / cols;
  const dLat = (outBBox.maxLat - outBBox.minLat) / rows;

  // 4. Project raw vertices into local metric tangent space & optionally densify 3D line breaklines
  const workingSamples: SamplePoint[] = [];
  for (const v of rawVertices) {
    const [xM, yM] = toLocalM(v.lon, v.lat);
    workingSamples.push({ lon: v.lon, lat: v.lat, xM, yM, zM: v.zM });
  }

  if (opts.densifyBreaklines && rawSegments.length > 0) {
    const MAX_DENSIFIED_TOTAL = 45_000;
    const stepM = Math.max(avgCellM * 1.35, 0.5);
    // Compute total potential inserted vertices to scale step cleanly if huge
    let estimatedInserts = 0;
    for (const seg of rawSegments) {
      const [ax, ay] = toLocalM(seg.a.lon, seg.a.lat);
      const [bx, by] = toLocalM(seg.b.lon, seg.b.lat);
      const len = Math.hypot(bx - ax, by - ay);
      if (len > stepM) {
        estimatedInserts += Math.floor(len / stepM);
      }
    }
    const budget = Math.max(0, MAX_DENSIFIED_TOTAL - workingSamples.length);
    const effectiveStepM =
      estimatedInserts > budget && budget > 0
        ? stepM * (estimatedInserts / budget)
        : stepM;

    if (budget > 0) {
      for (const seg of rawSegments) {
        if (workingSamples.length >= MAX_DENSIFIED_TOTAL) break;
        const [ax, ay] = toLocalM(seg.a.lon, seg.a.lat);
        const [bx, by] = toLocalM(seg.b.lon, seg.b.lat);
        const len = Math.hypot(bx - ax, by - ay);
        if (len <= effectiveStepM) continue;
        const subCount = Math.min(64, Math.ceil(len / effectiveStepM));
        for (let k = 1; k < subCount; k++) {
          if (workingSamples.length >= MAX_DENSIFIED_TOTAL) break;
          const t = k / subCount;
          const lon = seg.a.lon + (seg.b.lon - seg.a.lon) * t;
          const lat = seg.a.lat + (seg.b.lat - seg.a.lat) * t;
          const zM = seg.a.zM + (seg.b.zM - seg.a.zM) * t;
          workingSamples.push({
            lon,
            lat,
            xM: ax + (bx - ax) * t,
            yM: ay + (by - ay) * t,
            zM,
          });
        }
      }
    }
  }

  const dedupCombine =
    opts.method === 'bin-min' ? 'min' : opts.method === 'bin-max' ? 'max' : 'avg';
  const samples = deduplicateSamples(workingSamples, dedupCombine, Math.max(0.01, avgCellM * 0.02));
  if (samples.length < 3) {
    throw new Error(
      'Input vertices are nearly identical (fewer than 3 unique XY locations). Spread points across a wider area to build an elevation grid.'
    );
  }

  const totalCells = cols * rows;
  const values = new Float32Array(totalCells);
  values.fill(Number.NaN);

  const originXM = (outBBox.minLon - midLon) * mPerDegLon;
  const topYM = (outBBox.maxLat - midLat) * mPerDegLat;

  let trianglesCreated = 0;
  let trianglesKept = 0;
  let tinLayer: GISLayer | null = null;

  // 5. Execute chosen gridding algorithm
  if (opts.method === 'tin' || opts.method === 'tin-smooth') {
    const coords2D = new Float64Array(samples.length * 2);
    for (let i = 0; i < samples.length; i++) {
      coords2D[i * 2] = samples[i].xM;
      coords2D[i * 2 + 1] = samples[i].yM;
    }

    const delaunay = new Delaunator(coords2D);
    const tris = delaunay.triangles;
    trianglesCreated = Math.floor(tris.length / 3);
    if (trianglesCreated === 0) {
      throw new Error(
        'Could not form any valid Delaunay triangles (points may be collinear). Try IDW or Binning mode, or add points off the line.'
      );
    }

    // Compute median / 75th-percentile triangle max-edge length for Global Mapper Grid Tightness culling
    let maxAllowedEdge = Infinity;
    if (tightness < 0.99) {
      const edgeSamples: number[] = [];
      const stride = Math.max(1, Math.floor(trianglesCreated / 2500));
      for (let t = 0; t < trianglesCreated; t += stride) {
        const i0 = tris[t * 3];
        const i1 = tris[t * 3 + 1];
        const i2 = tris[t * 3 + 2];
        const p0 = samples[i0];
        const p1 = samples[i1];
        const p2 = samples[i2];
        const e0 = Math.hypot(p1.xM - p0.xM, p1.yM - p0.yM);
        const e1 = Math.hypot(p2.xM - p1.xM, p2.yM - p1.yM);
        const e2 = Math.hypot(p0.xM - p2.xM, p0.yM - p2.yM);
        edgeSamples.push(Math.max(e0, e1, e2));
      }
      edgeSamples.sort((a, b) => a - b);
      const refEdge =
        edgeSamples[Math.min(edgeSamples.length - 1, Math.floor(edgeSamples.length * 0.65))] ||
        avgCellM * 10;
      // Smooth exponential mapping: tightness 0.05 -> ~0.9x refEdge, 0.5 -> ~3.8x, 0.95 -> ~22x
      maxAllowedEdge = Math.max(avgCellM * 1.5, refEdge * Math.pow(10, (tightness - 0.1) * 1.6));
    }

    const keptEdgeKeys = opts.createTinLayer ? new Set<string>() : null;
    const keptEdges: Array<[SamplePoint, SamplePoint]> = [];

    // Rasterize each retained triangle directly onto its integer grid bbox (O(cols * rows) total!)
    for (let t = 0; t < trianglesCreated; t++) {
      const i0 = tris[t * 3];
      const i1 = tris[t * 3 + 1];
      const i2 = tris[t * 3 + 2];
      const p0 = samples[i0];
      const p1 = samples[i1];
      const p2 = samples[i2];

      if (maxAllowedEdge < Infinity) {
        const e0 = Math.hypot(p1.xM - p0.xM, p1.yM - p0.yM);
        const e1 = Math.hypot(p2.xM - p1.xM, p2.yM - p1.yM);
        const e2 = Math.hypot(p0.xM - p2.xM, p0.yM - p2.yM);
        if (e0 > maxAllowedEdge || e1 > maxAllowedEdge || e2 > maxAllowedEdge) {
          continue;
        }
      }

      const denom = (p1.yM - p2.yM) * (p0.xM - p2.xM) + (p2.xM - p1.xM) * (p0.yM - p2.yM);
      if (Math.abs(denom) < 1e-10) continue;
      const invDenom = 1 / denom;

      trianglesKept++;

      if (keptEdgeKeys && keptEdges.length < 15_000) {
        const addEdge = (aIdx: number, bIdx: number) => {
          const lo = aIdx < bIdx ? aIdx : bIdx;
          const hi = aIdx < bIdx ? bIdx : aIdx;
          const k = `${lo}:${hi}`;
          if (!keptEdgeKeys.has(k)) {
            keptEdgeKeys.add(k);
            keptEdges.push([samples[lo], samples[hi]]);
          }
        };
        addEdge(i0, i1);
        addEdge(i1, i2);
        addEdge(i2, i0);
      }

      const triMinX = Math.min(p0.xM, p1.xM, p2.xM);
      const triMaxX = Math.max(p0.xM, p1.xM, p2.xM);
      const triMinY = Math.min(p0.yM, p1.yM, p2.yM);
      const triMaxY = Math.max(p0.yM, p1.yM, p2.yM);

      const cStart = Math.max(0, Math.floor((triMinX - originXM) / cellSizeXM));
      const cEnd = Math.min(cols - 1, Math.ceil((triMaxX - originXM) / cellSizeXM));
      const rStart = Math.max(0, Math.floor((topYM - triMaxY) / cellSizeYM));
      const rEnd = Math.min(rows - 1, Math.ceil((topYM - triMinY) / cellSizeYM));

      if (cStart > cEnd || rStart > rEnd) continue;

      const a0 = p1.yM - p2.yM;
      const b0 = p2.xM - p1.xM;
      const a1 = p2.yM - p0.yM;
      const b1 = p0.xM - p2.xM;

      for (let r = rStart; r <= rEnd; r++) {
        const cy = topYM - (r + 0.5) * cellSizeYM;
        const dy2 = cy - p2.yM;
        const rowOff = r * cols;
        for (let c = cStart; c <= cEnd; c++) {
          const cx = originXM + (c + 0.5) * cellSizeXM;
          const dx2 = cx - p2.xM;
          const w0 = (a0 * dx2 + b0 * dy2) * invDenom;
          if (w0 < -1e-5) continue;
          const w1 = (a1 * dx2 + b1 * dy2) * invDenom;
          if (w1 < -1e-5) continue;
          const w2 = 1 - w0 - w1;
          if (w2 < -1e-5) continue;
          values[rowOff + c] = w0 * p0.zM + w1 * p1.zM + w2 * p2.zM;
        }
      }
    }

    if (opts.method === 'tin-smooth') {
      smoothGridPass(values, cols, rows);
    }

    if (opts.createTinLayer && keptEdges.length > 0) {
      const unitIsImp = opts.outputVerticalUnit === 'ft';
      const tinFeatures: GeoFeature[] = keptEdges.map(([pa, pb], idx) => {
        const avgZM = (pa.zM + pb.zM) * 0.5;
        const horizM = Math.max(0.001, Math.hypot(pb.xM - pa.xM, pb.yM - pa.yM));
        const slopeDeg = (Math.atan(Math.abs(pb.zM - pa.zM) / horizM) * 180) / Math.PI;
        const props: Record<string, string | number | boolean | null> = unitIsImp
          ? {
              elevation_ft: Number((avgZM * M_TO_FT).toFixed(2)),
              length_ft: Number((horizM * M_TO_FT).toFixed(2)),
              slope_deg: Number(slopeDeg.toFixed(1)),
            }
          : {
              elevation_m: Number(avgZM.toFixed(2)),
              length_m: Number(horizM.toFixed(2)),
              slope_deg: Number(slopeDeg.toFixed(1)),
            };
        return {
          id: `tin-edge-${Date.now()}-${idx}`,
          geometry: {
            type: 'LineString',
            coordinates: [
              [pa.lon, pa.lat, Number(pa.zM.toFixed(3))] as unknown as LonLat,
              [pb.lon, pb.lat, Number(pb.zM.toFixed(3))] as unknown as LonLat,
            ],
          },
          properties: props,
        };
      });

      tinLayer = {
        id: `tin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: `${opts.layerName} (TIN Mesh)`,
        kind: 'vector',
        geometryType: 'LineString',
        group: 'Analysis Outputs',
        visible: true,
        opacity: 0.72,
        blendMode: 'source-over',
        crs: 'EPSG:4326',
        format: 'Delaunay TIN',
        bounds: { ...outBBox },
        features: tinFeatures,
        symbology: {
          mode: 'single',
          strokeColor: '#38bdf8',
          strokeWidth: 0.9,
          fillColor: '#38bdf8',
          fillOpacity: 0.1,
          pointRadius: 3,
          rules: [],
        },
        metadata: {
          Triangles: trianglesKept.toLocaleString(),
          Edges: keptEdges.length.toLocaleString(),
          Source: opts.layerName,
        },
      };
    }
  } else if (opts.method === 'bin-min' || opts.method === 'bin-max' || opts.method === 'bin-avg') {
    const counts = new Uint32Array(totalCells);
    for (const pt of samples) {
      const c = Math.floor((pt.xM - originXM) / cellSizeXM);
      const r = Math.floor((topYM - pt.yM) / cellSizeYM);
      if (c < 0 || c >= cols || r < 0 || r >= rows) continue;
      const idx = r * cols + c;
      if (counts[idx] === 0) {
        values[idx] = pt.zM;
        counts[idx] = 1;
      } else if (opts.method === 'bin-min') {
        if (pt.zM < values[idx]) values[idx] = pt.zM;
        counts[idx]++;
      } else if (opts.method === 'bin-max') {
        if (pt.zM > values[idx]) values[idx] = pt.zM;
        counts[idx]++;
      } else {
        values[idx] += pt.zM;
        counts[idx]++;
      }
    }
    if (opts.method === 'bin-avg') {
      for (let i = 0; i < totalCells; i++) {
        if (counts[i] > 1) values[i] /= counts[i];
      }
    }

    // Tightness-controlled gap fill (iterative distance-weighted expansion up to fillRadius cells)
    const fillRadius = tightness <= 0.08 ? 0 : Math.max(1, Math.round(tightness * 14));
    if (fillRadius > 0) {
      const base = new Float32Array(values);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const idx = r * cols + c;
          if (Number.isFinite(base[idx])) continue;
          let sumW = 0;
          let sumWZ = 0;
          let bestZ = Number.NaN;
          const r0 = Math.max(0, r - fillRadius);
          const r1 = Math.min(rows - 1, r + fillRadius);
          const c0 = Math.max(0, c - fillRadius);
          const c1 = Math.min(cols - 1, c + fillRadius);
          const rSqMax = fillRadius * fillRadius + 0.25;
          for (let nr = r0; nr <= r1; nr++) {
            const dr = nr - r;
            for (let nc = c0; nc <= c1; nc++) {
              const v = base[nr * cols + nc];
              if (!Number.isFinite(v)) continue;
              const dc = nc - c;
              const dSq = dr * dr + dc * dc;
              if (dSq > rSqMax) continue;
              if (opts.method === 'bin-min') {
                if (!Number.isFinite(bestZ) || v < bestZ) bestZ = v;
              } else if (opts.method === 'bin-max') {
                if (!Number.isFinite(bestZ) || v > bestZ) bestZ = v;
              } else {
                const w = 1 / Math.max(0.5, dSq);
                sumW += w;
                sumWZ += w * v;
              }
            }
          }
          if (opts.method === 'bin-avg') {
            if (sumW > 0) values[idx] = sumWZ / sumW;
          } else if (Number.isFinite(bestZ)) {
            values[idx] = bestZ;
          }
        }
      }
    }
  } else {
    // IDW with spatial hash grid acceleration
    const power = Math.max(0.5, Math.min(6, opts.idwPower ?? 2));
    const maxK = 12;
    const avgSpacingM = Math.sqrt((widthM * heightM) / Math.max(1, samples.length));
    const searchRadiusM =
      tightness >= 0.99
        ? Math.hypot(widthM, heightM) * 1.1
        : Math.max(avgCellM * 2, avgSpacingM * (1.2 + Math.pow(tightness, 1.8) * 16));
    const searchRadiusSq = searchRadiusM * searchRadiusM;

    const bucketSize = Math.max(avgCellM, Math.min(searchRadiusM, avgSpacingM * 2.2));
    const invBucket = 1 / bucketSize;
    const spatialHash = new Map<string, number[]>();
    for (let i = 0; i < samples.length; i++) {
      const bx = Math.floor(samples[i].xM * invBucket);
      const by = Math.floor(samples[i].yM * invBucket);
      const key = `${bx},${by}`;
      let list = spatialHash.get(key);
      if (!list) {
        list = [];
        spatialHash.set(key, list);
      }
      list.push(i);
    }

    const useBrute = tightness >= 0.99 && samples.length <= 2500;
    const maxBucketStep = Math.min(18, Math.ceil(searchRadiusM * invBucket));

    // Scratch arrays for top-K nearest neighbors
    const topDistSq = new Float64Array(maxK);
    const topZ = new Float64Array(maxK);

    for (let r = 0; r < rows; r++) {
      const cy = topYM - (r + 0.5) * cellSizeYM;
      const by0 = Math.floor(cy * invBucket);
      const rowOff = r * cols;
      for (let c = 0; c < cols; c++) {
        const cx = originXM + (c + 0.5) * cellSizeXM;
        let kCount = 0;
        let worstIdx = 0;
        let worstDistSq = -1;
        let exactHitZ: number | null = null;

        const considerPoint = (idxPt: number) => {
          const p = samples[idxPt];
          const dx = p.xM - cx;
          const dy = p.yM - cy;
          const dSq = dx * dx + dy * dy;
          if (dSq > searchRadiusSq) return;
          if (dSq < 1e-8) {
            exactHitZ = p.zM;
            return;
          }
          if (kCount < maxK) {
            topDistSq[kCount] = dSq;
            topZ[kCount] = p.zM;
            if (dSq > worstDistSq) {
              worstDistSq = dSq;
              worstIdx = kCount;
            }
            kCount++;
          } else if (dSq < worstDistSq) {
            topDistSq[worstIdx] = dSq;
            topZ[worstIdx] = p.zM;
            // Recompute worst
            worstDistSq = topDistSq[0];
            worstIdx = 0;
            for (let j = 1; j < maxK; j++) {
              if (topDistSq[j] > worstDistSq) {
                worstDistSq = topDistSq[j];
                worstIdx = j;
              }
            }
          }
        };

        if (useBrute) {
          for (let i = 0; i < samples.length; i++) {
            considerPoint(i);
            if (exactHitZ !== null) break;
          }
        } else {
          const bx0 = Math.floor(cx * invBucket);
          // Expanding ring search so nearby cells terminate rapidly
          for (let ring = 0; ring <= maxBucketStep; ring++) {
            if (exactHitZ !== null) break;
            if (kCount >= maxK && ring * bucketSize > Math.sqrt(worstDistSq) + bucketSize) {
              break;
            }
            for (let dy = -ring; dy <= ring; dy++) {
              for (let dx = -ring; dx <= ring; dx++) {
                if (ring > 0 && Math.abs(dx) !== ring && Math.abs(dy) !== ring) continue;
                const bucket = spatialHash.get(`${bx0 + dx},${by0 + dy}`);
                if (!bucket) continue;
                for (let b = 0; b < bucket.length; b++) {
                  considerPoint(bucket[b]);
                  if (exactHitZ !== null) break;
                }
                if (exactHitZ !== null) break;
              }
              if (exactHitZ !== null) break;
            }
          }
        }

        if (exactHitZ !== null) {
          values[rowOff + c] = exactHitZ;
        } else if (kCount > 0) {
          let sumW = 0;
          let sumWZ = 0;
          const halfPow = power * 0.5;
          for (let j = 0; j < kCount; j++) {
            const w = halfPow === 1 ? 1 / topDistSq[j] : 1 / Math.pow(topDistSq[j], halfPow);
            sumW += w;
            sumWZ += w * topZ[j];
          }
          values[rowOff + c] = sumWZ / sumW;
        }
      }
    }
  }

  // 6. Flatten 3D Area Features (Polygons) onto the elevation grid if enabled
  if (opts.flattenPolygons && rawPolygons.length > 0) {
    const polyRecords: ElevatedPolygonRecord[] = rawPolygons.map((rp) => {
      let minZ = Infinity;
      let maxZ = -Infinity;
      const verts = rp.verts.map((v) => {
        if (v.zM < minZ) minZ = v.zM;
        if (v.zM > maxZ) maxZ = v.zM;
        const [xM, yM] = toLocalM(v.lon, v.lat);
        return { xM, yM, zM: v.zM };
      });
      const constantZM = maxZ - minZ < 0.02 ? (minZ + maxZ) * 0.5 : null;
      return { rings: rp.rings, bbox: rp.bbox, constantZM, vertices: verts };
    });

    for (const poly of polyRecords) {
      const cStart = Math.max(0, Math.floor((poly.bbox.minLon - outBBox.minLon) / dLon));
      const cEnd = Math.min(cols - 1, Math.ceil((poly.bbox.maxLon - outBBox.minLon) / dLon));
      const rStart = Math.max(0, Math.floor((outBBox.maxLat - poly.bbox.maxLat) / dLat));
      const rEnd = Math.min(rows - 1, Math.ceil((outBBox.maxLat - poly.bbox.minLat) / dLat));
      if (cStart > cEnd || rStart > rEnd) continue;

      const avgPolyZ =
        poly.constantZM !== null
          ? poly.constantZM
          : poly.vertices.reduce((s, v) => s + v.zM, 0) / Math.max(1, poly.vertices.length);

      for (let r = rStart; r <= rEnd; r++) {
        const cellLat = outBBox.maxLat - (r + 0.5) * dLat;
        const rowOff = r * cols;
        for (let c = cStart; c <= cEnd; c++) {
          const cellLon = outBBox.minLon + (c + 0.5) * dLon;
          if (!pointInPolygonRings(cellLon, cellLat, poly.rings)) continue;
          if (poly.constantZM !== null) {
            values[rowOff + c] = poly.constantZM;
          } else if (!Number.isFinite(values[rowOff + c])) {
            values[rowOff + c] = avgPolyZ;
          }
        }
      }
    }
  }

  // 7. Apply optional Crop Polygon Mask (strictly mask cells outside polygon to NaN)
  if (opts.cropPolygon) {
    for (let r = 0; r < rows; r++) {
      const cellLat = outBBox.maxLat - (r + 0.5) * dLat;
      const rowOff = r * cols;
      for (let c = 0; c < cols; c++) {
        const cellLon = outBBox.minLon + (c + 0.5) * dLon;
        if (!pointInCropMask(cellLon, cellLat, opts.cropPolygon)) {
          values[rowOff + c] = Number.NaN;
        }
      }
    }
  }

  // 8. Compute grid statistics
  let validCells = 0;
  let minM = Infinity;
  let maxM = -Infinity;
  let sumM = 0;
  for (let i = 0; i < totalCells; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    validCells++;
    if (v < minM) minM = v;
    if (v > maxM) maxM = v;
    sumM += v;
  }

  if (validCells === 0) {
    throw new Error(
      'Generated grid contains zero valid elevation cells within the chosen bounds/crop polygon. Try loosening Grid Tightness or widening the bounds.'
    );
  }

  const meanM = sumM / validCells;
  const noDataCells = totalCells - validCells;
  const methodLabels: Record<VectorGridMethod, string> = {
    tin: 'Delaunay TIN',
    'tin-smooth': 'Delaunay TIN (Smoothed)',
    'bin-min': 'Binning (Minimum)',
    'bin-max': 'Binning (Maximum)',
    'bin-avg': 'Binning (Average)',
    idw: `IDW (p=${opts.idwPower ?? 2})`,
  };

  const grid: ElevationGridData = {
    cols,
    rows,
    bbox: { ...outBBox },
    values,
    minM,
    maxM,
    source: `${methodLabels[opts.method]} from ${usedLayerIds.size} vector ${usedLayerIds.size === 1 ? 'layer' : 'layers'}`,
    originalVerticalUnit: opts.outputVerticalUnit,
    nativeCrs: 'EPSG:4326',
    georeferenced: true,
  };

  const extraMeta: Record<string, string> = {
    Method: methodLabels[opts.method],
    'Source Layers': `${usedLayerIds.size} (${sourceFeaturesUsed.toLocaleString()} features, ${samples.length.toLocaleString()} vertices)`,
    'Grid Spacing': `${cellSizeXM.toFixed(2)} m × ${cellSizeYM.toFixed(2)} m (${(cellSizeXM * M_TO_FT).toFixed(2)} ft × ${(cellSizeYM * M_TO_FT).toFixed(2)} ft)`,
    Tightness: `${Math.round(tightness * 100)}%`,
    Coverage: `${((validCells / totalCells) * 100).toFixed(1)}% (${validCells.toLocaleString()} valid cells)`,
  };
  if (opts.cropPolygon) {
    extraMeta['Cropped To'] = opts.cropPolygon.label;
  }

  const demLayer = createDEMLayerFromGrid(
    opts.layerName.trim() || 'Vector Elevation Grid',
    `${methodLabels[opts.method]} DEM`,
    grid,
    opts.shaderMode,
    'Analysis Outputs',
    extraMeta
  );

  const elapsedMs = Math.round(performance.now() - t0);

  return {
    demLayer,
    tinLayer,
    grid,
    stats: {
      cols,
      rows,
      validCells,
      noDataCells,
      totalCells,
      coveragePct: (validCells / totalCells) * 100,
      sourceLayersUsed: usedLayerIds.size,
      sourceFeaturesUsed,
      inputVertices: inputVerticesCount,
      densifiedVertices: samples.length,
      trianglesCreated,
      trianglesKept,
      minM,
      maxM,
      meanM,
      cellSizeXM,
      cellSizeYM,
      croppedByLabel: opts.cropPolygon?.label,
      elapsedMs,
    },
  };
}
