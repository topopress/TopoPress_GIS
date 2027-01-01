/**
 * Mine Planning, Reserve Estimation & Engineering Calculations
 * (Modeled on Carlson Surface Mining, Underground Mining & Pit Timing)
 *
 * Includes:
 * 1. Multi-Seam Reserve & Thickness-Weighted Quality Estimation (Measured/Indicated/Inferred)
 * 2. Incremental & Cumulative Overburden / Interburden & Stripping Ratio Calculator
 * 3. Surface Pit, Highwall Bench & Spoil Swell Geometry Calculator
 * 4. Underground Room-and-Pillar Extraction Ratio & Bieniawski Pillar Stability Calculator
 * 5. Production Timing Schedule & Haul Truck Cycle / Fleet Calculator
 */

import type { BBox, CropPolygonMask, ElevationGridData, UnitsSystem } from './types';
import { sampleElevationGridAt } from './demCompare';
import { pointInCropMask } from './polygonCrop';
import {
  CBM_TO_BCY,
  computeDrillholesBBox,
  FT_TO_M,
  M_TO_FT,
  METRIC_TONNE_TO_SHORT_TON,
  SQM_TO_ACRES,
  type DrillholeDataset,
  type GeologyInterpolationMethod,
  generateStrataAndQualityGrids,
} from './miningGeology';

export interface SeamReserveParams {
  seamName: string;
  specificGravity: number;
  recoveryPct: number;
  dilutionPct: number;
  washYieldPct: number;
  minCutoffThicknessM: number;
}

export interface ReserveEstimationRequest {
  dataset: DrillholeDataset;
  seamParams: SeamReserveParams[];
  method: GeologyInterpolationMethod;
  idwPower: number;
  gridSpacingM: number;
  modelPinchOuts: boolean;
  enforceNonCrossing: boolean;
  surfaceTopoGrid?: ElevationGridData | null;
  cropMask?: CropPolygonMask | null;
  units: UnitsSystem;
  /** Resource classification radii in METERS (defaults: 402.3m = 1/4 mi Measured, 1207m = 3/4 mi Indicated) */
  measuredRadiusM?: number;
  indicatedRadiusM?: number;
}

export interface SeamReserveBreakdown {
  seamName: string;
  areaSqM: number;
  areaAcres: number;
  areaHectares: number;
  avgThicknessM: number;
  minThicknessM: number;
  maxThicknessM: number;
  avgOverburdenM: number;
  /** Incremental overburden/interburden volume directly above this seam (m³) */
  incrementalOverburdenCbm: number;
  /** Cumulative total waste from ground surface down to this seam (m³) */
  cumulativeOverburdenCbm: number;
  inPlaceVolumeCbm: number;
  inPlaceMetricTonnes: number;
  inPlaceShortTons: number;
  romMetricTonnes: number;
  romShortTons: number;
  cleanMetricTonnes: number;
  cleanShortTons: number;
  /** Incremental stripping ratio (BCY/short ton or BCM/metric tonne) */
  incrementalStripRatioImp: number;
  incrementalStripRatioMet: number;
  /** Cumulative stripping ratio from surface including all seams mined down to this horizon */
  cumulativeStripRatioImp: number;
  cumulativeStripRatioMet: number;
  /** USGS / Carlson confidence classification (short tons & metric tonnes) */
  measuredShortTons: number;
  indicatedShortTons: number;
  inferredShortTons: number;
  measuredMetricTonnes: number;
  indicatedMetricTonnes: number;
  inferredMetricTonnes: number;
  /** Thickness-weighted average quality across minable cells */
  weightedQualities: Record<string, number>;
  /** Valid minable cell count above cutoff */
  minableCells: number;
}

export interface ReserveEstimationResult {
  boundaryLabel: string;
  bbox: BBox;
  seams: SeamReserveBreakdown[];
  totals: {
    footprintAcres: number;
    footprintHectares: number;
    totalOverburdenCbm: number;
    totalOverburdenBcy: number;
    totalInPlaceShortTons: number;
    totalInPlaceMetricTonnes: number;
    totalCleanShortTons: number;
    totalCleanMetricTonnes: number;
    overallStripRatioImp: number;
    overallStripRatioMet: number;
    measuredShortTons: number;
    indicatedShortTons: number;
    inferredShortTons: number;
    measuredMetricTonnes: number;
    indicatedMetricTonnes: number;
    inferredMetricTonnes: number;
    blendedQualities: Record<string, number>;
  };
}

/**
 * Evaluate multi-seam reserves, stripping ratios, confidence categories,
 * and thickness-weighted qualities across the full basin or a selected Lease/Pit polygon.
 */
