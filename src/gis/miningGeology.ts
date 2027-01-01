/**
 * Mining & Geology Engine (modeled on Carlson Geology / StrataCalc)
 *
 * Provides:
 * - Drillhole collar, stratigraphic interval, and quality assay data model
 * - Flexible CSV/TSV parser (combined table OR separate collar + strata/assay tables)
 * - CRS projection (WGS84, UTM, State Plane, custom PROJ4) via projectionEngine
 * - Drillhole QA validation (overlaps, negative thicknesses, missing collars, outliers)
 * - Multi-seam interpolation engine:
 *     * Delaunay Triangulation (TIN)
 *     * Inverse Distance Weighted (IDW)
 *     * Polynomial Trend Surface (2nd-order Least Squares)
 *     * Ordinary Kriging (Spherical Variogram)
 * - Batch generation of Structural Grids (Top, Bottom, Thickness/Isopach, Overburden,
 *   Interburden, Strip Ratio) and Quality Attribute Grids (Ash, Sulfur, BTU, Moisture, etc.)
 * - Geological conformance (non-crossing strata & pinch-out modeling)
 * - Automated isopach / structure / quality vector contour generation
 * - Sample multi-seam coal basin dataset generator (explicitly user-triggered)
 */

import Delaunator from 'delaunator';
import type {
  BBox,
  CropPolygonMask,
  CRSDefinition,
  ElevationGridData,
  GeoFeature,
  GISLayer,
  LonLat,
  TerrainShaderMode,
  UnitsSystem,
} from './types';
import { createDEMLayerFromGrid, sampleElevationGridAt } from './demCompare';
import { generateContours3DEP } from './elevation';
import { pointInCropMask } from './polygonCrop';
import { projectToWGS84 } from './projectionEngine';

export const FT_TO_M = 0.3048;
export const M_TO_FT = 1 / 0.3048;
export const SQM_TO_ACRES = 1 / 4046.8564224;
export const CBM_TO_BCY = 1.3079506193;
export const METRIC_TONNE_TO_SHORT_TON = 1.1023113109;

export interface DrillholeCollar {
  holeId: string;
  lon: number;
  lat: number;
  easting?: number;
  northing?: number;
  /** Surface collar elevation in METERS */
  collarElevM: number;
  /** Total drilled depth in METERS */
  totalDepthM: number;
  crs: string;
  notes?: string;
}

export interface StrataInterval {
  id: string;
  holeId: string;
  strataName: string;
  isKeyStrata: boolean;
  /** Depth below collar in METERS */
  fromDepthM: number;
  toDepthM: number;
  /** Absolute elevations in METERS */
  topElevM: number;
  bottomElevM: number;
  /** Vertical thickness in METERS */
  thicknessM: number;
  /** Specific gravity (g/cm³, e.g. ~1.35 for bituminous coal, ~2.65 for limestone/ore) */
  specificGravity?: number;
  /** Arbitrary numeric quality attributes (e.g. ash, sulfur, btu, moisture, volatile_matter) */
  attributes: Record<string, number>;
}

export interface StrataDefinition {
  name: string;
  /** True = target coal/ore seam; False = waste / overburden / interburden / parting */
  isKeyStrata: boolean;
  /** Stratigraphic order index (0 = top/youngest, increasing downward) */
  orderIndex: number;
  color: string;
  defaultSG: number;
  defaultRecoveryPct: number;
  minCutoffThicknessM: number;
}

export interface DrillholeDataset {
  name: string;
  holes: DrillholeCollar[];
  intervals: StrataInterval[];
  strataOrder: StrataDefinition[];
  qualityFields: string[];
  crs: string;
  sourceUnits: 'ft' | 'm';
}

export interface DrillholeValidationIssue {
  severity: 'error' | 'warning';
  holeId: string;
  message: string;
}

export type GeologyInterpolationMethod = 'tin' | 'idw' | 'polynomial' | 'kriging';

export type StrataGridMetricType =
  | 'top-elev'
  | 'bottom-elev'
  | 'thickness'
  | 'overburden'
  | 'interburden'
  | 'strip-ratio';

export interface StrataGridBatchRequest {
  dataset: DrillholeDataset;
  selectedSeams: string[];
  structuralMetrics: StrataGridMetricType[];
  qualityAttributes: string[];
  method: GeologyInterpolationMethod;
  idwPower: number;
  gridSpacingM: number;
  maxGridDim: number;
  modelPinchOuts: boolean;
  enforceNonCrossing: boolean;
  /** Optional loaded surface topography DEM to compute exact Overburden = Topo - SeamTop */
  surfaceTopoGrid?: ElevationGridData | null;
  cropMask?: CropPolygonMask | null;
  generateContours: boolean;
  contourIntervalFtOrM: number;
  units: UnitsSystem;
  /** Ratio SG override when generating strip ratio grid */
  defaultRecoveryPct?: number;
}

export interface GeneratedGeologyGridItem {
  key: string;
  seamName: string;
  metricLabel: string;
  kind: 'structural' | 'quality';
  unitLabel: string;
  grid: ElevationGridData;
  layer: GISLayer;
  contourLayer?: GISLayer;
  stats: {
    validCells: number;
    minVal: number;
    maxVal: number;
    meanVal: number;
  };
}

export interface StrataGridBatchResult {
  items: GeneratedGeologyGridItem[];
  layers: GISLayer[];
  bbox: BBox;
  summary: string;
}

export interface CsvColumnMapping {
  holeId: string;
  x: string;
  y: string;
  collarElev: string;
  totalDepth?: string;
  strataName: string;
  fromDepth?: string;
  toDepth?: string;
  topElev?: string;
  bottomElev?: string;
  thickness?: string;
  specificGravity?: string;
  qualityColumns: string[];
}

const STRATA_PALETTE = [
  '#f59e0b',
  '#10b981',
  '#38bdf8',
  '#a855f7',
  '#f43f5e',
  '#eab308',
  '#14b8a6',
  '#fb923c',
  '#6366f1',
  '#84cc16',
];

const WASTE_REGEX = /\b(overburden|ob|topsoil|soil|shale|sandstone|siltstone|clay|mudstone|parting|interburden|waste|fill|alluvium|slate|limestone_waste|roof|floor)\b/i;

export function inferIsKeyStrata(name: string): boolean {
  if (!name.trim()) return false;
  if (/\b(coal|seam|ore|vein|bed|kittanning|freeport|pittsburgh|pocahontas|clarion|brookville|mercer|elkhorn|hazard|harlan|splint|alma|cedar|eagle|sewell|beckley|fireclay|rider|bench|zone)\b/i.test(name)) {
    return true;
  }
  return !WASTE_REGEX.test(name);
}

/** Parse delimited text (CSV / TSV / semicolon) with quote handling */
export function parseDelimitedTable(rawText: string): { headers: string[]; rows: string[][] } {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };

  const first = lines[0];
  const commaCount = (first.match(/,/g) ?? []).length;
  const tabCount = (first.match(/\t/g) ?? []).length;
  const semiCount = (first.match(/;/g) ?? []).length;
  const delim = tabCount > commaCount && tabCount >= semiCount ? '\t' : semiCount > commaCount ? ';' : ',';

  const splitLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delim && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitLine(lines[0]).map((h) => h.replace(/^\uFEFF/, '').trim());
  const rows: string[][] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = splitLine(lines[i]);
    if (cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  }
  return { headers, rows };
}

