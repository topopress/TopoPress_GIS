/**
 * TopoPress GIS — AutoCAD DXF (AC1009 / R12 ASCII) Vector & Contour Exporter
 *
 * Exports one or multiple vector layers (Points, LineStrings, Polygons, and Contours)
 * into a standards-compliant AutoCAD DXF file compatible with AutoCAD, Civil 3D,
 * Global Mapper, QGIS, MicroStation, Carlson, and LibreCAD.
 *
 * Features:
 * - Projects coordinates into the selected CRS (WGS84, Web Mercator, UTM 17N/18N, VA State Plane ftUS, Albers)
 * - Preserves 3D Z elevations on contours, 3D lines, polygons, and elevation-attributed points
 * - Automatically splits contour layers into <Layer>_INDEX and <Layer>_INTERMEDIATE CAD layers
 * - Maps TopoPress layer colors to nearest AutoCAD Color Index (ACI)
 * - Optional rotated elevation / feature TEXT labels on <Layer>_LABELS CAD layers
 */
import type { GeoFeature, GISLayer, LonLat, UnitsSystem } from './types';
import { getCRSUnits, projectLonLatToCRS } from './crs';
import { extractFeatureElevationM } from './terrainTexture';

const FT_PER_M = 3.280839895;

export interface DXFExportOptions {
  /** Target horizontal coordinate reference system (e.g. 'EPSG:26917', 'EPSG:2284', 'EPSG:4326') */
  crs: string;
  /** Project display units ('imperial' | 'metric') */
  units: UnitsSystem;
  /** Write 3D POLYLINE / VERTEX Z elevations (default true) */
  include3DElevation?: boolean;
  /** Write TEXT entities for non-contour feature names/attributes (default true) */
  includeLabels?: boolean;
  /** Write TEXT entities for contour elevation labels (default false) */
  includeContourLabels?: boolean;
  /** Optional progress callback for async DXF exports */
  onProgress?: (progress: { percent: number; stage: string }) => void;
}

export interface DXFExportResult {
  /** Populated for small DXFs (< 4 MB); empty string on very large streamed DXF exports to avoid V8 string limits */
  dxfText: string;
  blob: Blob;
  byteLength: number;
  layerCount: number;
  featureCount: number;
  entityCount: number;
  cadLayerNames: string[];
  crs: string;
  zUnit: 'ft' | 'm';
}

interface CadLayerDef {
  name: string;
  aci: number;
}

/** Curated AutoCAD Color Index (ACI) RGB lookup for clean color matching */
const ACI_PALETTE: Array<{ aci: number; rgb: [number, number, number] }> = [
  { aci: 1, rgb: [255, 0, 0] }, // Red
  { aci: 2, rgb: [255, 255, 0] }, // Yellow
  { aci: 3, rgb: [0, 255, 0] }, // Green
  { aci: 4, rgb: [0, 255, 255] }, // Cyan
  { aci: 5, rgb: [0, 0, 255] }, // Blue
  { aci: 6, rgb: [255, 0, 255] }, // Magenta
  { aci: 7, rgb: [255, 255, 255] }, // White / Black (adaptive)
  { aci: 8, rgb: [128, 128, 128] }, // Dark Gray
  { aci: 9, rgb: [192, 192, 192] }, // Light Gray
  { aci: 10, rgb: [239, 68, 68] }, // Coral Red
  { aci: 20, rgb: [249, 115, 22] }, // Vivid Orange
  { aci: 30, rgb: [245, 158, 11] }, // Amber / Index Contour
  { aci: 32, rgb: [194, 120, 73] }, // Topo Brown / Intermediate Contour
  { aci: 34, rgb: [146, 64, 14] }, // Dark Saddle Brown
  { aci: 40, rgb: [234, 179, 8] }, // Gold
  { aci: 50, rgb: [132, 204, 22] }, // Lime
  { aci: 82, rgb: [16, 185, 129] }, // Emerald
  { aci: 94, rgb: [22, 163, 74] }, // Forest Green
  { aci: 130, rgb: [6, 182, 212] }, // Teal / Cyan
  { aci: 140, rgb: [14, 165, 233] }, // Sky Blue
  { aci: 150, rgb: [59, 130, 246] }, // Royal Blue
  { aci: 170, rgb: [99, 102, 241] }, // Indigo
  { aci: 200, rgb: [168, 85, 247] }, // Purple
  { aci: 220, rgb: [236, 72, 153] }, // Pink / Rose
];