export async function calculateMultiSeamReserves(
  req: ReserveEstimationRequest
): Promise<ReserveEstimationResult> {
  const {
    dataset,
    seamParams,
    method,
    idwPower,
    gridSpacingM,
    modelPinchOuts,
    enforceNonCrossing,
    surfaceTopoGrid,
    cropMask,
    units,
    measuredRadiusM = 402.336, // 1/4 mile (USGS coal resource standard)
    indicatedRadiusM = 1207.008, // 3/4 mile
  } = req;

  if (seamParams.length === 0) {
    throw new Error('Select at least one seam to calculate reserves.');
  }

  const selectedSeams = seamParams.map((s) => s.seamName);
  const batch = await generateStrataAndQualityGrids({
    dataset,
    selectedSeams,
    structuralMetrics: ['top-elev', 'bottom-elev', 'thickness', 'overburden'],
    qualityAttributes: dataset.qualityFields,
    method,
    idwPower,
    gridSpacingM,
    maxGridDim: 140,
    modelPinchOuts,
    enforceNonCrossing,
    surfaceTopoGrid,
    cropMask,
    generateContours: false,
    contourIntervalFtOrM: 5,
    units,
  });

  const baseBBox = batch.bbox;
  const midLat = (baseBBox.minLat + baseBBox.maxLat) * 0.5;
  const mPerDegLat = 111132.92;
  const mPerDegLon = Math.max(1000, 111319.49 * Math.cos((midLat * Math.PI) / 180));

  // Build quick lookup from seam + key
  const findGrid = (key: string): ElevationGridData | null =>
    batch.items.find((it) => it.key === key)?.grid ?? null;

  const firstGrid = batch.items[0]?.grid;
  if (!firstGrid) {
    throw new Error('Could not build geology grids for the selected seams.');
  }
  const { cols, rows } = firstGrid;
  const dLon = (baseBBox.maxLon - baseBBox.minLon) / cols;
  const dLat = (baseBBox.maxLat - baseBBox.minLat) / rows;
  const cellAreaSqM = dLon * mPerDegLon * (dLat * mPerDegLat);

  // Precompute cell coordinates and mask
  const cellCount = cols * rows;
  const cellLon = new Float64Array(cellCount);
  const cellLat = new Float64Array(cellCount);
  const cellMask = new Uint8Array(cellCount);
  for (let r = 0; r < rows; r++) {
    const lat = baseBBox.maxLat - (r + 0.5) * dLat;
    for (let c = 0; c < cols; c++) {
      const lon = baseBBox.minLon + (c + 0.5) * dLon;
      const idx = r * cols + c;
      cellLon[idx] = lon;
      cellLat[idx] = lat;
      cellMask[idx] = !cropMask || pointInCropMask(lon, lat, cropMask) ? 1 : 0;
    }
  }

  // Order seams top-to-bottom matching dataset.strataOrder
  const orderMap = new Map<string, number>(dataset.strataOrder.map((s) => [s.name, s.orderIndex]));
  const orderedParams = [...seamParams].sort(
    (a, b) => (orderMap.get(a.seamName) ?? 999) - (orderMap.get(b.seamName) ?? 999)
  );

  // Map holes intersecting each seam for Measured / Indicated / Inferred distance queries
  const holesBySeam = new Map<string, Array<{ lon: number; lat: number }>>();
  const holeLookup = new Map(dataset.holes.map((h) => [h.holeId, h]));
  for (const iv of dataset.intervals) {
    const h = holeLookup.get(iv.holeId);
    if (!h) continue;
    const arr = holesBySeam.get(iv.strataName) ?? [];
    if (!arr.some((p) => p.lon === h.lon && p.lat === h.lat)) {
      arr.push({ lon: h.lon, lat: h.lat });
    }
    holesBySeam.set(iv.strataName, arr);
  }

  const minDistToSeamHoleM = (seamName: string, lon: number, lat: number): number => {
    const pts = holesBySeam.get(seamName);
    if (!pts || pts.length === 0) return Infinity;
    let best = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const dx = (lon - pts[i].lon) * mPerDegLon;
      const dy = (lat - pts[i].lat) * mPerDegLat;
      const d = Math.hypot(dx, dy);
      if (d < best) best = d;
    }
    return best;
  };

  // Track cumulative waste and cumulative clean tonnage from surface downward per cell
  const prevSeamFloorM = new Float32Array(cellCount);
  prevSeamFloorM.fill(NaN);
  const footprintVisited = new Uint8Array(cellCount);

  let cumulativeCleanMetricTonnesRunning = 0;
  let cumulativeWasteCbmRunning = 0;

  const seamBreakdowns: SeamReserveBreakdown[] = [];

  for (let sIdx = 0; sIdx < orderedParams.length; sIdx++) {
    const sp = orderedParams[sIdx];
    const topGrid = findGrid(`${sp.seamName}|top`);
    const botGrid = findGrid(`${sp.seamName}|bot`);
    const thkGrid = findGrid(`${sp.seamName}|thk`);
    const obGrid = findGrid(`${sp.seamName}|ob`);

    if (!thkGrid) continue;

    const qualityGrids = new Map<string, ElevationGridData>();
    for (const qField of dataset.qualityFields) {
      const qg = findGrid(`${sp.seamName}|q|${qField}`);
      if (qg) qualityGrids.set(qField, qg);
    }

    let minableCells = 0;
    let thkSum = 0;
    let minThk = Infinity;
    let maxThk = -Infinity;
    let obSum = 0;
    let obCount = 0;
    let incWasteCbm = 0;
    let inPlaceVolCbm = 0;

    let measVolCbm = 0;
    let indVolCbm = 0;
    let infVolCbm = 0;

    const qNum = new Map<string, number>();
    const qDen = new Map<string, number>();
    for (const qf of dataset.qualityFields) {
      qNum.set(qf, 0);
      qDen.set(qf, 0);
    }

    const sg = Math.max(0.1, sp.specificGravity);
    const recFrac = Math.max(0.01, Math.min(1, sp.recoveryPct / 100));
    const dilFrac = Math.max(0, Math.min(0.5, sp.dilutionPct / 100));
    const washFrac = Math.max(0.01, Math.min(1, sp.washYieldPct / 100));

    for (let i = 0; i < cellCount; i++) {
      if (!cellMask[i]) continue;
      const thk = thkGrid.values[i];
      if (!Number.isFinite(thk) || thk < sp.minCutoffThicknessM || thk <= 0.001) {
        continue;
      }

      minableCells++;
      footprintVisited[i] = 1;
      thkSum += thk;
      if (thk < minThk) minThk = thk;
      if (thk > maxThk) maxThk = thk;

      const cellVol = thk * cellAreaSqM;
      inPlaceVolCbm += cellVol;

      // Overburden / incremental interburden calculation
      const topEl = topGrid ? topGrid.values[i] : Number.NaN;
      const botEl = botGrid ? botGrid.values[i] : Number.NaN;
      const obM = obGrid ? obGrid.values[i] : Number.NaN;

      if (Number.isFinite(obM)) {
        obSum += obM;
        obCount++;
      }

      let incWasteM = 0;
      if (Number.isFinite(prevSeamFloorM[i]) && Number.isFinite(topEl)) {
        incWasteM = Math.max(0, prevSeamFloorM[i] - topEl);
      } else if (Number.isFinite(obM)) {
        incWasteM = Math.max(0, obM);
      } else if (surfaceTopoGrid && Number.isFinite(topEl)) {
        const surf = sampleElevationGridAt(surfaceTopoGrid, cellLon[i], cellLat[i], 'bilinear');
        if (Number.isFinite(surf)) incWasteM = Math.max(0, surf - topEl);
      }
      incWasteCbm += incWasteM * cellAreaSqM;

      if (Number.isFinite(botEl)) {
        prevSeamFloorM[i] = botEl;
      } else if (Number.isFinite(topEl)) {
        prevSeamFloorM[i] = topEl - thk;
      }

      // Confidence classification by distance to nearest drillhole intersecting this seam
      const distM = minDistToSeamHoleM(sp.seamName, cellLon[i], cellLat[i]);
      if (distM <= measuredRadiusM) {
        measVolCbm += cellVol;
      } else if (distM <= indicatedRadiusM) {
        indVolCbm += cellVol;
      } else {
        infVolCbm += cellVol;
      }

      // Thickness-weighted quality accumulation
      for (const [qf, qg] of qualityGrids.entries()) {
        const qv = qg.values[i];
        if (Number.isFinite(qv)) {
          qNum.set(qf, (qNum.get(qf) ?? 0) + qv * thk);
          qDen.set(qf, (qDen.get(qf) ?? 0) + thk);
        }
      }
    }

    const areaSqM = minableCells * cellAreaSqM;
    const inPlaceMetricTonnes = inPlaceVolCbm * sg;
    const romMetricTonnes = inPlaceMetricTonnes * recFrac * (1 + dilFrac);
    const cleanMetricTonnes = romMetricTonnes * washFrac;

    const inPlaceShortTons = inPlaceMetricTonnes * METRIC_TONNE_TO_SHORT_TON;
    const romShortTons = romMetricTonnes * METRIC_TONNE_TO_SHORT_TON;
    const cleanShortTons = cleanMetricTonnes * METRIC_TONNE_TO_SHORT_TON;

    const cleanFactorPerCbm = sg * recFrac * (1 + dilFrac) * washFrac;
    const measuredMetricTonnes = measVolCbm * cleanFactorPerCbm;
    const indicatedMetricTonnes = indVolCbm * cleanFactorPerCbm;
    const inferredMetricTonnes = infVolCbm * cleanFactorPerCbm;

    cumulativeWasteCbmRunning += incWasteCbm;
    cumulativeCleanMetricTonnesRunning += cleanMetricTonnes;

    const incBcy = incWasteCbm * CBM_TO_BCY;
    const cumBcy = cumulativeWasteCbmRunning * CBM_TO_BCY;
    const cumShortTons = cumulativeCleanMetricTonnesRunning * METRIC_TONNE_TO_SHORT_TON;

    const weightedQualities: Record<string, number> = {};
    for (const qf of dataset.qualityFields) {
      const den = qDen.get(qf) ?? 0;
      if (den > 0) {
        weightedQualities[qf] = Number(((qNum.get(qf) ?? 0) / den).toFixed(2));
      }
    }

    seamBreakdowns.push({
      seamName: sp.seamName,
      areaSqM,
      areaAcres: areaSqM * SQM_TO_ACRES,
      areaHectares: areaSqM / 10000,
      avgThicknessM: minableCells > 0 ? thkSum / minableCells : 0,
      minThicknessM: Number.isFinite(minThk) ? minThk : 0,
      maxThicknessM: Number.isFinite(maxThk) ? maxThk : 0,
      avgOverburdenM: obCount > 0 ? obSum / obCount : 0,
      incrementalOverburdenCbm: incWasteCbm,
      cumulativeOverburdenCbm: cumulativeWasteCbmRunning,
      inPlaceVolumeCbm: inPlaceVolCbm,
      inPlaceMetricTonnes,
      inPlaceShortTons,
      romMetricTonnes,
      romShortTons,
      cleanMetricTonnes,
      cleanShortTons,
      incrementalStripRatioImp: cleanShortTons > 0 ? incBcy / cleanShortTons : 0,
      incrementalStripRatioMet: cleanMetricTonnes > 0 ? incWasteCbm / cleanMetricTonnes : 0,
      cumulativeStripRatioImp: cumShortTons > 0 ? cumBcy / cumShortTons : 0,
      cumulativeStripRatioMet:
        cumulativeCleanMetricTonnesRunning > 0
          ? cumulativeWasteCbmRunning / cumulativeCleanMetricTonnesRunning
          : 0,
      measuredMetricTonnes,
      indicatedMetricTonnes,
      inferredMetricTonnes,
      measuredShortTons: measuredMetricTonnes * METRIC_TONNE_TO_SHORT_TON,
      indicatedShortTons: indicatedMetricTonnes * METRIC_TONNE_TO_SHORT_TON,
      inferredShortTons: inferredMetricTonnes * METRIC_TONNE_TO_SHORT_TON,
      weightedQualities,
      minableCells,
    });
  }

  let footprintCells = 0;
  for (let i = 0; i < cellCount; i++) {
    if (footprintVisited[i]) footprintCells++;
  }
  const footprintSqM = footprintCells * cellAreaSqM;

  const totalInPlaceMetricTonnes = seamBreakdowns.reduce((s, x) => s + x.inPlaceMetricTonnes, 0);
  const totalCleanMetricTonnes = seamBreakdowns.reduce((s, x) => s + x.cleanMetricTonnes, 0);
  const totalInPlaceShortTons = totalInPlaceMetricTonnes * METRIC_TONNE_TO_SHORT_TON;
  const totalCleanShortTons = totalCleanMetricTonnes * METRIC_TONNE_TO_SHORT_TON;
  const totalOverburdenBcy = cumulativeWasteCbmRunning * CBM_TO_BCY;

  const blendedQualities: Record<string, number> = {};
  for (const qf of dataset.qualityFields) {
    let wSum = 0;
    let vSum = 0;
    for (const sb of seamBreakdowns) {
      if (Number.isFinite(sb.weightedQualities[qf]) && sb.cleanMetricTonnes > 0) {
        wSum += sb.cleanMetricTonnes;
        vSum += sb.cleanMetricTonnes * sb.weightedQualities[qf];
      }
    }
    if (wSum > 0) {
      blendedQualities[qf] = Number((vSum / wSum).toFixed(2));
    }
  }

  return {
    boundaryLabel: cropMask ? cropMask.label : `${dataset.name} (Full Basin Extent)`,
    bbox: cropMask?.bbox ?? computeDrillholesBBox(dataset.holes, 0.05) ?? baseBBox,
    seams: seamBreakdowns,
    totals: {
      footprintAcres: footprintSqM * SQM_TO_ACRES,
      footprintHectares: footprintSqM / 10000,
      totalOverburdenCbm: cumulativeWasteCbmRunning,
      totalOverburdenBcy,
      totalInPlaceShortTons,
      totalInPlaceMetricTonnes,
      totalCleanShortTons,
      totalCleanMetricTonnes,
      overallStripRatioImp: totalCleanShortTons > 0 ? totalOverburdenBcy / totalCleanShortTons : 0,
      overallStripRatioMet:
        totalCleanMetricTonnes > 0 ? cumulativeWasteCbmRunning / totalCleanMetricTonnes : 0,
      measuredShortTons: seamBreakdowns.reduce((s, x) => s + x.measuredShortTons, 0),
      indicatedShortTons: seamBreakdowns.reduce((s, x) => s + x.indicatedShortTons, 0),
      inferredShortTons: seamBreakdowns.reduce((s, x) => s + x.inferredShortTons, 0),
      measuredMetricTonnes: seamBreakdowns.reduce((s, x) => s + x.measuredMetricTonnes, 0),
      indicatedMetricTonnes: seamBreakdowns.reduce((s, x) => s + x.indicatedMetricTonnes, 0),
      inferredMetricTonnes: seamBreakdowns.reduce((s, x) => s + x.inferredMetricTonnes, 0),
      blendedQualities,
    },
  };
}