/** Auto-detect column mapping from CSV headers */
export function autoDetectDrillholeMapping(headers: string[]): CsvColumnMapping {
  const findCol = (patterns: RegExp[]): string => {
    for (const pat of patterns) {
      const hit = headers.find((h) => pat.test(h.trim()));
      if (hit) return hit;
    }
    return '';
  };

  const holeId = findCol([/^(hole[_\s-]?id|dh[_\s-]?id|bh[_\s-]?id|drillhole|borehole|hole|id|name)$/i, /hole/i]);
  const x = findCol([/^(lon|longitude|x|easting|east|utm_e|sp_e)$/i, /east|lon/i]);
  const y = findCol([/^(lat|latitude|y|northing|north|utm_n|sp_n)$/i, /north|lat/i]);
  const collarElev = findCol([/^(collar[_\s-]?elev|surface[_\s-]?elev|collar[_\s-]?z|elev|elevation|z|surf_el|collar)$/i, /collar|elev/i]);
  const totalDepth = findCol([/^(total[_\s-]?depth|td|depth[_\s-]?total|max[_\s-]?depth|eoh)$/i]);
  const strataName = findCol([/^(seam|strata|stratum|lithology|lith|unit|horizon|formation|bed|layer)$/i, /seam|strat|lith/i]);
  const fromDepth = findCol([/^(from|from[_\s-]?depth|top[_\s-]?depth|depth[_\s-]?from|start[_\s-]?depth|depth[_\s-]?top)$/i]);
  const toDepth = findCol([/^(to|to[_\s-]?depth|bottom[_\s-]?depth|bot[_\s-]?depth|depth[_\s-]?to|end[_\s-]?depth)$/i]);
  const topElev = findCol([/^(top[_\s-]?elev|roof[_\s-]?elev|top[_\s-]?z|roof)$/i]);
  const bottomElev = findCol([/^(bot[_\s-]?elev|bottom[_\s-]?elev|floor[_\s-]?elev|bot[_\s-]?z|floor)$/i]);
  const thickness = findCol([/^(thick|thickness|thk|seam[_\s-]?thick|height)$/i]);
  const specificGravity = findCol([/^(sg|specific[_\s-]?gravity|density|spgr|sp[_\s-]?gr)$/i]);

  const reserved = new Set(
    [
      holeId,
      x,
      y,
      collarElev,
      totalDepth,
      strataName,
      fromDepth,
      toDepth,
      topElev,
      bottomElev,
      thickness,
      specificGravity,
    ].filter(Boolean)
  );

  const qualityColumns = headers.filter((h) => {
    if (reserved.has(h)) return false;
    if (/^(notes?|comments?|desc|description|type|key|is_key|crs|datum)$/i.test(h)) return false;
    return true;
  });

  return {
    holeId,
    x,
    y,
    collarElev,
    totalDepth: totalDepth || undefined,
    strataName,
    fromDepth: fromDepth || undefined,
    toDepth: toDepth || undefined,
    topElev: topElev || undefined,
    bottomElev: bottomElev || undefined,
    thickness: thickness || undefined,
    specificGravity: specificGravity || undefined,
    qualityColumns,
  };
}

/** Build a DrillholeDataset from a combined CSV/TSV table or separate Collar + Strata tables */
export function buildDrillholeDatasetFromTables(opts: {
  datasetName: string;
  combinedTable?: { headers: string[]; rows: string[][] };
  collarTable?: { headers: string[]; rows: string[][] };
  strataTable?: { headers: string[]; rows: string[][] };
  mapping: CsvColumnMapping;
  crs: string;
  verticalUnit: 'ft' | 'm';
  customCrsList?: CRSDefinition[];
}): DrillholeDataset {
  const { datasetName, mapping, crs, verticalUnit, customCrsList } = opts;
  const toM = verticalUnit === 'ft' ? FT_TO_M : 1;

  const holesMap = new Map<string, DrillholeCollar>();
  const intervals: StrataInterval[] = [];
  const discoveredQualities = new Set<string>();

  const parseNum = (val: string | undefined): number => {
    if (!val) return Number.NaN;
    const cleaned = val.replace(/[,%$]/g, '').trim();
    if (!cleaned) return Number.NaN;
    return Number(cleaned);
  };

  const toLonLat = (rawX: number, rawY: number): LonLat => {
    if (crs === 'EPSG:4326' || (Math.abs(rawX) <= 180 && Math.abs(rawY) <= 90 && crs.toUpperCase().includes('4326'))) {
      return [rawX, rawY];
    }
    const projected = projectToWGS84([rawX, rawY], crs, customCrsList);
    if (projected && Number.isFinite(projected[0]) && Number.isFinite(projected[1])) {
      return projected;
    }
    // Fallback if coords already look like lon/lat
    if (Math.abs(rawX) <= 180 && Math.abs(rawY) <= 90) {
      return [rawX, rawY];
    }
    return [rawX, rawY];
  };

  const registerCollar = (
    holeId: string,
    rawX: number,
    rawY: number,
    rawCollarElev: number,
    rawTD: number
  ) => {
    if (!holeId || !Number.isFinite(rawX) || !Number.isFinite(rawY)) return;
    const existing = holesMap.get(holeId);
    const [lon, lat] = toLonLat(rawX, rawY);
    const collarElevM = Number.isFinite(rawCollarElev) ? rawCollarElev * toM : existing?.collarElevM ?? 0;
    const totalDepthM = Number.isFinite(rawTD) ? rawTD * toM : existing?.totalDepthM ?? 0;
    if (!existing) {
      holesMap.set(holeId, {
        holeId,
        lon,
        lat,
        easting: crs !== 'EPSG:4326' ? rawX : undefined,
        northing: crs !== 'EPSG:4326' ? rawY : undefined,
        collarElevM,
        totalDepthM,
        crs,
      });
    } else if (totalDepthM > existing.totalDepthM) {
      existing.totalDepthM = totalDepthM;
    }
  };

  // Step 1: Parse separate collar table if provided
  if (opts.collarTable) {
    const idx = Object.fromEntries(opts.collarTable.headers.map((h, i) => [h, i]));
    for (const row of opts.collarTable.rows) {
      const holeId = (row[idx[mapping.holeId]] ?? '').trim();
      const rawX = parseNum(row[idx[mapping.x]]);
      const rawY = parseNum(row[idx[mapping.y]]);
      const rawElev = parseNum(row[idx[mapping.collarElev]]);
      const rawTD = mapping.totalDepth ? parseNum(row[idx[mapping.totalDepth]]) : Number.NaN;
      registerCollar(holeId, rawX, rawY, rawElev, rawTD);
    }
  }

  // Step 2: Parse strata rows (from combinedTable or strataTable)
  const srcTable = opts.strataTable ?? opts.combinedTable;
  if (srcTable) {
    const idx = Object.fromEntries(srcTable.headers.map((h, i) => [h, i]));
    let rowCounter = 0;

    for (const row of srcTable.rows) {
      rowCounter++;
      const holeId = (row[idx[mapping.holeId]] ?? '').trim();
      if (!holeId) continue;

      if (!opts.collarTable) {
        const rawX = parseNum(row[idx[mapping.x]]);
        const rawY = parseNum(row[idx[mapping.y]]);
        const rawElev = parseNum(row[idx[mapping.collarElev]]);
        const rawTD = mapping.totalDepth ? parseNum(row[idx[mapping.totalDepth]]) : Number.NaN;
        registerCollar(holeId, rawX, rawY, rawElev, rawTD);
      }

      const collar = holesMap.get(holeId);
      if (!collar) continue;

      const strataName = (row[idx[mapping.strataName]] ?? '').trim();
      if (!strataName) continue;

      const rawFrom = mapping.fromDepth ? parseNum(row[idx[mapping.fromDepth]]) : Number.NaN;
      const rawTo = mapping.toDepth ? parseNum(row[idx[mapping.toDepth]]) : Number.NaN;
      const rawTopEl = mapping.topElev ? parseNum(row[idx[mapping.topElev]]) : Number.NaN;
      const rawBotEl = mapping.bottomElev ? parseNum(row[idx[mapping.bottomElev]]) : Number.NaN;
      const rawThk = mapping.thickness ? parseNum(row[idx[mapping.thickness]]) : Number.NaN;

      let fromDepthM = Number.isFinite(rawFrom) ? rawFrom * toM : Number.NaN;
      let toDepthM = Number.isFinite(rawTo) ? rawTo * toM : Number.NaN;
      let topElevM = Number.isFinite(rawTopEl) ? rawTopEl * toM : Number.NaN;
      let bottomElevM = Number.isFinite(rawBotEl) ? rawBotEl * toM : Number.NaN;
      let thicknessM = Number.isFinite(rawThk) ? rawThk * toM : Number.NaN;

      // Resolve any combination of (from/to depth), (top/bottom elev), and (thickness)
      if (!Number.isFinite(topElevM) && Number.isFinite(fromDepthM)) {
        topElevM = collar.collarElevM - fromDepthM;
      }
      if (!Number.isFinite(bottomElevM) && Number.isFinite(toDepthM)) {
        bottomElevM = collar.collarElevM - toDepthM;
      }
      if (!Number.isFinite(fromDepthM) && Number.isFinite(topElevM)) {
        fromDepthM = collar.collarElevM - topElevM;
      }
      if (!Number.isFinite(toDepthM) && Number.isFinite(bottomElevM)) {
        toDepthM = collar.collarElevM - bottomElevM;
      }
      if (!Number.isFinite(toDepthM) && Number.isFinite(fromDepthM) && Number.isFinite(thicknessM)) {
        toDepthM = fromDepthM + thicknessM;
        bottomElevM = collar.collarElevM - toDepthM;
      }
      if (!Number.isFinite(bottomElevM) && Number.isFinite(topElevM) && Number.isFinite(thicknessM)) {
        bottomElevM = topElevM - thicknessM;
        toDepthM = collar.collarElevM - bottomElevM;
      }
      if (!Number.isFinite(thicknessM) && Number.isFinite(toDepthM) && Number.isFinite(fromDepthM)) {
        thicknessM = toDepthM - fromDepthM;
      }
      if (!Number.isFinite(thicknessM) && Number.isFinite(topElevM) && Number.isFinite(bottomElevM)) {
        thicknessM = topElevM - bottomElevM;
      }

      if (!Number.isFinite(fromDepthM) || !Number.isFinite(toDepthM)) continue;

      if (toDepthM > collar.totalDepthM) {
        collar.totalDepthM = toDepthM;
      }

      const sgRaw = mapping.specificGravity ? parseNum(row[idx[mapping.specificGravity]]) : Number.NaN;
      const attrs: Record<string, number> = {};
      for (const qCol of mapping.qualityColumns) {
        const qIdx = idx[qCol];
        if (qIdx === undefined) continue;
        const val = parseNum(row[qIdx]);
        if (Number.isFinite(val)) {
          attrs[qCol] = val;
          discoveredQualities.add(qCol);
        }
      }

      intervals.push({
        id: `int-${holeId}-${rowCounter}-${Math.random().toString(36).slice(2, 5)}`,
        holeId,
        strataName,
        isKeyStrata: inferIsKeyStrata(strataName),
        fromDepthM,
        toDepthM,
        topElevM,
        bottomElevM,
        thicknessM,
        specificGravity: Number.isFinite(sgRaw) && sgRaw > 0 ? sgRaw : undefined,
        attributes: attrs,
      });
    }
  }

  const holes = Array.from(holesMap.values());
  const strataOrder = buildStratigraphicColumn(intervals);

  return {
    name: datasetName,
    holes,
    intervals,
    strataOrder,
    qualityFields: Array.from(discoveredQualities),
    crs,
    sourceUnits: verticalUnit,
  };
}