function hexToAci(hex?: string): number {
  if (!hex || typeof hex !== 'string') return 7;
  const clean = hex.trim().replace(/^#/, '');
  let r = 255;
  let g = 255;
  let b = 255;
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16);
    g = parseInt(clean[1] + clean[1], 16);
    b = parseInt(clean[2] + clean[2], 16);
  } else if (clean.length === 6) {
    r = parseInt(clean.slice(0, 2), 16);
    g = parseInt(clean.slice(2, 4), 16);
    b = parseInt(clean.slice(4, 6), 16);
  } else {
    return 7;
  }
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return 7;

  let bestAci = 7;
  let bestDist = Infinity;
  for (const entry of ACI_PALETTE) {
    const dr = r - entry.rgb[0];
    const dg = g - entry.rgb[1];
    const db = b - entry.rgb[2];
    const d = dr * dr + dg * dg + db * db;
    if (d < bestDist) {
      bestDist = d;
      bestAci = entry.aci;
    }
  }
  return bestAci;
}

/** AutoCAD R12 (AC1009) strictly enforces a 31-character limit on all symbol table entry names */
const MAX_R12_TABLE_NAME = 31;

/** Sanitize a string into a valid AutoCAD R12 (AC1009) symbol table entry name (<= maxLen, uppercase [A-Z0-9_$-]) */
function sanitizeCadLayerName(raw: string, fallback = 'LAYER', maxLen = MAX_R12_TABLE_NAME): string {
  const cleaned = raw
    .toUpperCase()
    .replace(/[<>\\/"':;?*|=,\s]+/g, '_')
    .replace(/[^A-Z0-9_$-]/g, '')
    .replace(/_+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, Math.max(1, maxLen))
    .replace(/[_-]+$/g, '');
  const candidate = cleaned || fallback.toUpperCase().slice(0, Math.max(1, maxLen));
  // Layer '0' is always written as the default AutoCAD layer in the LAYER table
  return candidate === '0' ? 'LAYER_0' : candidate;
}

/** Build a guaranteed-unique AutoCAD R12 layer name (<= 31 chars) combining a base name and optional suffix */
function buildUniqueR12LayerName(
  rawBase: string,
  suffix: string,
  usedNamesUpper: Set<string>,
  fallback = 'LAYER'
): string {
  const cleanSuffix = suffix
    ? suffix.toUpperCase().replace(/[^A-Z0-9_$-]/g, '')
    : '';
  const cleanBaseFull = sanitizeCadLayerName(rawBase, fallback, 64);

  // If _INTERMEDIATE would push past R12's 31-char limit, use _INT to preserve meaningful base info (e.g. 5FT)
  let effectiveSuffix = cleanSuffix;
  if (
    effectiveSuffix === '_INTERMEDIATE' &&
    cleanBaseFull.length + effectiveSuffix.length > MAX_R12_TABLE_NAME
  ) {
    effectiveSuffix = '_INT';
  }

  const maxBaseLen = Math.max(1, MAX_R12_TABLE_NAME - effectiveSuffix.length);
  const trimmedBase = sanitizeCadLayerName(cleanBaseFull, fallback, maxBaseLen);
  let candidate = `${trimmedBase}${effectiveSuffix}`.slice(0, MAX_R12_TABLE_NAME);
  if (!candidate || candidate === '0') {
    candidate = `L${effectiveSuffix}`.slice(0, MAX_R12_TABLE_NAME);
  }

  if (!usedNamesUpper.has(candidate)) {
    usedNamesUpper.add(candidate);
    return candidate;
  }

  let seq = 2;
  while (seq < 10000) {
    const seqTag = `_${seq}`;
    const baseBudget = Math.max(1, MAX_R12_TABLE_NAME - effectiveSuffix.length - seqTag.length);
    const shortBase = sanitizeCadLayerName(cleanBaseFull, fallback, baseBudget);
    const nextCandidate = `${shortBase}${seqTag}${effectiveSuffix}`.slice(0, MAX_R12_TABLE_NAME);
    if (!usedNamesUpper.has(nextCandidate)) {
      usedNamesUpper.add(nextCandidate);
      return nextCandidate;
    }
    seq++;
  }
  return candidate;
}

/** Sanitize DXF text string (ASCII safe, single line) */
function sanitizeDxfText(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, 120);
}

/** Fast regex-free CAD number formatter (8x faster than toFixed+regex on millions of vertices) */
function fmtNum(n: number, decimals = 6): string {
  if (!Number.isFinite(n)) return '0.0';
  if (n === 0) return '0.0';
  const rounded = Number(n.toFixed(decimals));
  if (rounded === 0) return '0.0';
  const s = String(rounded);
  return s.includes('.') ? s : `${s}.0`;
}

function isContourFeature(f: GeoFeature): boolean {
  const ct = f.properties?.contour_type;
  return ct === 'Index' || ct === 'Intermediate';
}

function isContourLabelTarget(f: GeoFeature, layer: GISLayer): boolean {
  if (isContourFeature(f)) return true;
  if (f.geometry.type !== 'LineString') return false;
  const fmt = (layer.format ?? '').toLowerCase();
  const name = (layer.name ?? '').toLowerCase();
  return fmt.includes('contour') || name.includes('contour');
}

function getFeatureLabelText(f: GeoFeature, layer: GISLayer): string | null {
  const props = f.properties ?? {};
  const preferredField = layer.symbology?.labelField;
  if (preferredField && props[preferredField] !== undefined && props[preferredField] !== null) {
    const t = sanitizeDxfText(String(props[preferredField]));
    if (t) return t;
  }
  const candidates = ['label', 'name', 'station', 'parcel_id', 'title', 'id'];
  for (const key of candidates) {
    const v = props[key];
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      const t = sanitizeDxfText(String(v));
      if (t) return t;
    }
  }
  return null;
}