/** Export reserve breakdown to a Carlson-style CSV report */
export function exportReservesToCsv(result: ReserveEstimationResult, units: UnitsSystem): string {
  const isImp = units === 'imperial';
  const qualityCols = Object.keys(result.totals.blendedQualities);
  const headers = [
    'Seam',
    isImp ? 'Area (acres)' : 'Area (ha)',
    isImp ? 'Avg Thickness (ft)' : 'Avg Thickness (m)',
    isImp ? 'Avg Overburden (ft)' : 'Avg Overburden (m)',
    isImp ? 'In-Place Tons (st)' : 'In-Place Tonnes (t)',
    isImp ? 'Clean Recoverable Tons (st)' : 'Clean Recoverable Tonnes (t)',
    isImp ? 'Inc Overburden (BCY)' : 'Inc Overburden (BCM)',
    isImp ? 'Inc Strip Ratio (BCY/st)' : 'Inc Strip Ratio (BCM/t)',
    isImp ? 'Cum Strip Ratio (BCY/st)' : 'Cum Strip Ratio (BCM/t)',
    isImp ? 'Measured (st)' : 'Measured (t)',
    isImp ? 'Indicated (st)' : 'Indicated (t)',
    isImp ? 'Inferred (st)' : 'Inferred (t)',
    ...qualityCols,
  ];

  const rows = result.seams.map((s) => [
    `"${s.seamName}"`,
    (isImp ? s.areaAcres : s.areaHectares).toFixed(2),
    (isImp ? s.avgThicknessM * M_TO_FT : s.avgThicknessM).toFixed(2),
    (isImp ? s.avgOverburdenM * M_TO_FT : s.avgOverburdenM).toFixed(1),
    Math.round(isImp ? s.inPlaceShortTons : s.inPlaceMetricTonnes),
    Math.round(isImp ? s.cleanShortTons : s.cleanMetricTonnes),
    Math.round(isImp ? s.incrementalOverburdenCbm * CBM_TO_BCY : s.incrementalOverburdenCbm),
    (isImp ? s.incrementalStripRatioImp : s.incrementalStripRatioMet).toFixed(2),
    (isImp ? s.cumulativeStripRatioImp : s.cumulativeStripRatioMet).toFixed(2),
    Math.round(isImp ? s.measuredShortTons : s.measuredMetricTonnes),
    Math.round(isImp ? s.indicatedShortTons : s.indicatedMetricTonnes),
    Math.round(isImp ? s.inferredShortTons : s.inferredMetricTonnes),
    ...qualityCols.map((q) => (s.weightedQualities[q] ?? '').toString()),
  ]);

  rows.push([
    '"TOTAL / BLENDED"',
    (isImp ? result.totals.footprintAcres : result.totals.footprintHectares).toFixed(2),
    '',
    '',
    Math.round(isImp ? result.totals.totalInPlaceShortTons : result.totals.totalInPlaceMetricTonnes),
    Math.round(isImp ? result.totals.totalCleanShortTons : result.totals.totalCleanMetricTonnes),
    Math.round(isImp ? result.totals.totalOverburdenBcy : result.totals.totalOverburdenCbm),
    (isImp ? result.totals.overallStripRatioImp : result.totals.overallStripRatioMet).toFixed(2),
    (isImp ? result.totals.overallStripRatioImp : result.totals.overallStripRatioMet).toFixed(2),
    Math.round(isImp ? result.totals.measuredShortTons : result.totals.measuredMetricTonnes),
    Math.round(isImp ? result.totals.indicatedShortTons : result.totals.indicatedMetricTonnes),
    Math.round(isImp ? result.totals.inferredShortTons : result.totals.inferredMetricTonnes),
    ...qualityCols.map((q) => (result.totals.blendedQualities[q] ?? '').toString()),
  ]);

  return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
}