/** Auto-order unique strata top-to-bottom by average mid-depth across all drillholes */
export function buildStratigraphicColumn(intervals: StrataInterval[]): StrataDefinition[] {
  const stats = new Map<
    string,
    { sumMidDepth: number; count: number; isKey: boolean; sgSum: number; sgCount: number }
  >();

  for (const iv of intervals) {
    const cur = stats.get(iv.strataName) ?? {
      sumMidDepth: 0,
      count: 0,
      isKey: iv.isKeyStrata,
      sgSum: 0,
      sgCount: 0,
    };
    cur.sumMidDepth += (iv.fromDepthM + iv.toDepthM) * 0.5;
    cur.count++;
    if (iv.specificGravity && iv.specificGravity > 0) {
      cur.sgSum += iv.specificGravity;
      cur.sgCount++;
    }
    stats.set(iv.strataName, cur);
  }

  const sorted = Array.from(stats.entries()).sort(
    (a, b) => a[1].sumMidDepth / a[1].count - b[1].sumMidDepth / b[1].count
  );

  return sorted.map(([name, st], i) => ({
    name,
    isKeyStrata: st.isKey,
    orderIndex: i,
    color: st.isKey ? STRATA_PALETTE[i % STRATA_PALETTE.length] : '#64748b',
    defaultSG: st.sgCount > 0 ? Number((st.sgSum / st.sgCount).toFixed(2)) : st.isKey ? 1.35 : 2.35,
    defaultRecoveryPct: st.isKey ? 85 : 100,
    minCutoffThicknessM: st.isKey ? 0.4572 : 0, // default 1.5 ft cutoff for seams
  }));
}

/** Run Carlson-style Drillhole QA validation checks */
export function validateDrillholeDataset(dataset: DrillholeDataset): DrillholeValidationIssue[] {
  const issues: DrillholeValidationIssue[] = [];
  const holeMap = new Map<string, DrillholeCollar>();

  for (const h of dataset.holes) {
    if (holeMap.has(h.holeId)) {
      issues.push({
        severity: 'error',
        holeId: h.holeId,
        message: 'Duplicate drillhole collar ID detected.',
      });
    }
    holeMap.set(h.holeId, h);
    if (!Number.isFinite(h.lon) || !Number.isFinite(h.lat) || Math.abs(h.lon) > 180 || Math.abs(h.lat) > 90) {
      issues.push({
        severity: 'error',
        holeId: h.holeId,
        message: 'Invalid projected WGS84 collar coordinates (check CRS selection).',
      });
    }
    if (!Number.isFinite(h.collarElevM)) {
      issues.push({
        severity: 'error',
        holeId: h.holeId,
        message: 'Missing collar elevation.',
      });
    }
  }

  const byHole = new Map<string, StrataInterval[]>();
  for (const iv of dataset.intervals) {
    if (!holeMap.has(iv.holeId)) {
      issues.push({
        severity: 'error',
        holeId: iv.holeId,
        message: `Strata interval "${iv.strataName}" references missing collar ID.`,
      });
      continue;
    }
    if (iv.thicknessM < 0 || iv.toDepthM < iv.fromDepthM) {
      issues.push({
        severity: 'error',
        holeId: iv.holeId,
        message: `Negative thickness (${iv.thicknessM.toFixed(2)} m) in "${iv.strataName}".`,
      });
    }
    for (const [k, v] of Object.entries(iv.attributes)) {
      if (/ash|sulfur|moisture|volatile/i.test(k) && (v < 0 || v > 100)) {
        issues.push({
          severity: 'warning',
          holeId: iv.holeId,
          message: `Quality "${k}" = ${v} in "${iv.strataName}" is outside 0–100%.`,
        });
      }
    }
    const list = byHole.get(iv.holeId) ?? [];
    list.push(iv);
    byHole.set(iv.holeId, list);
  }

  for (const [holeId, list] of byHole.entries()) {
    const sorted = [...list].sort((a, b) => a.fromDepthM - b.fromDepthM);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const cur = sorted[i];
      if (cur.fromDepthM < prev.toDepthM - 0.01) {
        issues.push({
          severity: 'warning',
          holeId,
          message: `Overlapping intervals: "${prev.strataName}" (to ${prev.toDepthM.toFixed(1)}m) overlaps "${cur.strataName}" (from ${cur.fromDepthM.toFixed(1)}m).`,
        });
      }
    }
  }

  return issues;
}

/** Convert drillhole collars into a first-class GeoJSON Point GISLayer for the 2D/3D map */
export function createDrillholeCollarLayer(
  dataset: DrillholeDataset,
  units: UnitsSystem
): GISLayer {
  const isImp = units === 'imperial';
  const lenFactor = isImp ? M_TO_FT : 1;
  const uSuffix = isImp ? 'ft' : 'm';

  const keySeams = dataset.strataOrder.filter((s) => s.isKeyStrata).map((s) => s.name);
  const byHole = new Map<string, StrataInterval[]>();
  for (const iv of dataset.intervals) {
    const arr = byHole.get(iv.holeId) ?? [];
    arr.push(iv);
    byHole.set(iv.holeId, arr);
  }

  const features: GeoFeature[] = dataset.holes.map((h) => {
    const holeInts = byHole.get(h.holeId) ?? [];
    const props: Record<string, string | number | boolean | null> = {
      hole_id: h.holeId,
      name: h.holeId,
      [`collar_elev_${uSuffix}`]: Number((h.collarElevM * lenFactor).toFixed(2)),
      [`total_depth_${uSuffix}`]: Number((h.totalDepthM * lenFactor).toFixed(2)),
      strata_count: holeInts.length,
    };

    for (const seam of keySeams) {
      const seamInts = holeInts.filter((x) => x.strataName === seam);
      const totalThk = seamInts.reduce((s, x) => s + Math.max(0, x.thicknessM), 0);
      const cleanKey = seam.toLowerCase().replace(/[^a-z0-9]+/g, '_');
      props[`${cleanKey}_thk_${uSuffix}`] = Number((totalThk * lenFactor).toFixed(2));
    }

    return {
      id: `dh-${h.holeId}-${Math.random().toString(36).slice(2, 5)}`,
      geometry: { type: 'Point', coordinates: [h.lon, h.lat] },
      properties: props,
    };
  });

  const bbox = computeDrillholesBBox(dataset.holes);

  return {
    id: `drillholes-${Date.now()}`,
    name: `${dataset.name} — Drillhole Collars`,
    kind: 'vector',
    group: 'Mining & Geology',
    visible: true,
    opacity: 1,
    blendMode: 'source-over',
    crs: 'EPSG:4326',
    format: 'Drillhole Collars',
    geometryType: 'Point',
    features,
    bounds: bbox ?? undefined,
    symbology: {
      mode: 'single',
      strokeColor: '#0f172a',
      fillColor: '#f59e0b',
      fillOpacity: 1,
      strokeWidth: 2,
      pointRadius: 6,
      labelField: 'hole_id',
      showLabels: true,
      rules: [],
    },
    metadata: {
      'Drillhole Dataset': dataset.name,
      'Total Holes': String(dataset.holes.length),
      'Key Seams': keySeams.join(', '),
    },
  };
}