interface LayerCadPlan {
  layer: GISLayer;
  hasContours: boolean;
  hasIndexContours: boolean;
  indexAci: number;
  defaultAci: number;
  standardLayerName: string;
  indexLayerName: string;
  intermediateLayerName: string;
  labelLayerName: string;
}

interface PendingTextEntity {
  cadLayer: string;
  x: number;
  y: number;
  z: number;
  text: string;
  angleDeg: number;
}

interface PreparedDXFPlan {
  vectorLayers: GISLayer[];
  layerPlans: LayerCadPlan[];
  cadLayers: CadLayerDef[];
  pendingLabels: PendingTextEntity[];
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  totalFeatures: number;
  crs: string;
  coordDecimals: number;
  zUnit: 'ft' | 'm';
  zFactor: number;
  measurement: 0 | 1;
  include3DElevation: boolean;
  textHeight: number;
}

function prepareDXFPlan(layers: GISLayer[], options: DXFExportOptions): PreparedDXFPlan {
  const vectorLayers = layers.filter(
    (l) => l.kind === 'vector' && Array.isArray(l.features) && l.features.length > 0
  );
  if (vectorLayers.length === 0) {
    throw new Error('No vector features available to export to DXF.');
  }

  const include3DElevation = options.include3DElevation ?? true;
  const includeLabels = options.includeLabels ?? true;
  const includeContourLabels = options.includeContourLabels ?? false;
  const crs = options.crs || 'EPSG:4326';
  const crsUnits = getCRSUnits(crs);
  const coordDecimals = crsUnits === 'degrees' ? 7 : 3;
  const zUnit: 'ft' | 'm' = crsUnits === 'feet' || options.units === 'imperial' ? 'ft' : 'm';
  const zFactor = zUnit === 'ft' ? FT_PER_M : 1;
  const measurement: 0 | 1 = zUnit === 'ft' ? 0 : 1;

  const cadLayerMap = new Map<string, CadLayerDef>();
  const reservedTableNamesUpper = new Set<string>(['0']);
  const ensureCadLayer = (name: string, aci: number): string => {
    const safeName = sanitizeCadLayerName(name, 'LAYER', MAX_R12_TABLE_NAME);
    if (!cadLayerMap.has(safeName)) {
      cadLayerMap.set(safeName, { name: safeName, aci });
      reservedTableNamesUpper.add(safeName);
    }
    return safeName;
  };

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const trackPoint = (x: number, y: number, z: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };

  const resolveZ = (feature: GeoFeature, rawCoord?: LonLat | number[]): number => {
    if (!include3DElevation) return 0;
    const elevM = extractFeatureElevationM(feature, rawCoord);
    if (elevM === null || !Number.isFinite(elevM)) return 0;
    return elevM * zFactor;
  };

  const layerPlans: LayerCadPlan[] = [];
  const pendingLabels: PendingTextEntity[] = [];
  const usedBaseNames = new Set<string>();
  let totalFeatures = 0;

  for (let li = 0; li < vectorLayers.length; li++) {
    const layer = vectorLayers[li];
    const feats = layer.features ?? [];
    if (feats.length === 0) continue;

    const fallbackBase = `LAYER_${li + 1}`;
    let baseName = sanitizeCadLayerName(layer.name, fallbackBase, 24);
    if (usedBaseNames.has(baseName)) {
      let suffix = 2;
      while (usedBaseNames.has(`${baseName.slice(0, 21)}_${suffix}`)) suffix++;
      baseName = `${baseName.slice(0, 21)}_${suffix}`;
    }
    usedBaseNames.add(baseName);

    const hasContours = feats.some(isContourFeature);
    const hasIndexContours =
      hasContours && feats.some((f) => f.properties?.contour_type === 'Index');

    const minorHex = layer.symbology?.strokeColor ?? '#10b981';
    const indexRule = layer.symbology?.rules?.find(
      (r) => String(r.value ?? '').toLowerCase() === 'index'
    );
    const indexHex = indexRule?.strokeColor ?? '#f59e0b';

    const defaultAci = hexToAci(minorHex);
    const indexAci = hexToAci(indexHex);

    const standardLayerName = buildUniqueR12LayerName(
      baseName,
      '',
      reservedTableNamesUpper,
      fallbackBase
    );
    const indexLayerName = hasContours
      ? buildUniqueR12LayerName(baseName, '_INDEX', reservedTableNamesUpper, fallbackBase)
      : standardLayerName;
    const intermediateLayerName = hasContours
      ? buildUniqueR12LayerName(baseName, '_INTERMEDIATE', reservedTableNamesUpper, fallbackBase)
      : standardLayerName;
    const labelLayerName = buildUniqueR12LayerName(
      baseName,
      '_LABELS',
      reservedTableNamesUpper,
      fallbackBase
    );

    layerPlans.push({
      layer,
      hasContours,
      hasIndexContours,
      indexAci,
      defaultAci,
      standardLayerName,
      indexLayerName,
      intermediateLayerName,
      labelLayerName,
    });

    // Pass 1: zero-vertex-copy bounds scan + CAD layer registration + label placement
    for (let fi = 0; fi < feats.length; fi++) {
      const f = feats[fi];
      totalFeatures++;
      const isContour = isContourFeature(f);
      const isIndex = f.properties?.contour_type === 'Index';
      if (isContour) {
        ensureCadLayer(isIndex ? indexLayerName : intermediateLayerName, isIndex ? indexAci : defaultAci);
      } else {
        ensureCadLayer(standardLayerName, defaultAci);
      }

      if (f.geometry.type === 'Point') {
        const raw = f.geometry.coordinates as LonLat;
        const [x, y] = projectLonLatToCRS(raw, crs);
        const z = resolveZ(f, raw);
        trackPoint(x, y, z);

        if (includeLabels) {
          const text = getFeatureLabelText(f, layer);
          if (text) {
            ensureCadLayer(labelLayerName, 7);
            pendingLabels.push({ cadLayer: labelLayerName, x, y, z, text, angleDeg: 0 });
          }
        }
      } else if (f.geometry.type === 'LineString') {
        const coords = f.geometry.coordinates as LonLat[];
        if (!Array.isArray(coords) || coords.length < 2) continue;
        // Fast Z lookup once for constant-elevation contours
        const featureZ = isContour ? resolveZ(f, coords[0]) : NaN;
        const n = coords.length;
        // Sample bounding extents quickly (exact for every vertex)
        for (let k = 0; k < n; k++) {
          const c = coords[k];
          const [x, y] = projectLonLatToCRS(c, crs);
          const z = isContour ? featureZ : resolveZ(f, c);
          trackPoint(x, y, z);
        }

        const contourLabelFeature = isContourLabelTarget(f, layer);
        const emitLineLabel = contourLabelFeature
          ? includeContourLabels && (!isContour || isIndex || !hasIndexContours)
          : includeLabels;
        if (emitLineLabel) {
          const text = getFeatureLabelText(f, layer);
          if (text) {
            const midIdx = n >> 1;
            const c0 = coords[Math.max(0, midIdx - 1)];
            const c1 = coords[Math.min(n - 1, midIdx)];
            const [x0, y0] = projectLonLatToCRS(c0, crs);
            const [x1, y1] = projectLonLatToCRS(c1, crs);
            const z0 = isContour ? featureZ : resolveZ(f, c0);
            const z1 = isContour ? featureZ : resolveZ(f, c1);
            let angleDeg = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;
            if (angleDeg > 90) angleDeg -= 180;
            if (angleDeg <= -90) angleDeg += 180;
            ensureCadLayer(labelLayerName, isContour ? indexAci : 7);
            pendingLabels.push({
              cadLayer: labelLayerName,
              x: (x0 + x1) * 0.5,
              y: (y0 + y1) * 0.5,
              z: (z0 + z1) * 0.5,
              text,
              angleDeg,
            });
          }
        }
      } else if (f.geometry.type === 'Polygon') {
        const rings = f.geometry.coordinates as LonLat[][];
        if (!Array.isArray(rings) || rings.length === 0) continue;

        let centroidX = 0;
        let centroidY = 0;
        let centroidZ = 0;
        let outerCount = 0;

        for (let ringIdx = 0; ringIdx < rings.length; ringIdx++) {
          const ring = rings[ringIdx];
          if (!Array.isArray(ring) || ring.length < 3) continue;
          const first = ring[0];
          const last = ring[ring.length - 1];
          const isClosedDup =
            ring.length > 3 &&
            Math.abs(first[0] - last[0]) < 1e-11 &&
            Math.abs(first[1] - last[1]) < 1e-11;
          const limit = isClosedDup ? ring.length - 1 : ring.length;
          if (limit < 3) continue;
          for (let k = 0; k < limit; k++) {
            const c = ring[k];
            const [x, y] = projectLonLatToCRS(c, crs);
            const z = resolveZ(f, c);
            trackPoint(x, y, z);
            if (ringIdx === 0) {
              centroidX += x;
              centroidY += y;
              centroidZ += z;
              outerCount++;
            }
          }
        }

        if (includeLabels && outerCount > 0) {
          const text = getFeatureLabelText(f, layer);
          if (text) {
            ensureCadLayer(labelLayerName, 7);
            pendingLabels.push({
              cadLayer: labelLayerName,
              x: centroidX / outerCount,
              y: centroidY / outerCount,
              z: centroidZ / outerCount,
              text,
              angleDeg: 0,
            });
          }
        }
      }
    }
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    minZ = 0;
    maxX = 0;
    maxY = 0;
    maxZ = 0;
  }

  const spanX = Math.max(0, maxX - minX);
  const spanY = Math.max(0, maxY - minY);
  const diag = Math.hypot(spanX, spanY);
  const textHeight =
    diag > 0
      ? Math.max(crsUnits === 'degrees' ? 0.00004 : 0.5, diag * 0.0075)
      : crsUnits === 'degrees'
        ? 0.0001
        : 5;

  return {
    vectorLayers,
    layerPlans,
    cadLayers: Array.from(cadLayerMap.values()),
    pendingLabels,
    minX,
    minY,
    minZ,
    maxX,
    maxY,
    maxZ,
    totalFeatures,
    crs,
    coordDecimals,
    zUnit,
    zFactor,
    measurement,
    include3DElevation,
    textHeight,
  };
}