// ============================================================================
// Surface Pit, Highwall Bench & Spoil Swell Geometry (Carlson Surface Mining)
// ============================================================================

export interface SurfacePitDesignInput {
  /** Top pit area in m² */
  topAreaSqM: number;
  /** Pit perimeter in meters (approximated as square if omitted) */
  topPerimeterM?: number;
  /** Pit depth in meters */
  pitDepthM: number;
  /** Highwall face angle in degrees (e.g. 65-75°) */
  faceAngleDeg: number;
  /** Vertical bench height in meters */
  benchHeightM: number;
  /** Safety bench (catch berm) width in meters */
  benchWidthM: number;
  /** Material swell factor % (Bank -> Loose, e.g. 25%) */
  swellFactorPct: number;
  /** Spoil pile angle of repose in degrees (e.g. 37°) */
  spoilReposeDeg: number;
  /** Target seam thickness in meters at pit floor */
  seamThicknessM: number;
  seamSG: number;
  recoveryPct: number;
}

export interface SurfacePitDesignResult {
  benchCount: number;
  overallSlopeDeg: number;
  horizontalSetbackM: number;
  bottomAreaSqM: number;
  bankOverburdenCbm: number;
  bankOverburdenBcy: number;
  looseSpoilCbm: number;
  looseSpoilLcy: number;
  pitOreMetricTonnes: number;
  pitOreShortTons: number;
  stripRatioImp: number;
  stripRatioMet: number;
  estimatedSpoilHeightM: number;
}