export function computeDrillholesBBox(holes: DrillholeCollar[], padRatio = 0.08): BBox | null {
  if (holes.length === 0) return null;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const h of holes) {
    if (!Number.isFinite(h.lon) || !Number.isFinite(h.lat)) continue;
    if (h.lon < minLon) minLon = h.lon;
    if (h.lon > maxLon) maxLon = h.lon;
    if (h.lat < minLat) minLat = h.lat;
    if (h.lat > maxLat) maxLat = h.lat;
  }
  if (!Number.isFinite(minLon)) return null;
  const spanLon = Math.max(0.002, maxLon - minLon);
  const spanLat = Math.max(0.002, maxLat - minLat);
  return {
    minLon: minLon - spanLon * padRatio,
    maxLon: maxLon + spanLon * padRatio,
    minLat: minLat - spanLat * padRatio,
    maxLat: maxLat + spanLat * padRatio,
  };
}

// ============================================================================
// 2D Spatial Interpolation Solvers (TIN, IDW, 2nd-Order Polynomial, Kriging)
// ============================================================================

interface SamplePoint2D {
  x: number; // local easting in meters
  y: number; // local northing in meters
  v: number; // value
}

/** Solve A * x = b using Gaussian elimination with partial pivoting */
function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const a = Math.abs(M[r][col]);
      if (a > maxAbs) {
        maxAbs = a;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / pivot;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];
    for (let j = i + 1; j < n; j++) {
      sum -= M[i][j] * x[j];
    }
    x[i] = sum / M[i][i];
  }
  return x;
}

interface Interpolator2D {
  evaluate: (x: number, y: number) => number;
}

function buildInterpolator(
  points: SamplePoint2D[],
  method: GeologyInterpolationMethod,
  idwPower = 2
): Interpolator2D {
  if (points.length === 0) {
    return { evaluate: () => Number.NaN };
  }
  if (points.length === 1) {
    const val = points[0].v;
    return { evaluate: () => val };
  }

  // Deduplicate nearly identical XY sample locations by averaging their values
  const deduped: SamplePoint2D[] = [];
  for (const p of points) {
    const existing = deduped.find((d) => Math.hypot(d.x - p.x, d.y - p.y) < 0.5);
    if (existing) {
      existing.v = (existing.v + p.v) * 0.5;
    } else {
      deduped.push({ ...p });
    }
  }
  if (deduped.length === 1) {
    const val = deduped[0].v;
    return { evaluate: () => val };
  }

  // 1. Delaunay Triangulation (TIN) with barycentric interpolation + nearest-edge fallback
  if (method === 'tin' && deduped.length >= 3) {
    const coords = new Float64Array(deduped.length * 2);
    for (let i = 0; i < deduped.length; i++) {
      coords[i * 2] = deduped[i].x;
      coords[i * 2 + 1] = deduped[i].y;
    }
    const delaunay = new Delaunator(coords);
    const tris = delaunay.triangles;
    const triBoxes: Array<{
      i0: number;
      i1: number;
      i2: number;
      minX: number;
      maxX: number;
      minY: number;
      maxY: number;
    }> = [];
    for (let t = 0; t < tris.length; t += 3) {
      const i0 = tris[t];
      const i1 = tris[t + 1];
      const i2 = tris[t + 2];
      const p0 = deduped[i0];
      const p1 = deduped[i1];
      const p2 = deduped[i2];
      triBoxes.push({
        i0,
        i1,
        i2,
        minX: Math.min(p0.x, p1.x, p2.x),
        maxX: Math.max(p0.x, p1.x, p2.x),
        minY: Math.min(p0.y, p1.y, p2.y),
        maxY: Math.max(p0.y, p1.y, p2.y),
      });
    }

    return {
      evaluate: (x: number, y: number): number => {
        for (let k = 0; k < triBoxes.length; k++) {
          const tb = triBoxes[k];
          if (x < tb.minX - 1e-6 || x > tb.maxX + 1e-6 || y < tb.minY - 1e-6 || y > tb.maxY + 1e-6) {
            continue;
          }
          const a = deduped[tb.i0];
          const b = deduped[tb.i1];
          const c = deduped[tb.i2];
          const det = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
          if (Math.abs(det) < 1e-10) continue;
          const l1 = ((b.y - c.y) * (x - c.x) + (c.x - b.x) * (y - c.y)) / det;
          const l2 = ((c.y - a.y) * (x - c.x) + (a.x - c.x) * (y - c.y)) / det;
          const l3 = 1 - l1 - l2;
          if (l1 >= -1e-5 && l2 >= -1e-5 && l3 >= -1e-5) {
            return l1 * a.v + l2 * b.v + l3 * c.v;
          }
        }
        return Number.NaN; // Strictly inside convex hull for TIN
      },
    };
  }

  // 2. Polynomial Trend Surface (2nd-Order Least Squares: c0 + c1*x + c2*y + c3*x^2 + c4*x*y + c5*y^2)
  if (method === 'polynomial' && deduped.length >= 6) {
    let meanX = 0;
    let meanY = 0;
    for (const p of deduped) {
      meanX += p.x;
      meanY += p.y;
    }
    meanX /= deduped.length;
    meanY /= deduped.length;
    let scale = 1;
    for (const p of deduped) {
      scale = Math.max(scale, Math.abs(p.x - meanX), Math.abs(p.y - meanY));
    }

    const nTerms = 6;
    const AtA = Array.from({ length: nTerms }, () => new Array<number>(nTerms).fill(0));
    const Atb = new Array<number>(nTerms).fill(0);

    for (const p of deduped) {
      const nx = (p.x - meanX) / scale;
      const ny = (p.y - meanY) / scale;
      const row = [1, nx, ny, nx * nx, nx * ny, ny * ny];
      for (let r = 0; r < nTerms; r++) {
        Atb[r] += row[r] * p.v;
        for (let c = 0; c < nTerms; c++) {
          AtA[r][c] += row[r] * row[c];
        }
      }
    }
    // Small ridge regularization for numerical stability
    for (let i = 1; i < nTerms; i++) AtA[i][i] += 1e-6;
    const coeffs = solveLinearSystem(AtA, Atb);
    if (coeffs) {
      return {
        evaluate: (x: number, y: number): number => {
          const nx = (x - meanX) / scale;
          const ny = (y - meanY) / scale;
          return (
            coeffs[0] +
            coeffs[1] * nx +
            coeffs[2] * ny +
            coeffs[3] * nx * nx +
            coeffs[4] * nx * ny +
            coeffs[5] * ny * ny
          );
        },
      };
    }
  }

  // 3. Ordinary Kriging with Spherical Variogram (falls back cleanly to IDW if >120 holes or singular)
  if (method === 'kriging' && deduped.length >= 3 && deduped.length <= 120) {
    const n = deduped.length;
    // Estimate empirical variance (sill) and range from sample distances
    let meanV = 0;
    for (const p of deduped) meanV += p.v;
    meanV /= n;
    let variance = 0;
    for (const p of deduped) variance += (p.v - meanV) * (p.v - meanV);
    const sill = Math.max(1e-4, variance / Math.max(1, n - 1));
    const nugget = sill * 0.04;

    let maxDist = 1;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const d = Math.hypot(deduped[i].x - deduped[j].x, deduped[i].y - deduped[j].y);
        if (d > maxDist) maxDist = d;
      }
    }
    const range = Math.max(10, maxDist * 0.65);

    const covariance = (h: number): number => {
      if (h <= 1e-6) return sill;
      if (h >= range) return 0;
      const hr = h / range;
      const gamma = nugget + (sill - nugget) * (1.5 * hr - 0.5 * hr * hr * hr);
      return Math.max(0, sill - gamma);
    };

    // Build (n+1)x(n+1) Kriging matrix K and invert via solving n+1 RHS?
    // Even cleaner: compute K^-1 * v_ext once (dual kriging formulation!) so evaluating any grid cell is O(n)!
    const m = n + 1;
    const K = Array.from({ length: m }, () => new Array<number>(m).fill(0));
    const rhs = new Array<number>(m).fill(0);

    for (let i = 0; i < n; i++) {
      rhs[i] = deduped[i].v;
      K[i][n] = 1;
      K[n][i] = 1;
      for (let j = 0; j < n; j++) {
        const d = Math.hypot(deduped[i].x - deduped[j].x, deduped[i].y - deduped[j].y);
        K[i][j] = covariance(d) + (i === j ? 1e-5 * sill : 0);
      }
    }
    K[n][n] = 0;
    rhs[n] = 0;

    // Dual Kriging weights: K * alpha = [v_1..v_n, 0]^T => z*(x) = sum(alpha_i * cov(x, x_i)) + alpha_n
    const alpha = solveLinearSystem(K, rhs);
    if (alpha) {
      return {
        evaluate: (x: number, y: number): number => {
          let sum = alpha[n];
          for (let i = 0; i < n; i++) {
            const d = Math.hypot(x - deduped[i].x, y - deduped[i].y);
            sum += alpha[i] * covariance(d);
          }
          return sum;
        },
      };
    }
  }

  // 4. Inverse Distance Weighted (IDW) — default & universal fallback
  const pwr = Math.max(0.5, Math.min(6, idwPower));
  return {
    evaluate: (x: number, y: number): number => {
      let wSum = 0;
      let vSum = 0;
      for (let i = 0; i < deduped.length; i++) {
        const d = Math.hypot(x - deduped[i].x, y - deduped[i].y);
        if (d < 0.25) return deduped[i].v;
        const w = 1 / Math.pow(d, pwr);
        wSum += w;
        vSum += w * deduped[i].v;
      }
      return wSum > 0 ? vSum / wSum : Number.NaN;
    },
  };
}