function buildDXFHeaderAndTables(plan: PreparedDXFPlan): string {
  const { minX, minY, minZ, maxX, maxY, maxZ, coordDecimals, measurement, cadLayers } = plan;
  const parts: string[] = [
    '0\r\nSECTION\r\n2\r\nHEADER\r\n',
    '9\r\n$ACADVER\r\n1\r\nAC1009\r\n',
    `9\r\n$MEASUREMENT\r\n70\r\n${measurement}\r\n`,
    `9\r\n$EXTMIN\r\n10\r\n${fmtNum(minX, coordDecimals)}\r\n20\r\n${fmtNum(minY, coordDecimals)}\r\n30\r\n${fmtNum(minZ, 3)}\r\n`,
    `9\r\n$EXTMAX\r\n10\r\n${fmtNum(maxX, coordDecimals)}\r\n20\r\n${fmtNum(maxY, coordDecimals)}\r\n30\r\n${fmtNum(maxZ, 3)}\r\n`,
    '0\r\nENDSEC\r\n',
    '0\r\nSECTION\r\n2\r\nTABLES\r\n',
    '0\r\nTABLE\r\n2\r\nLTYPE\r\n70\r\n1\r\n0\r\nLTYPE\r\n2\r\nCONTINUOUS\r\n70\r\n0\r\n3\r\nSolid line\r\n72\r\n65\r\n73\r\n0\r\n40\r\n0.0\r\n0\r\nENDTAB\r\n',
    `0\r\nTABLE\r\n2\r\nLAYER\r\n70\r\n${cadLayers.length + 1}\r\n`,
    '0\r\nLAYER\r\n2\r\n0\r\n70\r\n0\r\n62\r\n7\r\n6\r\nCONTINUOUS\r\n',
  ];
  for (const cl of cadLayers) {
    parts.push(`0\r\nLAYER\r\n2\r\n${cl.name}\r\n70\r\n0\r\n62\r\n${cl.aci}\r\n6\r\nCONTINUOUS\r\n`);
  }
  parts.push('0\r\nENDTAB\r\n0\r\nENDSEC\r\n0\r\nSECTION\r\n2\r\nENTITIES\r\n');
  return parts.join('');
}