export function calculateSurfacePitAndSpoil(input: SurfacePitDesignInput): SurfacePitDesignResult {
  const depth = Math.max(1, input.pitDepthM);
  const faceRad = (Math.max(15, Math.min(89, input.faceAngleDeg)) * Math.PI) / 180;
  const benchH = Math.max(1, input.benchHeightM);
  const benchW = Math.max(0, input.benchWidthM);

  const benchCount = Math.max(1, Math.ceil(depth / benchH));
  const faceRunM = depth / Math.tan(faceRad);
  const totalBermRunM = Math.max(0, benchCount - 1) * benchW;
  const horizontalSetbackM = faceRunM + totalBermRunM;
  const overallSlopeDeg = (Math.atan2(depth, Math.max(0.01, horizontalSetbackM)) * 180) / Math.PI;

  const topArea = Math.max(100, input.topAreaSqM);
  const equivSide = Math.sqrt(topArea);
  const bottomSide = Math.max(0, equivSide - 2 * horizontalSetbackM);
  const bottomAreaSqM = bottomSide * bottomSide;

  // Frustum volume V = (H / 3) * (A_top + A_bot + sqrt(A_top * A_bot))
  const bankTotalCbm = (depth / 3) * (topArea + bottomAreaSqM + Math.sqrt(topArea * bottomAreaSqM));
  const seamVolCbm = bottomAreaSqM * Math.max(0, input.seamThicknessM);
  const bankOverburdenCbm = Math.max(0, bankTotalCbm - seamVolCbm);
  const bankOverburdenBcy = bankOverburdenCbm * CBM_TO_BCY;

  const swellMult = 1 + Math.max(0, input.swellFactorPct) / 100;
  const looseSpoilCbm = bankOverburdenCbm * swellMult;
  const looseSpoilLcy = looseSpoilCbm * CBM_TO_BCY;

  const pitOreMetricTonnes =
    seamVolCbm * Math.max(0.1, input.seamSG) * (Math.max(1, Math.min(100, input.recoveryPct)) / 100);
  const pitOreShortTons = pitOreMetricTonnes * METRIC_TONNE_TO_SHORT_TON;

  // Estimate required spoil height if dumped onto an area equal to topArea with frustum repose angle
  const reposeRad = (Math.max(15, Math.min(45, input.spoilReposeDeg)) * Math.PI) / 180;
  const maxConeVol = (topArea * (equivSide * 0.5 * Math.tan(reposeRad))) / 3;
  const estimatedSpoilHeightM =
    looseSpoilCbm < maxConeVol
      ? Math.min(equivSide * 0.5 * Math.tan(reposeRad), looseSpoilCbm / Math.max(1, topArea * 0.65))
      : looseSpoilCbm / Math.max(1, topArea * 0.55);

  return {
    benchCount,
    overallSlopeDeg,
    horizontalSetbackM,
    bottomAreaSqM,
    bankOverburdenCbm,
    bankOverburdenBcy,
    looseSpoilCbm,
    looseSpoilLcy,
    pitOreMetricTonnes,
    pitOreShortTons,
    stripRatioImp: pitOreShortTons > 0 ? bankOverburdenBcy / pitOreShortTons : 0,
    stripRatioMet: pitOreMetricTonnes > 0 ? bankOverburdenCbm / pitOreMetricTonnes : 0,
    estimatedSpoilHeightM,
  };
}