/**
 * Carlson StrataCalc Batch Grid Generator:
 * Generates multi-seam structural grids (Top, Bottom, Thickness/Isopach, Overburden,
 * Interburden, Strip Ratio) and quality attribute grids (Ash, Sulfur, BTU, etc.)
 * as native TopoPress GIS ElevationGridData raster layers (+ optional contours).
 */
export async function generateStrataAndQualityGrids(
  req: StrataGridBatchRequest
): Promise<StrataGridBatchResult> {
  const {
    dataset,
    selectedSeams,
    structuralMetrics,
    qualityAttributes,
    method,
    idwPower,
    gridSpacingM,
    maxGridDim,
    modelPinchOuts,
    enforceNonCrossing,
    surfaceTopoGrid,
    cropMask,
    generateContours,
    contourIntervalFtOrM,
    units,
    defaultRecoveryPct = 85,
  } = req;

  if (dataset.holes.length < 2) {
    throw new Error('At least 2 drillholes are required to generate geology grids.');
  }
  if (selectedSeams.length === 0) {
    throw new Error('Select at least one seam/stratum to model.');
  }
  if (structuralMetrics.length === 0 && qualityAttributes.length === 0) {
    throw new Error('Select at least one structural grid or quality attribute to generate.');
  }

  const baseBBox = cropMask?.bbox ?? computeDrillholesBBox(dataset.holes, 0.08);
  if (!baseBBox) {
    throw new Error('Unable to compute spatial extent from drillhole collars.');
  }

  const midLat = (baseBBox.minLat + baseBBox.maxLat) * 0.5;
  const midLon = (baseBBox.minLon + baseBBox.maxLon) * 0.5;
  const mPerDegLat = 111132.92;
  const mPerDegLon = Math.max(1000, 111319.49 * Math.cos((midLat * Math.PI) / 180));

  const toLocalXY = (lon: number, lat: number): [number, number] => [
    (lon - midLon) * mPerDegLon,
    (lat - midLat) * mPerDegLat,
  ];

  const widthM = Math.max(10, (baseBBox.maxLon - baseBBox.minLon) * mPerDegLon);
  const heightM = Math.max(10, (baseBBox.maxLat - baseBBox.minLat) * mPerDegLat);
  const safeSpacing = Math.max(2, gridSpacingM);
  const capDim = Math.max(20, Math.min(350, maxGridDim));

  let cols = Math.max(16, Math.round(widthM / safeSpacing));
  let rows = Math.max(16, Math.round(heightM / safeSpacing));
  if (cols > capDim || rows > capDim) {
    const sc = capDim / Math.max(cols, rows);
    cols = Math.max(16, Math.round(cols * sc));
    rows = Math.max(16, Math.round(rows * sc));
  }

  const dLon = (baseBBox.maxLon - baseBBox.minLon) / cols;
  const dLat = (baseBBox.maxLat - baseBBox.minLat) / rows;

  // Precompute cell coordinates and crop mask membership once
  const cellCount = cols * rows;
  const cellLocalX = new Float64Array(cellCount);
  const cellLocalY = new Float64Array(cellCount);
  const cellInMask = new Uint8Array(cellCount);

  for (let r = 0; r < rows; r++) {
    const lat = baseBBox.maxLat - (r + 0.5) * dLat;
    for (let c = 0; c < cols; c++) {
      const lon = baseBBox.minLon + (c + 0.5) * dLon;
      const idx = r * cols + c;
      const [lx, ly] = toLocalXY(lon, lat);
      cellLocalX[idx] = lx;
      cellLocalY[idx] = ly;
      cellInMask[idx] = !cropMask || pointInCropMask(lon, lat, cropMask) ? 1 : 0;
    }
  }

  // Group intervals by hole
  const holeMap = new Map<string, DrillholeCollar>(dataset.holes.map((h) => [h.holeId, h]));
  const intervalsByHole = new Map<string, StrataInterval[]>();
  for (const iv of dataset.intervals) {
    const list = intervalsByHole.get(iv.holeId) ?? [];
    list.push(iv);
    intervalsByHole.set(iv.holeId, list);
  }

  // Order selected seams top-to-bottom by dataset.strataOrder
  const orderMap = new Map<string, number>(dataset.strataOrder.map((s) => [s.name, s.orderIndex]));
  const orderedSeams = [...selectedSeams].sort(
    (a, b) => (orderMap.get(a) ?? 999) - (orderMap.get(b) ?? 999)
  );

  // Build surface topography grid (either from provided DEM or interpolated from drillhole collars)
  const collarPoints: SamplePoint2D[] = dataset.holes
    .filter((h) => Number.isFinite(h.collarElevM))
    .map((h) => {
      const [x, y] = toLocalXY(h.lon, h.lat);
      return { x, y, v: h.collarElevM };
    });
  const collarInterp = buildInterpolator(collarPoints, method === 'tin' ? 'idw' : method, idwPower);

  const surfaceElevArr = new Float32Array(cellCount);
  surfaceElevArr.fill(NaN);
  for (let r = 0; r < rows; r++) {
    const lat = baseBBox.maxLat - (r + 0.5) * dLat;
    for (let c = 0; c < cols; c++) {
      const lon = baseBBox.minLon + (c + 0.5) * dLon;
      const idx = r * cols + c;
      if (!cellInMask[idx]) continue;
      let surfM = Number.NaN;
      if (surfaceTopoGrid) {
        surfM = sampleElevationGridAt(surfaceTopoGrid, lon, lat, 'bilinear');
      }
      if (!Number.isFinite(surfM)) {
        surfM = collarInterp.evaluate(cellLocalX[idx], cellLocalY[idx]);
      }
      surfaceElevArr[idx] = surfM;
    }
  }

  // Step 1: Model base Top / Bottom / Thickness arrays for each selected seam so
  // non-crossing conformance, interburden, overburden, and strip ratios stay mathematically consistent!
  const seamModels = new Map<
    string,
    {
      topM: Float32Array;
      botM: Float32Array;
      thkM: Float32Array;
      avgTopDepthM: number;
    }
  >();

  for (const seam of orderedSeams) {
    const topPts: SamplePoint2D[] = [];
    const botPts: SamplePoint2D[] = [];
    const thkPts: SamplePoint2D[] = [];
    let depthSum = 0;
    let depthCount = 0;

    // First gather direct intersections
    for (const h of dataset.holes) {
      const [lx, ly] = toLocalXY(h.lon, h.lat);
      const holeInts = (intervalsByHole.get(h.holeId) ?? []).filter((iv) => iv.strataName === seam);
      if (holeInts.length > 0) {
        const topEl = Math.max(...holeInts.map((iv) => iv.topElevM));
        const botEl = Math.min(...holeInts.map((iv) => iv.bottomElevM));
        const totalThk = holeInts.reduce((s, iv) => s + Math.max(0, iv.thicknessM), 0);
        topPts.push({ x: lx, y: ly, v: topEl });
        botPts.push({ x: lx, y: ly, v: botEl });
        thkPts.push({ x: lx, y: ly, v: totalThk });
        depthSum += Math.min(...holeInts.map((iv) => iv.fromDepthM));
        depthCount++;
      }
    }

    const avgTopDepthM = depthCount > 0 ? depthSum / depthCount : 20;

    // Pinch-out modeling: holes drilled deeper than the seam horizon that did NOT intersect it get thickness = 0
    if (modelPinchOuts && thkPts.length > 0) {
      for (const h of dataset.holes) {
        const hasSeam = (intervalsByHole.get(h.holeId) ?? []).some((iv) => iv.strataName === seam);
        if (!hasSeam && h.totalDepthM >= avgTopDepthM * 1.05) {
          const [lx, ly] = toLocalXY(h.lon, h.lat);
          thkPts.push({ x: lx, y: ly, v: 0 });
        }
      }
    }

    const topInterp = buildInterpolator(topPts, method, idwPower);
    const botInterp = buildInterpolator(botPts, method, idwPower);
    const thkInterp = buildInterpolator(thkPts, method, idwPower);

    const topM = new Float32Array(cellCount);
    const botM = new Float32Array(cellCount);
    const thkM = new Float32Array(cellCount);
    topM.fill(NaN);
    botM.fill(NaN);
    thkM.fill(NaN);

    for (let i = 0; i < cellCount; i++) {
      if (!cellInMask[i]) continue;
      const lx = cellLocalX[i];
      const ly = cellLocalY[i];
      const t = topInterp.evaluate(lx, ly);
      const b = botInterp.evaluate(lx, ly);
      let thk = thkInterp.evaluate(lx, ly);

      if (Number.isFinite(thk)) {
        thk = Math.max(0, thk);
      } else if (Number.isFinite(t) && Number.isFinite(b)) {
        thk = Math.max(0, t - b);
      }

      topM[i] = t;
      botM[i] = Number.isFinite(t) && Number.isFinite(thk) ? t - thk : b;
      thkM[i] = thk;
    }

    seamModels.set(seam, { topM, botM, thkM, avgTopDepthM });
  }

  // Optional non-crossing strata enforcement (top-to-bottom):
  // Deeper seam's roof cannot rise above shallower seam's floor, and no seam rises above ground surface
  if (enforceNonCrossing) {
    for (let i = 0; i < cellCount; i++) {
      if (!cellInMask[i]) continue;
      let ceilingM = surfaceElevArr[i];
      for (const seam of orderedSeams) {
        const model = seamModels.get(seam);
        if (!model) continue;
        let t = model.topM[i];
        let thk = model.thkM[i];
        if (!Number.isFinite(t)) continue;
        if (Number.isFinite(ceilingM) && t > ceilingM) {
          // Outcrop / truncation against surface or upper floor
          const overshoot = t - ceilingM;
          t = ceilingM;
          if (Number.isFinite(thk)) {
            thk = Math.max(0, thk - overshoot);
          }
        }
        const b = Number.isFinite(thk) ? t - thk : model.botM[i];
        model.topM[i] = t;
        model.thkM[i] = Number.isFinite(thk) ? thk : Math.max(0, t - b);
        model.botM[i] = Number.isFinite(b) ? Math.min(t, b) : t;
        ceilingM = model.botM[i];
      }
    }
  }

  const items: GeneratedGeologyGridItem[] = [];
  const allLayers: GISLayer[] = [];

  const isImp = units === 'imperial';

  const makeGridAndLayer = async (params: {
    key: string;
    seamName: string;
    metricLabel: string;
    kind: 'structural' | 'quality';
    values: Float32Array;
    unitLabel: string;
    shaderMode: TerrainShaderMode;
    isElevationInMeters: boolean;
    contourColor: string;
  }): Promise<void> => {
    let minVal = Infinity;
    let maxVal = -Infinity;
    let sumVal = 0;
    let validCells = 0;

    for (let i = 0; i < params.values.length; i++) {
      const v = params.values[i];
      if (!Number.isFinite(v)) continue;
      validCells++;
      sumVal += v;
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }

    if (validCells === 0) return;
    const meanVal = sumVal / validCells;

    const grid: ElevationGridData = {
      cols,
      rows,
      bbox: baseBBox,
      values: params.values,
      minM: minVal,
      maxM: maxVal,
      source: `${dataset.name} · ${params.seamName} — ${params.metricLabel} (${method.toUpperCase()})`,
      originalVerticalUnit: params.isElevationInMeters ? (isImp ? 'ft' : 'm') : 'm',
      georeferenced: true,
    };

    const layerName = `${params.seamName} — ${params.metricLabel}`;
    const displayFactor = params.isElevationInMeters && isImp ? M_TO_FT : 1;

    const layer = createDEMLayerFromGrid(
      layerName,
      params.kind === 'structural' ? 'Geology Grid' : 'Quality Attribute Grid',
      grid,
      params.shaderMode,
      'Mining & Geology',
      {
        'Drillhole Dataset': dataset.name,
        Seam: params.seamName,
        Metric: params.metricLabel,
        'Value Unit': params.unitLabel,
        Interpolation: method.toUpperCase(),
        'Min Value': `${(minVal * displayFactor).toFixed(2)} ${params.unitLabel}`,
        'Max Value': `${(maxVal * displayFactor).toFixed(2)} ${params.unitLabel}`,
        'Mean Value': `${(meanVal * displayFactor).toFixed(2)} ${params.unitLabel}`,
        'Valid Cells': validCells.toLocaleString(),
      }
    );

    let contourLayer: GISLayer | undefined;
    if (generateContours && maxVal - minVal > 1e-4) {
      const interval = params.isElevationInMeters
        ? Math.max(0.1, contourIntervalFtOrM)
        : Math.max(0.05, Number(((maxVal - minVal) / 10).toPrecision(2)));
      try {
        const res = await generateContours3DEP({
          bbox: baseBBox,
          intervalValue: interval,
          intervalUnit: params.isElevationInMeters ? (isImp ? 'ft' : 'm') : 'm',
          indexEvery: 5,
          smooth: true,
          useLive3DEP: false,
          layerName: `${layerName} Contours`,
          minorColor: params.contourColor,
          indexColor: '#ffffff',
          cropPolygon: cropMask ?? null,
          sourceGrid: grid,
          sourceLabel: layerName,
        });
        if (res.features.length > 0) {
          contourLayer = {
            id: `geol-cnt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            name: `${layerName} Contours`,
            kind: 'vector',
            group: 'Mining & Geology',
            visible: true,
            opacity: 0.9,
            blendMode: 'source-over',
            crs: 'EPSG:4326',
            format: 'Geology Contours',
            geometryType: 'LineString',
            features: res.features,
            bounds: baseBBox,
            symbology: {
              mode: 'categorized',
              field: 'contour_type',
              strokeColor: params.contourColor,
              fillColor: params.contourColor,
              fillOpacity: 0,
              strokeWidth: 1.5,
              pointRadius: 3,
              labelField: 'label',
              showLabels: true,
              rules: [
                {
                  id: 'index',
                  label: 'Index Contour',
                  value: 'index',
                  strokeColor: params.contourColor,
                  fillColor: params.contourColor,
                  strokeWidth: 2.2,
                },
                {
                  id: 'minor',
                  label: 'Minor Contour',
                  value: 'minor',
                  strokeColor: params.contourColor,
                  fillColor: params.contourColor,
                  strokeWidth: 1.1,
                },
              ],
            },
          };
        }
      } catch {
        // Skip contour generation if grid range is flat
      }
    }

    items.push({
      key: params.key,
      seamName: params.seamName,
      metricLabel: params.metricLabel,
      kind: params.kind,
      unitLabel: params.unitLabel,
      grid,
      layer,
      contourLayer,
      stats: {
        validCells,
        minVal: minVal * displayFactor,
        maxVal: maxVal * displayFactor,
        meanVal: meanVal * displayFactor,
      },
    });
    allLayers.push(layer);
    if (contourLayer) allLayers.push(contourLayer);
  };

  // Step 2: Build requested structural grids per seam
  for (let sIdx = 0; sIdx < orderedSeams.length; sIdx++) {
    const seam = orderedSeams[sIdx];
    const model = seamModels.get(seam);
    if (!model) continue;
    const def = dataset.strataOrder.find((d) => d.name === seam);
    const sg = def?.defaultSG ?? 1.35;
    const rec = (def?.defaultRecoveryPct ?? defaultRecoveryPct) / 100;
    const seamColor = def?.color ?? STRATA_PALETTE[sIdx % STRATA_PALETTE.length];

    if (structuralMetrics.includes('top-elev')) {
      await makeGridAndLayer({
        key: `${seam}|top`,
        seamName: seam,
        metricLabel: 'Top Elevation (Roof)',
        kind: 'structural',
        values: new Float32Array(model.topM),
        unitLabel: isImp ? 'ft' : 'm',
        shaderMode: 'hypsometric',
        isElevationInMeters: true,
        contourColor: seamColor,
      });
    }

    if (structuralMetrics.includes('bottom-elev')) {
      await makeGridAndLayer({
        key: `${seam}|bot`,
        seamName: seam,
        metricLabel: 'Bottom Elevation (Floor)',
        kind: 'structural',
        values: new Float32Array(model.botM),
        unitLabel: isImp ? 'ft' : 'm',
        shaderMode: 'hypsometric',
        isElevationInMeters: true,
        contourColor: seamColor,
      });
    }

    if (structuralMetrics.includes('thickness')) {
      await makeGridAndLayer({
        key: `${seam}|thk`,
        seamName: seam,
        metricLabel: 'Thickness (Isopach)',
        kind: 'structural',
        values: new Float32Array(model.thkM),
        unitLabel: isImp ? 'ft' : 'm',
        shaderMode: 'elevation-band',
        isElevationInMeters: true,
        contourColor: seamColor,
      });
    }

    if (structuralMetrics.includes('overburden')) {
      const ob = new Float32Array(cellCount);
      ob.fill(NaN);
      for (let i = 0; i < cellCount; i++) {
        if (!cellInMask[i]) continue;
        const surf = surfaceElevArr[i];
        const top = model.topM[i];
        if (Number.isFinite(surf) && Number.isFinite(top)) {
          ob[i] = Math.max(0, surf - top);
        }
      }
      await makeGridAndLayer({
        key: `${seam}|ob`,
        seamName: seam,
        metricLabel: 'Overburden Depth',
        kind: 'structural',
        values: ob,
        unitLabel: isImp ? 'ft' : 'm',
        shaderMode: 'hypsometric',
        isElevationInMeters: true,
        contourColor: '#38bdf8',
      });
    }

    if (structuralMetrics.includes('interburden') && sIdx > 0) {
      const upperSeam = orderedSeams[sIdx - 1];
      const upperModel = seamModels.get(upperSeam);
      if (upperModel) {
        const ib = new Float32Array(cellCount);
        ib.fill(NaN);
        for (let i = 0; i < cellCount; i++) {
          if (!cellInMask[i]) continue;
          const uBot = upperModel.botM[i];
          const lTop = model.topM[i];
          if (Number.isFinite(uBot) && Number.isFinite(lTop)) {
            ib[i] = Math.max(0, uBot - lTop);
          }
        }
        await makeGridAndLayer({
          key: `${seam}|ib`,
          seamName: `${upperSeam} → ${seam}`,
          metricLabel: 'Interburden Thickness',
          kind: 'structural',
          values: ib,
          unitLabel: isImp ? 'ft' : 'm',
          shaderMode: 'elevation-band',
          isElevationInMeters: true,
          contourColor: '#a855f7',
        });
      }
    }

    if (structuralMetrics.includes('strip-ratio')) {
      const sr = new Float32Array(cellCount);
      sr.fill(NaN);
      for (let i = 0; i < cellCount; i++) {
        if (!cellInMask[i]) continue;
        const surf = surfaceElevArr[i];
        const top = model.topM[i];
        const thk = model.thkM[i];
        if (Number.isFinite(surf) && Number.isFinite(top) && Number.isFinite(thk) && thk > 0.05) {
          const obM = Math.max(0, surf - top);
          // Per 1 m² column: OB vol in m³ = obM; recoverable tonnes = thk * sg * rec
          const tonnesPerSqm = thk * sg * Math.max(0.05, rec);
          if (isImp) {
            // Bank Cubic Yards per Short Ton
            const bcyPerShortTon = (obM * CBM_TO_BCY) / (tonnesPerSqm * METRIC_TONNE_TO_SHORT_TON);
            sr[i] = Math.min(100, bcyPerShortTon);
          } else {
            // BCM per Metric Tonne
            sr[i] = Math.min(100, obM / tonnesPerSqm);
          }
        }
      }
      await makeGridAndLayer({
        key: `${seam}|sr`,
        seamName: seam,
        metricLabel: isImp ? 'Strip Ratio (BCY/ton)' : 'Strip Ratio (BCM/t)',
        kind: 'structural',
        values: sr,
        unitLabel: isImp ? 'BCY/ton' : 'BCM/t',
        shaderMode: 'slope',
        isElevationInMeters: false,
        contourColor: '#f43f5e',
      });
    }

    // Step 3: Quality attribute grids (Ash, Sulfur, BTU, Moisture, etc.) — thickness-weighted per hole
    for (const qAttr of qualityAttributes) {
      const qPts: SamplePoint2D[] = [];
      for (const h of dataset.holes) {
        const holeInts = (intervalsByHole.get(h.holeId) ?? []).filter(
          (iv) => iv.strataName === seam && Number.isFinite(iv.attributes[qAttr])
        );
        if (holeInts.length === 0) continue;
        let wSum = 0;
        let vSum = 0;
        for (const iv of holeInts) {
          const w = Math.max(0.01, iv.thicknessM);
          wSum += w;
          vSum += w * iv.attributes[qAttr];
        }
        const [lx, ly] = toLocalXY(h.lon, h.lat);
        qPts.push({ x: lx, y: ly, v: vSum / wSum });
      }
      if (qPts.length < 2) continue;

      const qInterp = buildInterpolator(qPts, method, idwPower);
      const qArr = new Float32Array(cellCount);
      qArr.fill(NaN);
      for (let i = 0; i < cellCount; i++) {
        if (!cellInMask[i]) continue;
        // Mask out pinched-out areas where seam thickness is 0
        if (modelPinchOuts && Number.isFinite(model.thkM[i]) && model.thkM[i] <= 0.01) continue;
        const val = qInterp.evaluate(cellLocalX[i], cellLocalY[i]);
        if (Number.isFinite(val)) {
          // Clamp percentage qualities to >= 0
          qArr[i] = /ash|sulfur|moisture|volatile|btu|grade|yield/i.test(qAttr)
            ? Math.max(0, val)
            : val;
        }
      }

      const unitGuess = /btu/i.test(qAttr)
        ? 'BTU/lb'
        : /ash|sulfur|moisture|volatile|yield/i.test(qAttr)
          ? '%'
          : 'units';

      await makeGridAndLayer({
        key: `${seam}|q|${qAttr}`,
        seamName: seam,
        metricLabel: qAttr,
        kind: 'quality',
        values: qArr,
        unitLabel: unitGuess,
        shaderMode: 'hypsometric',
        isElevationInMeters: false,
        contourColor: '#f59e0b',
      });
    }
  }

  return {
    items,
    layers: allLayers,
    bbox: baseBBox,
    summary: `Generated ${items.length} geology & quality grid${items.length === 1 ? '' : 's'} (${cols}×${rows} cells, ${method.toUpperCase()}) across ${orderedSeams.length} seam${orderedSeams.length === 1 ? '' : 's'}`,
  };
}

/**
 * Generate a realistic sample 18-hole, 3-seam Appalachian coal basin drillhole dataset
 * ONLY when explicitly triggered by the user clicking "Load Sample Multi-Seam Dataset".
 */
export function createSampleMiningDataset(centerLonLat: LonLat = [-81.42, 37.65]): DrillholeDataset {
  const [cLon, cLat] = centerLonLat;
  const holes: DrillholeCollar[] = [];
  const intervals: StrataInterval[] = [];

  // 18 drillholes on an irregular 6x3 exploration grid (~2.2 km x 1.5 km)
  const gridCols = 6;
  const gridRows = 3;
  let idx = 0;

  for (let r = 0; r < gridRows; r++) {
    for (let c = 0; c < gridCols; c++) {
      idx++;
      const holeId = `DH-${String(idx).padStart(2, '0')}`;
      const jitterX = (Math.sin(idx * 7.3) * 0.0014);
      const jitterY = (Math.cos(idx * 5.1) * 0.0011);
      const lon = cLon - 0.012 + c * 0.0048 + jitterX;
      const lat = cLat - 0.0065 + r * 0.0062 + jitterY;

      // Rolling ridge topography (420m - 525m / ~1380 - 1720 ft)
      const dx = (lon - cLon) * 85;
      const dy = (lat - cLat) * 111;
      const collarElevM = 468 + 26 * Math.sin(dx * 1.1) * Math.cos(dy * 1.3) + 12 * dy;

      // Regional gentle SE dip (~2.5°)
      const dipM = -14 * dx + 10 * dy;

      // Seam 1: Upper Freeport (shallowest, pinches out in far NW corner)
      const ufTopM = 428 + dipM * 0.9;
      const ufThkM = c === 0 && r === 2 ? 0 : Math.max(0.55, 1.38 + 0.32 * Math.cos(dx * 1.6) - 0.18 * dy);

      // Seam 2: Middle Kittanning (main thick high-BTU seam across entire basin)
      const mkTopM = ufTopM - (16.5 + 2.8 * Math.sin(dx + dy));
      const mkThkM = Math.max(0.95, 1.85 + 0.45 * Math.sin(dx * 1.2 + 0.6) + 0.2 * Math.cos(dy * 1.5));

      // Seam 3: Lower Kittanning (deeper seam with slightly higher sulfur)
      const lkTopM = mkTopM - (19.0 + 3.2 * Math.cos(dx * 0.8 - dy));
      const lkThkM = Math.max(0.7, 1.22 + 0.35 * Math.cos(dx * 1.4 - 0.4));

      const bottomElevM = lkTopM - lkThkM - 6;
      const totalDepthM = Math.max(25, collarElevM - bottomElevM);

      holes.push({
        holeId,
        lon: Number(lon.toFixed(6)),
        lat: Number(lat.toFixed(6)),
        collarElevM: Number(collarElevM.toFixed(2)),
        totalDepthM: Number(totalDepthM.toFixed(2)),
        crs: 'EPSG:4326',
      });

      const pushInt = (
        strataName: string,
        isKey: boolean,
        topM: number,
        botM: number,
        sg: number,
        attrs: Record<string, number>
      ) => {
        const fromD = Math.max(0, collarElevM - topM);
        const toD = Math.max(fromD + 0.05, collarElevM - botM);
        intervals.push({
          id: `smp-${holeId}-${strataName.replace(/\s+/g, '')}`,
          holeId,
          strataName,
          isKeyStrata: isKey,
          fromDepthM: Number(fromD.toFixed(2)),
          toDepthM: Number(toD.toFixed(2)),
          topElevM: Number(topM.toFixed(2)),
          bottomElevM: Number(botM.toFixed(2)),
          thicknessM: Number((toD - fromD).toFixed(2)),
          specificGravity: sg,
          attributes: attrs,
        });
      };

      // Overburden above first intersected seam
      if (ufThkM > 0 && collarElevM > ufTopM + 1) {
        pushInt('Overburden', false, collarElevM, ufTopM, 2.35, {});
        pushInt('Upper Freeport', true, ufTopM, ufTopM - ufThkM, 1.34, {
          'Ash (%)': Number((9.4 + 2.1 * Math.sin(dx * 1.5) + 0.8 * dy).toFixed(2)),
          'Sulfur (%)': Number((1.15 + 0.38 * Math.cos(dx + dy)).toFixed(2)),
          'BTU (BTU/lb)': Math.round(13250 - 240 * Math.sin(dx * 1.5) + 120 * Math.cos(dy)),
          'Moisture (%)': Number((4.8 + 0.7 * Math.sin(dy * 2)).toFixed(2)),
        });
        pushInt('Interburden 1', false, ufTopM - ufThkM, mkTopM, 2.42, {});
      } else {
        pushInt('Overburden', false, collarElevM, mkTopM, 2.38, {});
      }

      pushInt('Middle Kittanning', true, mkTopM, mkTopM - mkThkM, 1.32, {
        'Ash (%)': Number((7.6 + 1.8 * Math.cos(dx * 1.1 - dy)).toFixed(2)),
        'Sulfur (%)': Number((0.92 + 0.25 * Math.sin(dx * 1.8)).toFixed(2)),
        'BTU (BTU/lb)': Math.round(13680 - 180 * Math.cos(dx * 1.1 - dy)),
        'Moisture (%)': Number((4.2 + 0.55 * Math.cos(dx)).toFixed(2)),
      });

      pushInt('Interburden 2', false, mkTopM - mkThkM, lkTopM, 2.48, {});

      pushInt('Lower Kittanning', true, lkTopM, lkTopM - lkThkM, 1.37, {
        'Ash (%)': Number((11.2 + 2.6 * Math.sin(dx * 0.9 + dy * 1.2)).toFixed(2)),
        'Sulfur (%)': Number((1.85 + 0.55 * Math.cos(dx * 1.3)).toFixed(2)),
        'BTU (BTU/lb)': Math.round(12850 - 310 * Math.sin(dx * 0.9 + dy * 1.2)),
        'Moisture (%)': Number((5.1 + 0.65 * Math.sin(dx + dy)).toFixed(2)),
      });
    }
  }

  return {
    name: 'Appalachian Multi-Seam Exploration',
    holes,
    intervals,
    strataOrder: buildStratigraphicColumn(intervals),
    qualityFields: ['Ash (%)', 'Sulfur (%)', 'BTU (BTU/lb)', 'Moisture (%)'],
    crs: 'EPSG:4326',
    sourceUnits: 'ft',
  };
}

/** Generate a downloadable Carlson-style Drillhole CSV template */
export function buildDrillholeCsvTemplate(): string {
  return [
    'HoleID,Lon,Lat,CollarElev_ft,TotalDepth_ft,Seam,FromDepth_ft,ToDepth_ft,SG,Ash_pct,Sulfur_pct,BTU,Moisture_pct',
    'DH-01,-81.4250,37.6520,1540.0,195.0,Upper Freeport,92.5,97.2,1.34,9.2,1.12,13310,4.7',
    'DH-01,-81.4250,37.6520,1540.0,195.0,Middle Kittanning,148.0,154.6,1.32,7.5,0.88,13720,4.1',
    'DH-01,-81.4250,37.6520,1540.0,195.0,Lower Kittanning,182.0,186.2,1.37,11.1,1.76,12910,5.0',
    'DH-02,-81.4180,37.6540,1565.0,210.0,Upper Freeport,104.0,108.4,1.34,9.8,1.21,13190,4.9',
    'DH-02,-81.4180,37.6540,1565.0,210.0,Middle Kittanning,160.5,167.2,1.32,7.9,0.95,13640,4.3',
    'DH-02,-81.4180,37.6540,1565.0,210.0,Lower Kittanning,195.0,199.5,1.37,10.8,1.92,12840,5.2',
  ].join('\n');
}