function appendFeatureToChunk(
  f: GeoFeature,
  lp: LayerCadPlan,
  plan: PreparedDXFPlan,
  chunkParts: string[]
): number {
  const { crs, coordDecimals, include3DElevation, zFactor } = plan;
  const isContour = isContourFeature(f);
  const isIndex = f.properties?.contour_type === 'Index';
  const cadLayer = isContour
    ? isIndex
      ? lp.indexLayerName
      : lp.intermediateLayerName
    : lp.standardLayerName;

  const resolveZ = (rawCoord?: LonLat | number[]): number => {
    if (!include3DElevation) return 0;
    const elevM = extractFeatureElevationM(f, rawCoord);
    if (elevM === null || !Number.isFinite(elevM)) return 0;
    return elevM * zFactor;
  };

  if (f.geometry.type === 'Point') {
    const raw = f.geometry.coordinates as LonLat;
    const [x, y] = projectLonLatToCRS(raw, crs);
    const z = resolveZ(raw);
    chunkParts.push(
      `0\r\nPOINT\r\n8\r\n${cadLayer}\r\n10\r\n${fmtNum(x, coordDecimals)}\r\n20\r\n${fmtNum(y, coordDecimals)}\r\n30\r\n${fmtNum(z, 3)}\r\n`
    );
    return 1;
  }

  if (f.geometry.type === 'LineString') {
    const coords = f.geometry.coordinates as LonLat[];
    if (!Array.isArray(coords) || coords.length < 2) return 0;

    const polyFlags = include3DElevation ? 8 : 0;
    const constantZ = isContour ? resolveZ(coords[0]) : NaN;
    const constantZStr = isContour ? fmtNum(constantZ, 3) : '';
    const firstZStr = isContour ? constantZStr : fmtNum(resolveZ(coords[0]), 3);
    const vtxSuffix = include3DElevation ? '\r\n70\r\n32\r\n' : '\r\n';
    const vtxHeader = `0\r\nVERTEX\r\n8\r\n${cadLayer}\r\n10\r\n`;

    chunkParts.push(
      `0\r\nPOLYLINE\r\n8\r\n${cadLayer}\r\n66\r\n1\r\n10\r\n0.0\r\n20\r\n0.0\r\n30\r\n${firstZStr}\r\n70\r\n${polyFlags}\r\n`
    );

    const n = coords.length;
    for (let k = 0; k < n; k++) {
      const c = coords[k];
      const [x, y] = projectLonLatToCRS(c, crs);
      const zStr = isContour ? constantZStr : fmtNum(resolveZ(c), 3);
      chunkParts.push(
        `${vtxHeader}${fmtNum(x, coordDecimals)}\r\n20\r\n${fmtNum(y, coordDecimals)}\r\n30\r\n${zStr}${vtxSuffix}`
      );
    }

    chunkParts.push(`0\r\nSEQEND\r\n8\r\n${cadLayer}\r\n`);
    return 1;
  }

  if (f.geometry.type === 'Polygon') {
    const rings = f.geometry.coordinates as LonLat[][];
    if (!Array.isArray(rings) || rings.length === 0) return 0;

    const polyFlags = 1 | (include3DElevation ? 8 : 0);
    const vtxSuffix = include3DElevation ? '\r\n70\r\n32\r\n' : '\r\n';
    const vtxHeader = `0\r\nVERTEX\r\n8\r\n${cadLayer}\r\n10\r\n`;
    let emitted = 0;

    for (let ringIdx = 0; ringIdx < rings.length; ringIdx++) {
      const ring = rings[ringIdx];
      if (!Array.isArray(ring) || ring.length < 3) continue;
      const first = ring[0];
      const last = ring[ring.length - 1];
      const isClosedDup =
        ring.length > 3 &&
        Math.abs(first[0] - last[0]) < 1e-11 &&
        Math.abs(first[1] - last[1]) < 1e-11;
      const limit = isClosedDup ? ring.length - 1 : ring.length;
      if (limit < 3) continue;

      const firstZStr = fmtNum(resolveZ(ring[0]), 3);
      chunkParts.push(
        `0\r\nPOLYLINE\r\n8\r\n${cadLayer}\r\n66\r\n1\r\n10\r\n0.0\r\n20\r\n0.0\r\n30\r\n${firstZStr}\r\n70\r\n${polyFlags}\r\n`
      );
      for (let k = 0; k < limit; k++) {
        const c = ring[k];
        const [x, y] = projectLonLatToCRS(c, crs);
        const zStr = fmtNum(resolveZ(c), 3);
        chunkParts.push(
          `${vtxHeader}${fmtNum(x, coordDecimals)}\r\n20\r\n${fmtNum(y, coordDecimals)}\r\n30\r\n${zStr}${vtxSuffix}`
        );
      }
      chunkParts.push(`0\r\nSEQEND\r\n8\r\n${cadLayer}\r\n`);
      emitted++;
    }
    return emitted;
  }

  return 0;
}