// ============================================================================
// Underground Room-and-Pillar & Bieniawski Stability (Carlson Underground)
// ============================================================================

export interface UndergroundPillarInput {
  overburdenDepthM: number;
  miningHeightM: number;
  entryWidthM: number;
  pillarCenterXM: number;
  pillarCenterYM: number;
  /** In-situ coal/ore strength S1 in psi (classic Bieniawski default = 900 psi) */
  insituStrengthPsi: number;
  panelAreaSqM: number;
  seamSG: number;
  overburdenDensityPcf?: number;
}

export interface UndergroundPillarResult {
  solidPillarWidthM: number;
  solidPillarLengthM: number;
  widthToHeightRatio: number;
  extractionRatioPct: number;
  tributaryStressPsi: number;
  pillarStrengthPsi: number;
  safetyFactor: number;
  stabilityRating: 'Stable' | 'Marginal' | 'Unstable';
  recoverableMetricTonnes: number;
  recoverableShortTons: number;
}

export function calculateUndergroundPillarDesign(
  input: UndergroundPillarInput
): UndergroundPillarResult {
  const depthFt = Math.max(10, input.overburdenDepthM * M_TO_FT);
  const hFt = Math.max(1, input.miningHeightM * M_TO_FT);
  const entryFt = Math.max(4, input.entryWidthM * M_TO_FT);
  const cxFt = Math.max(entryFt + 4, input.pillarCenterXM * M_TO_FT);
  const cyFt = Math.max(entryFt + 4, input.pillarCenterYM * M_TO_FT);

  const wpFt = Math.max(1, cxFt - entryFt);
  const lpFt = Math.max(1, cyFt - entryFt);

  const pillarAreaSqFt = wpFt * lpFt;
  const totalCellSqFt = cxFt * cyFt;
  const extractionRatio = Math.max(0, Math.min(0.95, 1 - pillarAreaSqFt / totalCellSqFt));

  // Tributary area vertical stress (psi): 1.1 psi/ft overburden gradient (158.4 pcf)
  const psiPerFt = (input.overburdenDensityPcf ?? 158.4) / 144;
  const svPsi = psiPerFt * depthFt;
  const tributaryStressPsi = svPsi / Math.max(0.05, 1 - extractionRatio);

  // Mark-Bieniawski Pillar Strength formula: Sp = S1 * (0.64 + 0.54*(Wp/H) - 0.18*(Wp^2/(H*Lp)))
  const minDimFt = Math.min(wpFt, lpFt);
  const maxDimFt = Math.max(wpFt, lpFt);
  const whRatio = minDimFt / hFt;
  const s1 = Math.max(200, input.insituStrengthPsi);
  const pillarStrengthPsi =
    s1 * (0.64 + 0.54 * (minDimFt / hFt) - 0.18 * ((minDimFt * minDimFt) / (hFt * maxDimFt)));

  const safetyFactor = pillarStrengthPsi / Math.max(1, tributaryStressPsi);
  const stabilityRating: UndergroundPillarResult['stabilityRating'] =
    safetyFactor >= 1.5 ? 'Stable' : safetyFactor >= 1.2 ? 'Marginal' : 'Unstable';

  const panelVolCbm = Math.max(0, input.panelAreaSqM) * Math.max(0.1, input.miningHeightM);
  const recoverableMetricTonnes = panelVolCbm * Math.max(0.1, input.seamSG) * extractionRatio;

  return {
    solidPillarWidthM: wpFt * FT_TO_M,
    solidPillarLengthM: lpFt * FT_TO_M,
    widthToHeightRatio: whRatio,
    extractionRatioPct: extractionRatio * 100,
    tributaryStressPsi,
    pillarStrengthPsi,
    safetyFactor,
    stabilityRating,
    recoverableMetricTonnes,
    recoverableShortTons: recoverableMetricTonnes * METRIC_TONNE_TO_SHORT_TON,
  };
}