function appendLabelsAndFooter(plan: PreparedDXFPlan, chunkParts: string[]): number {
  const { pendingLabels, coordDecimals, textHeight } = plan;
  const textHeightStr = fmtNum(textHeight, coordDecimals);
  let count = 0;
  for (let i = 0; i < pendingLabels.length; i++) {
    const lbl = pendingLabels[i];
    const rotPart = Math.abs(lbl.angleDeg) > 0.05 ? `50\r\n${fmtNum(lbl.angleDeg, 2)}\r\n` : '';
    chunkParts.push(
      `0\r\nTEXT\r\n8\r\n${lbl.cadLayer}\r\n10\r\n${fmtNum(lbl.x, coordDecimals)}\r\n20\r\n${fmtNum(lbl.y, coordDecimals)}\r\n30\r\n${fmtNum(lbl.z, 3)}\r\n40\r\n${textHeightStr}\r\n1\r\n${lbl.text}\r\n${rotPart}`
    );
    count++;
  }
  chunkParts.push('0\r\nENDSEC\r\n0\r\nEOF\r\n');
  return count;
}

function finalizeDXFResult(
  plan: PreparedDXFPlan,
  blobParts: string[],
  entityCount: number
): DXFExportResult {
  let byteLength = 0;
  for (let i = 0; i < blobParts.length; i++) {
    byteLength += blobParts[i].length;
  }
  const blob = new Blob(blobParts, { type: 'application/dxf' });
  // Only materialize a single JS string for small DXFs (< 4 MB) so massive 1,500+ acre exports never hit V8 string limits
  const dxfText = byteLength <= 4_000_000 ? blobParts.join('') : '';
  return {
    dxfText,
    blob,
    byteLength,
    layerCount: plan.vectorLayers.length,
    featureCount: plan.totalFeatures,
    entityCount,
    cadLayerNames: plan.cadLayers.map((c) => c.name),
    crs: plan.crs,
    zUnit: plan.zUnit,
  };
}