// ============================================================================
// Production Timing Schedule & Haul Cycle Calculator (Carlson Pit Timing)
// ============================================================================

export interface TimingBlockInput {
  id: string;
  name: string;
  overburdenBcy: number;
  cleanShortTons: number;
  difficultyFactor: number; // 1.0 = normal, 1.2 = 20% slower
  ashPct?: number;
  sulfurPct?: number;
}

export interface TimingScheduleConfig {
  blocks: TimingBlockInput[];
  /** Primary fleet overburden stripping rate (BCY/hr) */
  fleetRateBcyPerHr: number;
  /** Coal/ore loading cap (short tons/hr) */
  oreCapTonsPerHr: number;
  shiftsPerDay: number;
  hoursPerShift: number;
  operatingDaysPerMonth: number;
  availabilityPct: number;
}

export interface TimingBlockScheduleRow {
  id: string;
  name: string;
  startMonth: number;
  endMonth: number;
  durationMonths: number;
  overburdenBcy: number;
  cleanShortTons: number;
  stripRatioBcyPerTon: number;
  monthlyTons: number;
  ashPct?: number;
  sulfurPct?: number;
}

export interface TimingScheduleResult {
  rows: TimingBlockScheduleRow[];
  totalMonths: number;
  totalYears: number;
  totalCleanShortTons: number;
  totalOverburdenBcy: number;
  effectiveMonthlyHours: number;
}

export function calculateProductionTiming(cfg: TimingScheduleConfig): TimingScheduleResult {
  const effectiveMonthlyHours = Math.max(
    1,
    cfg.shiftsPerDay *
      cfg.hoursPerShift *
      cfg.operatingDaysPerMonth *
      (Math.max(10, Math.min(100, cfg.availabilityPct)) / 100)
  );

  let cursorMonth = 0;
  const rows: TimingBlockScheduleRow[] = [];

  for (const blk of cfg.blocks) {
    const diff = Math.max(0.5, blk.difficultyFactor || 1);
    const hrsForOb = blk.overburdenBcy / Math.max(1, cfg.fleetRateBcyPerHr / diff);
    const hrsForOre = blk.cleanShortTons / Math.max(1, cfg.oreCapTonsPerHr / diff);
    const requiredHours = Math.max(hrsForOb, hrsForOre, 1);
    const durationMonths = requiredHours / effectiveMonthlyHours;

    rows.push({
      id: blk.id,
      name: blk.name,
      startMonth: cursorMonth,
      endMonth: cursorMonth + durationMonths,
      durationMonths,
      overburdenBcy: blk.overburdenBcy,
      cleanShortTons: blk.cleanShortTons,
      stripRatioBcyPerTon: blk.cleanShortTons > 0 ? blk.overburdenBcy / blk.cleanShortTons : 0,
      monthlyTons: durationMonths > 0 ? blk.cleanShortTons / durationMonths : 0,
      ashPct: blk.ashPct,
      sulfurPct: blk.sulfurPct,
    });
    cursorMonth += durationMonths;
  }

  return {
    rows,
    totalMonths: cursorMonth,
    totalYears: cursorMonth / 12,
    totalCleanShortTons: rows.reduce((s, r) => s + r.cleanShortTons, 0),
    totalOverburdenBcy: rows.reduce((s, r) => s + r.overburdenBcy, 0),
    effectiveMonthlyHours,
  };
}

export interface HaulCycleInput {
  oneWayDistanceM: number;
  averageGradePct: number;
  rollingResistancePct: number;
  loadedSpeedKmh: number;
  emptySpeedKmh: number;
  loadTimeMin: number;
  spotAndDumpTimeMin: number;
  truckPayloadShortTons: number;
  targetTonsPerHour: number;
  costPerTruckHourUsd: number;
}

export interface HaulCycleResult {
  haulTimeMin: number;
  returnTimeMin: number;
  totalCycleMin: number;
  tripsPerHourPerTruck: number;
  tonsPerHourPerTruck: number;
  trucksRequired: number;
  estimatedCostPerTonUsd: number;
  effectiveGradePct: number;
}

export function calculateHaulCycle(input: HaulCycleInput): HaulCycleResult {
  const distKm = Math.max(0.05, input.oneWayDistanceM / 1000);
  const effGrade = input.averageGradePct + input.rollingResistancePct;
  // Penalize loaded speed realistically on steeper effective grades
  const gradeSpeedFactor = Math.max(0.35, 1 - Math.max(0, effGrade - 4) * 0.045);
  const effLoadedKmh = Math.max(6, input.loadedSpeedKmh * gradeSpeedFactor);
  const effEmptyKmh = Math.max(10, input.emptySpeedKmh);

  const haulTimeMin = (distKm / effLoadedKmh) * 60;
  const returnTimeMin = (distKm / effEmptyKmh) * 60;
  const totalCycleMin =
    haulTimeMin +
    returnTimeMin +
    Math.max(0.5, input.loadTimeMin) +
    Math.max(0.5, input.spotAndDumpTimeMin);

  const tripsPerHourPerTruck = 60 / totalCycleMin;
  const tonsPerHourPerTruck = tripsPerHourPerTruck * Math.max(1, input.truckPayloadShortTons);
  const trucksRequired = Math.max(1, Math.ceil(input.targetTonsPerHour / Math.max(0.1, tonsPerHourPerTruck)));
  const estimatedCostPerTonUsd =
    (trucksRequired * Math.max(0, input.costPerTruckHourUsd)) / Math.max(1, input.targetTonsPerHour);

  return {
    haulTimeMin,
    returnTimeMin,
    totalCycleMin,
    tripsPerHourPerTruck,
    tonsPerHourPerTruck,
    trucksRequired,
    estimatedCostPerTonUsd,
    effectiveGradePct: effGrade,
  };
}