/**
 * Synchronous chunked-Blob AutoCAD R12 DXF serializer.
 * Safely handles multi-million-vertex contour layers without giant JS array/string OOM errors.
 */
export function exportLayersToDXF(
  layers: GISLayer[],
  options: DXFExportOptions
): DXFExportResult {
  const plan = prepareDXFPlan(layers, options);
  const blobParts: string[] = [buildDXFHeaderAndTables(plan)];
  let chunkParts: string[] = [];
  let entityCount = 0;

  const flushChunk = () => {
    if (chunkParts.length > 0) {
      blobParts.push(chunkParts.join(''));
      chunkParts = [];
    }
  };

  for (let pi = 0; pi < plan.layerPlans.length; pi++) {
    const lp = plan.layerPlans[pi];
    const feats = lp.layer.features ?? [];
    for (let fi = 0; fi < feats.length; fi++) {
      entityCount += appendFeatureToChunk(feats[fi], lp, plan, chunkParts);
      if (chunkParts.length >= 4096) {
        flushChunk();
      }
    }
  }

  entityCount += appendLabelsAndFooter(plan, chunkParts);
  flushChunk();

  return finalizeDXFResult(plan, blobParts, entityCount);
}

/**
 * Asynchronous streaming AutoCAD R12 DXF serializer with live progress reporting.
 * Yields to the browser between batches so huge 1,500+ acre contour DXF exports keep
 * the UI responsive and never crash with string/memory limits.
 */
export async function exportLayersToDXFAsync(
  layers: GISLayer[],
  options: DXFExportOptions
): Promise<DXFExportResult> {
  const yieldTick = () => new Promise<void>((r) => setTimeout(r, 0));
  options.onProgress?.({ percent: 5, stage: 'Scanning extents & AutoCAD R12 layer table...' });
  await yieldTick();

  const plan = prepareDXFPlan(layers, options);
  options.onProgress?.({
    percent: 20,
    stage: `Streaming ${plan.totalFeatures.toLocaleString()} features to AutoCAD R12 DXF...`,
  });
  await yieldTick();

  const blobParts: string[] = [buildDXFHeaderAndTables(plan)];
  let chunkParts: string[] = [];
  let entityCount = 0;
  let processedFeatures = 0;
  let lastYieldMs = performance.now();

  const flushChunk = () => {
    if (chunkParts.length > 0) {
      blobParts.push(chunkParts.join(''));
      chunkParts = [];
    }
  };

  for (let pi = 0; pi < plan.layerPlans.length; pi++) {
    const lp = plan.layerPlans[pi];
    const feats = lp.layer.features ?? [];
    for (let fi = 0; fi < feats.length; fi++) {
      entityCount += appendFeatureToChunk(feats[fi], lp, plan, chunkParts);
      processedFeatures++;
      if (chunkParts.length >= 4096) {
        flushChunk();
      }
      if ((processedFeatures & 127) === 0 && performance.now() - lastYieldMs > 32) {
        flushChunk();
        const pct = 20 + Math.round((processedFeatures / Math.max(1, plan.totalFeatures)) * 72);
        options.onProgress?.({
          percent: pct,
          stage: `Writing DXF entities (${processedFeatures.toLocaleString()} / ${plan.totalFeatures.toLocaleString()})...`,
        });
        await yieldTick();
        lastYieldMs = performance.now();
      }
    }
  }

  options.onProgress?.({ percent: 95, stage: 'Writing TEXT labels & packaging DXF file...' });
  entityCount += appendLabelsAndFooter(plan, chunkParts);
  flushChunk();
  await yieldTick();

  const result = finalizeDXFResult(plan, blobParts, entityCount);
  options.onProgress?.({ percent: 100, stage: 'DXF export complete' });
  return result;
}
