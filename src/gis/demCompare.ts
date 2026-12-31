/**
 * TopoPress GIS — Multi-DEM Parser, Grid Comparison Engine & Float32 GeoTIFF/ASCII Exporter
 *
 * Supports:
 * - Loading real DEM files: GeoTIFF (.tif/.tiff via geotiff.js), ESRI ASCII Grid (.asc/.grd/.dem),
 *   and regular gridded XYZ (.xyz/.txt)
 * - Automatic CRS conversion for WGS84, Web Mercator (EPSG:3857), and UTM Zones (EPSG:326xx/327xx/269xx/267xx)
 * - Cell-by-cell grid comparison across 2..N DEMs:
 *     - Minimum Elevation (lowest value from all grids per cell)
 *     - Maximum Elevation (highest value from all grids per cell)
 *     - Mean Elevation (average of valid grids per cell)
 *     - Elevation Difference (Grid A − Grid B) with Cut/Fill volume calculation
 *     - Elevation Range (Max − Min)
 * - Exporting output DEM grids as true 32-bit IEEE Float GeoTIFF (.tif) or ESRI ASCII Grid (.asc)
 */

import { fromArrayBuffer } from 'geotiff';
import type {
  BBox,
  CropPolygonMask,
  ElevationGridData,
  GISLayer,
  RasterShaderConfig,
  TerrainShaderMode,
} from './types';
import type { ElevationGrid } from './elevation';
import { pointInCropMask } from './polygonCrop';
import {
  FT_TO_M,
  projectToWGS84,
  resolveGeoKeysToProj4,
  resolveProj4Def,
  US_FT_TO_M,
  type ResolvedProjection,
} from './projectionEngine';

const M_TO_FT = 3.280839895;

export type DemCompareOperation = 'min' | 'max' | 'mean' | 'diff' | 'range';
export type DemExtentMode = 'union' | 'intersection';
export type DemNoDataMode = 'ignore' | 'strict';
export type DemResampleMode = 'bilinear' | 'nearest';
export type DemResolutionMode = 'finest' | 'custom-ground' | 'custom-dims';

export interface DemInputItem {
  id: string;
  name: string;
  grid: ElevationGridData;
}

export interface DemCompareOptions {
  operation: DemCompareOperation;
  extentMode: DemExtentMode;
  noDataMode: DemNoDataMode;
  resampleMode: DemResampleMode;
  resolutionMode: DemResolutionMode;
  /** Desired cell size in meters when resolutionMode === 'custom-ground' */
  customCellSizeM?: number;
  /** Desired output columns/rows when resolutionMode === 'custom-dims' */
  customCols?: number;
  customRows?: number;
  /** Safety upper bound on grid dimension per axis (default 1024) */
  maxDimension?: number;
  /** Optional polygon crop boundary: only evaluate & output cells inside this polygon */
  cropPolygon?: CropPolygonMask | null;
}

export interface DemInputContribution {
  id: string;
  name: string;
  winningCells: number;
  winningPct: number;
}

export interface DemCompareStats {
  cols: number;
  rows: number;
  totalCells: number;
  validCells: number;
  noDataCells: number;
  coveragePct: number;
  minM: number;
  maxM: number;
  meanM: number;
  cellSizeXM: number;
  cellSizeYM: number;
  contributions: DemInputContribution[];
  cutVolumeM3?: number;
  fillVolumeM3?: number;
  netVolumeM3?: number;
  croppedByLabel?: string;
  croppedOutCells?: number;
  elapsedMs: number;
}

export interface DemCompareResult {
  grid: ElevationGridData;
  stats: DemCompareStats;
}

/* ============================================================================
 * Coordinate Reference System (CRS) helpers for GeoTIFF / ASCII Grid bounds
 * ========================================================================== */

function webMercatorToLonLat(x: number, y: number): [number, number] {
  const lon = (x / 20037508.34) * 180;
  let lat = (y / 20037508.34) * 180;
  lat = (180 / Math.PI) * (2 * Math.atan(Math.exp((lat * Math.PI) / 180)) - Math.PI / 2);
  return [lon, lat];
}

/** Inverse Transverse Mercator (WGS84 / GRS80 ellipsoid) for UTM zones */
function utmToLonLat(
  easting: number,
  northing: number,
  zone: number,
  northern: boolean
): [number, number] {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const eSq = f * (2 - f);
  const ePrimeSq = eSq / (1 - eSq);
  const k0 = 0.9996;

  const x = easting - 500000.0;
  const y = northern ? northing : northing - 10000000.0;

  const M = y / k0;
  const mu =
    M /
    (a * (1 - eSq / 4 - (3 * eSq * eSq) / 64 - (5 * eSq * eSq * eSq) / 256));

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

function isGeographicExtent(minX: number, minY: number, maxX: number, maxY: number): boolean {
  return (
    Number.isFinite(minX) &&
    Number.isFinite(minY) &&
    Number.isFinite(maxX) &&
    Number.isFinite(maxY) &&
    minX >= -180.5 &&
    maxX <= 180.5 &&
    minY >= -90.5 &&
    maxY <= 90.5 &&
    maxX > minX &&
    maxY > minY
  );
}

function resolveBoundsToWGS84(
  rawBounds: [number, number, number, number],
  projectedEpsg: number | undefined,
  linearUnitToMeters: number,
  fallbackBBox: BBox,
  resolvedGeoProj?: ResolvedProjection | null
): {
  bbox: BBox;
  nativeBounds?: { minX: number; minY: number; maxX: number; maxY: number };
  nativeCrs: string;
  georeferenced: boolean;
} {
  const [rawMinX, rawMinY, rawMaxX, rawMaxY] = rawBounds;
  const minX = Math.min(rawMinX, rawMaxX);
  const maxX = Math.max(rawMinX, rawMaxX);
  const minY = Math.min(rawMinY, rawMaxY);
  const maxY = Math.max(rawMinY, rawMaxY);

  // Already geographic degrees (WGS84 / NAD83 geographic)
  if (isGeographicExtent(minX, minY, maxX, maxY)) {
    return {
      bbox: { minLon: minX, minLat: minY, maxLon: maxX, maxLat: maxY },
      nativeCrs: 'EPSG:4326',
      georeferenced: true,
    };
  }

  const nativeBounds = { minX, minY, maxX, maxY };

  // 1. Exact proj4 projection from GeoTIFF GeoKeys or EPSG registry (handles ALL State Plane, UTM, Albers, LCC, TM, 32767!)
  const proj =
    resolvedGeoProj ??
    (projectedEpsg && projectedEpsg !== 32767 ? resolveProj4Def(`EPSG:${projectedEpsg}`) : null);

  if (proj && proj.units !== 'degrees') {
    const rawPts: Array<[number, number]> = [
      [minX, minY],
      [maxX, minY],
      [maxX, maxY],
      [minX, maxY],
    ];
    const geoPts = rawPts.map((pt) => projectToWGS84(pt, proj.def));
    if (geoPts.every((p): p is [number, number] => p !== null)) {
      const lons = geoPts.map((p) => p[0]);
      const lats = geoPts.map((p) => p[1]);
      const minLon = Math.min(...lons);
      const maxLon = Math.max(...lons);
      const minLat = Math.min(...lats);
      const maxLat = Math.max(...lats);
      if (isGeographicExtent(minLon, minLat, maxLon, maxLat)) {
        return {
          bbox: { minLon, minLat, maxLon, maxLat },
          nativeBounds,
          nativeCrs: proj.code,
          georeferenced: true,
        };
      }
    }
  }

  // 2. Fallback analytic UTM for any UTM code if proj4 was somehow skipped
  if (projectedEpsg) {
    let zone = 0;
    let northern = true;
    if (projectedEpsg >= 32601 && projectedEpsg <= 32660) {
      zone = projectedEpsg - 32600;
      northern = true;
    } else if (projectedEpsg >= 32701 && projectedEpsg <= 32760) {
      zone = projectedEpsg - 32700;
      northern = false;
    } else if (projectedEpsg >= 26901 && projectedEpsg <= 26923) {
      zone = projectedEpsg - 26900;
      northern = true;
    } else if (projectedEpsg >= 26701 && projectedEpsg <= 26723) {
      zone = projectedEpsg - 26700;
      northern = true;
    }

    if (zone >= 1 && zone <= 60) {
      const mMinX = minX * linearUnitToMeters;
      const mMaxX = maxX * linearUnitToMeters;
      const mMinY = minY * linearUnitToMeters;
      const mMaxY = maxY * linearUnitToMeters;
      const c1 = utmToLonLat(mMinX, mMinY, zone, northern);
      const c2 = utmToLonLat(mMaxX, mMinY, zone, northern);
      const c3 = utmToLonLat(mMaxX, mMaxY, zone, northern);
      const c4 = utmToLonLat(mMinX, mMaxY, zone, northern);
      const minLon = Math.min(c1[0], c2[0], c3[0], c4[0]);
      const maxLon = Math.max(c1[0], c2[0], c3[0], c4[0]);
      const minLat = Math.min(c1[1], c2[1], c3[1], c4[1]);
      const maxLat = Math.max(c1[1], c2[1], c3[1], c4[1]);
      if (isGeographicExtent(minLon, minLat, maxLon, maxLat)) {
        return {
          bbox: { minLon, minLat, maxLon, maxLat },
          nativeBounds,
          nativeCrs: `EPSG:${projectedEpsg}`,
          georeferenced: true,
        };
      }
    }
  }

  // 3. Guarded Web Mercator heuristic (only if no projectedEpsg AND result is within 45 deg of current map longitude)
  if (
    !projectedEpsg &&
    Math.abs(minX) <= 20037509 &&
    Math.abs(maxX) <= 20037509 &&
    Math.abs(minY) <= 20037509 &&
    Math.abs(maxY) <= 20037509 &&
    (Math.abs(minX) > 1000000 || Math.abs(minY) > 1000000)
  ) {
    const [minLon, minLat] = webMercatorToLonLat(minX, minY);
    const [maxLon, maxLat] = webMercatorToLonLat(maxX, maxY);
    const viewLon = (fallbackBBox.minLon + fallbackBBox.maxLon) / 2;
    const candLon = (minLon + maxLon) / 2;
    if (isGeographicExtent(minLon, minLat, maxLon, maxLat) && Math.abs(candLon - viewLon) < 45) {
      return {
        bbox: { minLon, minLat, maxLon, maxLat },
        nativeBounds,
        nativeCrs: 'EPSG:3857',
        georeferenced: true,
      };
    }
  }

  // Unrecognized projected/local CRS: preserve exact nativeBounds so multiple grids in the
  // same local projection align cell-for-cell, and map onto fallbackBBox proportionally for display.
  const dx = Math.max(1e-6, maxX - minX);
  const dy = Math.max(1e-6, maxY - minY);
  const aspect = dx / dy;
  const centerLon = (fallbackBBox.minLon + fallbackBBox.maxLon) / 2;
  const centerLat = (fallbackBBox.minLat + fallbackBBox.maxLat) / 2;
  const spanLat = Math.max(0.002, (fallbackBBox.maxLat - fallbackBBox.minLat) * 0.6);
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
  const spanLon = (spanLat * aspect) / cosLat;

  return {
    bbox: {
      minLon: centerLon - spanLon / 2,
      maxLon: centerLon + spanLon / 2,
      minLat: centerLat - spanLat / 2,
      maxLat: centerLat + spanLat / 2,
    },
    nativeBounds,
    nativeCrs: projectedEpsg ? `EPSG:${projectedEpsg}` : 'LOCAL_PROJECTED',
    georeferenced: false,
  };
}

function isNoDataValue(v: number, declaredNoData?: number | null): boolean {
  if (!Number.isFinite(v)) return true;
  if (declaredNoData != null && Number.isFinite(declaredNoData)) {
    const tol = Math.max(1e-5, Math.abs(declaredNoData) * 1e-6);
    if (Math.abs(v - declaredNoData) <= tol) return true;
  }
  if (v <= -9998.5 || v <= -32767.5 || Math.abs(v) > 1e8) return true;
  return false;
}

function computeMinMax(values: Float32Array): { minM: number; maxM: number; validCount: number } {
  let minM = Infinity;
  let maxM = -Infinity;
  let validCount = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v)) {
      if (v < minM) minM = v;
      if (v > maxM) maxM = v;
      validCount++;
    }
  }
  if (validCount === 0) return { minM: 0, maxM: 1, validCount: 0 };
  return { minM, maxM, validCount };
}

/**
 * Downsample an oversized elevation grid (e.g. > 2048 px) cleanly while preserving NoData,
 * preventing browser memory exhaustion on huge multi-hundred-megapixel GeoTIFFs.
 */
function capGridSizeIfNeeded(
  rawValues: Float32Array,
  cols: number,
  rows: number,
  maxDim = 1536
): { values: Float32Array; cols: number; rows: number } {
  if (cols <= maxDim && rows <= maxDim) {
    return { values: rawValues, cols, rows };
  }
  const scale = Math.min(maxDim / cols, maxDim / rows);
  const newCols = Math.max(2, Math.round(cols * scale));
  const newRows = Math.max(2, Math.round(rows * scale));
  const out = new Float32Array(newCols * newRows);
  for (let r = 0; r < newRows; r++) {
    const srcR = Math.min(rows - 1, Math.floor((r + 0.5) * (rows / newRows)));
    for (let c = 0; c < newCols; c++) {
      const srcC = Math.min(cols - 1, Math.floor((c + 0.5) * (cols / newCols)));
      out[r * newCols + c] = rawValues[srcR * cols + srcC];
    }
  }
  return { values: out, cols: newCols, rows: newRows };
}

/* ============================================================================
 * Real DEM File Parsers: GeoTIFF (.tif/.tiff), ESRI ASCII (.asc/.dem/.grd), XYZ (.xyz)
 * ========================================================================== */

async function parseGeoTIFFDem(
  buffer: ArrayBuffer,
  fileName: string,
  verticalUnitOverride: 'auto' | 'm' | 'ft',
  fallbackBBox: BBox
): Promise<ElevationGridData> {
  const tiff = await fromArrayBuffer(buffer);
  const image = await tiff.getImage();
  const rawCols = image.getWidth();
  const rawRows = image.getHeight();
  if (rawCols < 2 || rawRows < 2) {
    throw new Error(`GeoTIFF "${fileName}" has invalid dimensions (${rawCols}x${rawRows}).`);
  }

  const geoKeys = (image.getGeoKeys?.() ?? {}) as Record<string, unknown>;
  const projectedEpsg =
    typeof geoKeys.ProjectedCSTypeGeoKey === 'number' ? geoKeys.ProjectedCSTypeGeoKey : undefined;
  const projLinearUnit =
    typeof geoKeys.ProjLinearUnitsGeoKey === 'number' ? geoKeys.ProjLinearUnitsGeoKey : undefined;
  const linearUnitToMeters =
    projLinearUnit === 9003 ? US_FT_TO_M : projLinearUnit === 9002 ? FT_TO_M : 1.0;

  // Vertical unit auto-detection from GeoTIFF VerticalUnitsGeoKey (9002=ft, 9003=US survey ft, 9001=m)
  const verticalKey =
    typeof geoKeys.VerticalUnitsGeoKey === 'number' ? geoKeys.VerticalUnitsGeoKey : undefined;
  const detectedUnit: 'm' | 'ft' =
    verticalUnitOverride !== 'auto'
      ? verticalUnitOverride
      : verticalKey === 9002 || verticalKey === 9003
        ? 'ft'
        : 'm';
  const zScale = detectedUnit === 'ft' ? (verticalKey === 9003 ? US_FT_TO_M : FT_TO_M) : 1.0;

  const resolvedGeoProj = resolveGeoKeysToProj4(geoKeys);

  let rawBounds: [number, number, number, number] | null = null;
  try {
    const bb = image.getBoundingBox();
    if (bb && bb.length === 4 && bb.every((n) => Number.isFinite(n))) {
      rawBounds = [bb[0], bb[1], bb[2], bb[3]];
    }
  } catch {
    rawBounds = null;
  }

  const resolved = rawBounds
    ? resolveBoundsToWGS84(rawBounds, projectedEpsg, linearUnitToMeters, fallbackBBox, resolvedGeoProj)
    : {
        bbox: { ...fallbackBBox },
        nativeBounds: undefined,
        nativeCrs: 'EPSG:4326',
        georeferenced: false,
      };

  const noDataVal = image.getGDALNoData();

  // Read band 0 (elevation band); downsample during read if image is very large
  const maxDim = 1536;
  const needsDownsample = rawCols > maxDim || rawRows > maxDim;
  const targetScale = needsDownsample ? Math.min(maxDim / rawCols, maxDim / rawRows) : 1;
  const outCols = needsDownsample ? Math.max(2, Math.round(rawCols * targetScale)) : rawCols;
  const outRows = needsDownsample ? Math.max(2, Math.round(rawRows * targetScale)) : rawRows;

  const rasters = await image.readRasters({
    samples: [0],
    width: outCols,
    height: outRows,
    interleave: false,
  });

  const band0 = rasters[0] as ArrayLike<number>;
  if (!band0 || band0.length < outCols * outRows) {
    throw new Error(`Could not read elevation band from GeoTIFF "${fileName}".`);
  }

  const values = new Float32Array(outCols * outRows);
  for (let i = 0; i < outCols * outRows; i++) {
    const raw = Number(band0[i]);
    values[i] = isNoDataValue(raw, noDataVal) ? Number.NaN : raw * zScale;
  }

  const { minM, maxM, validCount } = computeMinMax(values);
  if (validCount === 0) {
    throw new Error(`GeoTIFF "${fileName}" contains no valid elevation cells.`);
  }

  return {
    cols: outCols,
    rows: outRows,
    bbox: resolved.bbox,
    nativeBounds: resolved.nativeBounds,
    nativeCrs: resolved.nativeCrs,
    values,
    minM,
    maxM,
    noDataValue: noDataVal ?? -9999,
    source: `GeoTIFF (${fileName})`,
    originalVerticalUnit: detectedUnit,
    georeferenced: resolved.georeferenced,
  };
}

function parseASCIIGridDem(
  text: string,
  fileName: string,
  verticalUnit: 'm' | 'ft',
  fallbackBBox: BBox
): ElevationGridData {
  const lines = text.split(/\r?\n/);
  let ncols = 0;
  let nrows = 0;
  let xll = 0;
  let yll = 0;
  let xllIsCenter = false;
  let yllIsCenter = false;
  let dx = 0;
  let dy = 0;
  let noData = -9999;

  let dataStartLine = 0;
  for (let i = 0; i < Math.min(20, lines.length); i++) {
    const line = lines[i].trim();
    if (!line) {
      dataStartLine = i + 1;
      continue;
    }
    const parts = line.split(/\s+/);
    const key = parts[0].toLowerCase();
    const val = Number(parts[1]);
    if (key === 'ncols') {
      ncols = Math.round(val);
      dataStartLine = i + 1;
    } else if (key === 'nrows') {
      nrows = Math.round(val);
      dataStartLine = i + 1;
    } else if (key === 'xllcorner') {
      xll = val;
      xllIsCenter = false;
      dataStartLine = i + 1;
    } else if (key === 'xllcenter') {
      xll = val;
      xllIsCenter = true;
      dataStartLine = i + 1;
    } else if (key === 'yllcorner') {
      yll = val;
      yllIsCenter = false;
      dataStartLine = i + 1;
    } else if (key === 'yllcenter') {
      yll = val;
      yllIsCenter = true;
      dataStartLine = i + 1;
    } else if (key === 'cellsize') {
      dx = val;
      dy = val;
      dataStartLine = i + 1;
    } else if (key === 'dx') {
      dx = val;
      dataStartLine = i + 1;
    } else if (key === 'dy') {
      dy = val;
      dataStartLine = i + 1;
    } else if (key === 'nodata_value' || key === 'nodata') {
      noData = val;
      dataStartLine = i + 1;
    } else {
      break;
    }
  }

  if (ncols < 2 || nrows < 2 || dx <= 0 || dy <= 0) {
    throw new Error(`Invalid ESRI ASCII Grid header in "${fileName}".`);
  }

  const zScale = verticalUnit === 'ft' ? FT_TO_M : 1.0;
  const rawValues = new Float32Array(ncols * nrows);
  rawValues.fill(Number.NaN);

  let idx = 0;
  const total = ncols * nrows;
  for (let i = dataStartLine; i < lines.length && idx < total; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const tokens = trimmed.split(/\s+/);
    for (let t = 0; t < tokens.length && idx < total; t++) {
      const n = Number(tokens[t]);
      rawValues[idx++] = isNoDataValue(n, noData) ? Number.NaN : n * zScale;
    }
  }

  const capped = capGridSizeIfNeeded(rawValues, ncols, nrows);
  const { minM, maxM, validCount } = computeMinMax(capped.values);
  if (validCount === 0) {
    throw new Error(`ASCII Grid "${fileName}" contains no valid elevation cells.`);
  }

  const minX = xllIsCenter ? xll - dx * 0.5 : xll;
  const minY = yllIsCenter ? yll - dy * 0.5 : yll;
  const maxX = minX + ncols * dx;
  const maxY = minY + nrows * dy;

  const resolved = resolveBoundsToWGS84([minX, minY, maxX, maxY], undefined, 1.0, fallbackBBox);

  return {
    cols: capped.cols,
    rows: capped.rows,
    bbox: resolved.bbox,
    nativeBounds: resolved.nativeBounds,
    nativeCrs: resolved.nativeCrs,
    values: capped.values,
    minM,
    maxM,
    noDataValue: noData,
    source: `ESRI ASCII Grid (${fileName})`,
    originalVerticalUnit: verticalUnit,
    georeferenced: resolved.georeferenced,
  };
}

function parseXYZGridDem(
  text: string,
  fileName: string,
  verticalUnit: 'm' | 'ft',
  fallbackBBox: BBox
): ElevationGridData {
  const lines = text.split(/\r?\n/);
  const pts: Array<[number, number, number]> = [];
  const xSet = new Set<number>();
  const ySet = new Set<number>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const parts = line.split(/[,\s;\t]+/).filter(Boolean);
    if (parts.length < 3) continue;
    const x = Number(parts[0]);
    const y = Number(parts[1]);
    const z = Number(parts[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    // Quantize slightly to prevent floating point drift when forming grid axes
    const qx = Number(x.toFixed(7));
    const qy = Number(y.toFixed(7));
    pts.push([qx, qy, z]);
    xSet.add(qx);
    ySet.add(qy);
  }

  if (pts.length < 4 || xSet.size < 2 || ySet.size < 2) {
    throw new Error(`XYZ file "${fileName}" does not contain a valid regular elevation grid.`);
  }

  const xs = Array.from(xSet).sort((a, b) => a - b);
  const ys = Array.from(ySet).sort((a, b) => b - a); // North (row 0) -> South
  const cols = xs.length;
  const rows = ys.length;

  if (cols * rows > 16_000_000) {
    throw new Error(`XYZ grid "${fileName}" appears irregular (${cols} × ${rows} unique axes).`);
  }

  const xIdx = new Map<number, number>();
  xs.forEach((v, i) => xIdx.set(v, i));
  const yIdx = new Map<number, number>();
  ys.forEach((v, i) => yIdx.set(v, i));

  const zScale = verticalUnit === 'ft' ? FT_TO_M : 1.0;
  const rawValues = new Float32Array(cols * rows);
  rawValues.fill(Number.NaN);

  for (const [x, y, z] of pts) {
    const c = xIdx.get(x);
    const r = yIdx.get(y);
    if (c !== undefined && r !== undefined && !isNoDataValue(z)) {
      rawValues[r * cols + c] = z * zScale;
    }
  }

  const capped = capGridSizeIfNeeded(rawValues, cols, rows);
  const { minM, maxM, validCount } = computeMinMax(capped.values);
  if (validCount === 0) {
    throw new Error(`XYZ file "${fileName}" contains no valid elevation values.`);
  }

  const minX = xs[0];
  const maxX = xs[xs.length - 1];
  const minY = ys[ys.length - 1];
  const maxY = ys[0];
  const resolved = resolveBoundsToWGS84([minX, minY, maxX, maxY], undefined, 1.0, fallbackBBox);

  return {
    cols: capped.cols,
    rows: capped.rows,
    bbox: resolved.bbox,
    nativeBounds: resolved.nativeBounds,
    nativeCrs: resolved.nativeCrs,
    values: capped.values,
    minM,
    maxM,
    noDataValue: -9999,
    source: `XYZ Grid (${fileName})`,
    originalVerticalUnit: verticalUnit,
    georeferenced: resolved.georeferenced,
  };
}

/**
 * Parse a local DEM file (.tif, .tiff, .asc, .grd, .dem, .xyz, .txt) into an ElevationGridData.
 */
export async function parseDEMFile(
  file: File,
  verticalUnit: 'auto' | 'm' | 'ft' = 'auto',
  fallbackBBox: BBox = { minLon: -79.2, minLat: 37.9, maxLon: -79.1, maxLat: 38.0 }
): Promise<ElevationGridData> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'tif' || ext === 'tiff' || ext === 'geotiff') {
    const buf = await file.arrayBuffer();
    return parseGeoTIFFDem(buf, file.name, verticalUnit, fallbackBBox);
  }

  const text = await file.text();
  const unitForText: 'm' | 'ft' = verticalUnit === 'ft' ? 'ft' : 'm';

  if (ext === 'asc' || ext === 'grd' || ext === 'dem') {
    // Some .dem files are ASCII grids; check header
    if (/^\s*ncols\s+\d+/i.test(text)) {
      return parseASCIIGridDem(text, file.name, unitForText, fallbackBBox);
    }
    return parseXYZGridDem(text, file.name, unitForText, fallbackBBox);
  }

  if (ext === 'xyz' || ext === 'txt') {
    if (/^\s*ncols\s+\d+/i.test(text)) {
      return parseASCIIGridDem(text, file.name, unitForText, fallbackBBox);
    }
    return parseXYZGridDem(text, file.name, unitForText, fallbackBBox);
  }

  // Fallback sniff: TIFF magic bytes ('II' or 'MM')
  const buf = await file.arrayBuffer();
  const view = new Uint8Array(buf);
  if (
    view.length >= 4 &&
    ((view[0] === 0x49 && view[1] === 0x49 && view[2] === 42) ||
      (view[0] === 0x4d && view[1] === 0x4d && view[3] === 42))
  ) {
    return parseGeoTIFFDem(buf, file.name, verticalUnit, fallbackBBox);
  }

  throw new Error(
    `Unsupported DEM file format ".${ext}". Please load GeoTIFF (.tif/.tiff), ESRI ASCII Grid (.asc/.grd/.dem), or gridded XYZ (.xyz).`
  );
}

/** Convert an ElevationGrid returned by fetchUSGS3DEPElevationGrid into ElevationGridData */
export function fromUSGS3DEPGrid(grid: ElevationGrid): ElevationGridData {
  return {
    cols: grid.cols,
    rows: grid.rows,
    bbox: { ...grid.bbox },
    nativeCrs: 'EPSG:4326',
    values: new Float32Array(grid.values),
    minM: grid.minM,
    maxM: grid.maxM,
    noDataValue: -9999,
    source: grid.source,
    originalVerticalUnit: 'm',
    georeferenced: true,
  };
}

/** Create a first-class GISLayer from an ElevationGridData */
export function createDEMLayerFromGrid(
  name: string,
  format: string,
  grid: ElevationGridData,
  shaderMode: TerrainShaderMode = 'hypsometric',
  group = 'Terrain & Elevation',
  extraMetadata?: Record<string, string>
): GISLayer {
  const minElev = Number.isFinite(grid.minM) ? Math.floor(grid.minM) : 0;
  const maxElev = Number.isFinite(grid.maxM)
    ? Math.max(minElev + 1, Math.ceil(grid.maxM))
    : minElev + 100;

  return {
    id: `dem-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    kind: 'raster',
    group,
    visible: true,
    opacity: 0.88,
    blendMode: 'source-over',
    crs: grid.nativeCrs || 'EPSG:4326',
    format,
    bounds: { ...grid.bbox },
    elevationGrid: grid,
    rasterShader: {
      mode: shaderMode,
      azimuth: 315,
      altitude: 45,
      zFactor: 1.5,
      minElevationM: minElev,
      maxElevationM: maxElev,
      contourOverlay: false,
    },
    metadata: {
      Grid: `${grid.cols} × ${grid.rows} cells`,
      'Elevation Range': `${grid.minM.toFixed(2)} m – ${grid.maxM.toFixed(2)} m (${(grid.minM * M_TO_FT).toFixed(1)} ft – ${(grid.maxM * M_TO_FT).toFixed(1)} ft)`,
      Source: grid.source,
      ...(extraMetadata ?? {}),
    },
  };
}

/* ============================================================================
 * Sampling & Grid Comparison Engine
 * ========================================================================== */

interface CoordRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function getGridRect(grid: ElevationGridData, useNative: boolean): CoordRect {
  if (useNative && grid.nativeBounds) {
    return grid.nativeBounds;
  }
  return {
    minX: grid.bbox.minLon,
    minY: grid.bbox.minLat,
    maxX: grid.bbox.maxLon,
    maxY: grid.bbox.maxLat,
  };
}

/** Sample an ElevationGridData at a given coordinate (in geographic lon/lat or native X/Y). Returns NaN outside bounds or on NoData. */
export function sampleElevationGridAt(
  grid: ElevationGridData,
  x: number,
  y: number,
  interpolation: DemResampleMode = 'bilinear',
  useNative = false
): number {
  const rect = getGridRect(grid, useNative);
  if (x < rect.minX || x > rect.maxX || y < rect.minY || y > rect.maxY) {
    return Number.NaN;
  }

  const u = (x - rect.minX) / Math.max(1e-12, rect.maxX - rect.minX);
  const v = (rect.maxY - y) / Math.max(1e-12, rect.maxY - rect.minY); // row 0 = north/maxY

  // Pixel-center aligned coordinates: cell center c is at (c + 0.5) / cols
  const fc = u * grid.cols - 0.5;
  const fr = v * grid.rows - 0.5;

  if (interpolation === 'nearest') {
    const c = Math.max(0, Math.min(grid.cols - 1, Math.round(fc)));
    const r = Math.max(0, Math.min(grid.rows - 1, Math.round(fr)));
    return grid.values[r * grid.cols + c];
  }

  const c0 = Math.max(0, Math.min(grid.cols - 1, Math.floor(fc)));
  const r0 = Math.max(0, Math.min(grid.rows - 1, Math.floor(fr)));
  const c1 = Math.min(grid.cols - 1, c0 + 1);
  const r1 = Math.min(grid.rows - 1, r0 + 1);
  const tx = Math.max(0, Math.min(1, fc - c0));
  const ty = Math.max(0, Math.min(1, fr - r0));

  const z00 = grid.values[r0 * grid.cols + c0];
  const z10 = grid.values[r0 * grid.cols + c1];
  const z01 = grid.values[r1 * grid.cols + c0];
  const z11 = grid.values[r1 * grid.cols + c1];

  // Fast path: all 4 neighbors valid
  if (Number.isFinite(z00) && Number.isFinite(z10) && Number.isFinite(z01) && Number.isFinite(z11)) {
    const top = z00 + (z10 - z00) * tx;
    const bot = z01 + (z11 - z01) * tx;
    return top + (bot - top) * ty;
  }

  // Partial-valid edge handling: weighted average of valid corners if nearest corner is valid
  const weights = [
    (1 - tx) * (1 - ty),
    tx * (1 - ty),
    (1 - tx) * ty,
    tx * ty,
  ];
  const vals = [z00, z10, z01, z11];
  let wSum = 0;
  let vSum = 0;
  for (let i = 0; i < 4; i++) {
    if (Number.isFinite(vals[i]) && weights[i] > 0) {
      wSum += weights[i];
      vSum += vals[i] * weights[i];
    }
  }
  return wSum >= 0.25 ? vSum / wSum : Number.NaN;
}

/** Estimate real ground width and height in meters for a WGS84 bounding box */
export function bboxGroundMeters(bbox: BBox): { widthM: number; heightM: number } {
  const midLatRad = (((bbox.minLat + bbox.maxLat) / 2) * Math.PI) / 180;
  const metersPerDegLat = 111320;
  const metersPerDegLon = Math.max(1000, 111320 * Math.cos(midLatRad));
  return {
    widthM: Math.max(1e-3, (bbox.maxLon - bbox.minLon) * metersPerDegLon),
    heightM: Math.max(1e-3, (bbox.maxLat - bbox.minLat) * metersPerDegLat),
  };
}

/**
 * Compare 2 or more DEM elevation grids cell-by-cell and generate a brand-new output DEM grid.
 */
export function compareElevationGrids(
  inputs: DemInputItem[],
  options: DemCompareOptions
): DemCompareResult {
  const t0 = performance.now();
  if (inputs.length < 2) {
    throw new Error('Select at least 2 DEM grids to run a terrain comparison.');
  }

  // Determine whether all inputs share a non-geographic native coordinate space
  const allHaveNative =
    inputs.every((i) => !i.grid.georeferenced && Boolean(i.grid.nativeBounds)) &&
    new Set(inputs.map((i) => i.grid.nativeCrs ?? 'LOCAL')).size === 1;

  // Compute target extent (Union or Intersection)
  const rects = inputs.map((item) => getGridRect(item.grid, allHaveNative));
  let targetRect: CoordRect;
  if (options.extentMode === 'intersection') {
    targetRect = {
      minX: Math.max(...rects.map((r) => r.minX)),
      minY: Math.max(...rects.map((r) => r.minY)),
      maxX: Math.min(...rects.map((r) => r.maxX)),
      maxY: Math.min(...rects.map((r) => r.maxY)),
    };
    if (targetRect.maxX <= targetRect.minX || targetRect.maxY <= targetRect.minY) {
      throw new Error(
        'The selected DEM grids do not overlap spatially. Switch Extent Mode to "Union (Combined Area)" or select overlapping DEMs.'
      );
    }
  } else {
    targetRect = {
      minX: Math.min(...rects.map((r) => r.minX)),
      minY: Math.min(...rects.map((r) => r.minY)),
      maxX: Math.max(...rects.map((r) => r.maxX)),
      maxY: Math.max(...rects.map((r) => r.maxY)),
    };
  }

  // Also compute corresponding WGS84 BBox for map placement
  let targetBBox: BBox;
  if (!allHaveNative) {
    targetBBox = {
      minLon: targetRect.minX,
      minLat: targetRect.minY,
      maxLon: targetRect.maxX,
      maxLat: targetRect.maxY,
    };
  } else {
    // Map union/intersection proportionally onto first input's display bbox
    const refNative = inputs[0].grid.nativeBounds!;
    const refBBox = inputs[0].grid.bbox;
    const scaleX = (refBBox.maxLon - refBBox.minLon) / Math.max(1e-9, refNative.maxX - refNative.minX);
    const scaleY = (refBBox.maxLat - refBBox.minLat) / Math.max(1e-9, refNative.maxY - refNative.minY);
    targetBBox = {
      minLon: refBBox.minLon + (targetRect.minX - refNative.minX) * scaleX,
      maxLon: refBBox.minLon + (targetRect.maxX - refNative.minX) * scaleX,
      minLat: refBBox.minLat + (targetRect.minY - refNative.minY) * scaleY,
      maxLat: refBBox.minLat + (targetRect.maxY - refNative.minY) * scaleY,
    };
  }

  // If a crop polygon is active, clip the output extent tightly to the intersection with the polygon's bbox
  const cropPoly = options.cropPolygon ?? null;
  if (cropPoly) {
    const clippedBBox: BBox = {
      minLon: Math.max(targetBBox.minLon, cropPoly.bbox.minLon),
      minLat: Math.max(targetBBox.minLat, cropPoly.bbox.minLat),
      maxLon: Math.min(targetBBox.maxLon, cropPoly.bbox.maxLon),
      maxLat: Math.min(targetBBox.maxLat, cropPoly.bbox.maxLat),
    };
    if (clippedBBox.maxLon <= clippedBBox.minLon || clippedBBox.maxLat <= clippedBBox.minLat) {
      throw new Error(
        `Crop polygon "${cropPoly.label}" does not overlap the selected DEM grids. Choose a polygon inside the DEM bounds or draw a new crop polygon over the DEMs.`
      );
    }

    if (!allHaveNative) {
      targetRect = {
        minX: clippedBBox.minLon,
        minY: clippedBBox.minLat,
        maxX: clippedBBox.maxLon,
        maxY: clippedBBox.maxLat,
      };
    } else {
      const oldLonSpan = Math.max(1e-9, targetBBox.maxLon - targetBBox.minLon);
      const oldLatSpan = Math.max(1e-9, targetBBox.maxLat - targetBBox.minLat);
      const natW = targetRect.maxX - targetRect.minX;
      const natH = targetRect.maxY - targetRect.minY;
      targetRect = {
        minX: targetRect.minX + ((clippedBBox.minLon - targetBBox.minLon) / oldLonSpan) * natW,
        maxX: targetRect.minX + ((clippedBBox.maxLon - targetBBox.minLon) / oldLonSpan) * natW,
        minY: targetRect.minY + ((clippedBBox.minLat - targetBBox.minLat) / oldLatSpan) * natH,
        maxY: targetRect.minY + ((clippedBBox.maxLat - targetBBox.minLat) / oldLatSpan) * natH,
      };
    }
    targetBBox = clippedBBox;
  }

  const ground = allHaveNative
    ? {
        widthM: Math.max(1e-3, targetRect.maxX - targetRect.minX),
        heightM: Math.max(1e-3, targetRect.maxY - targetRect.minY),
      }
    : bboxGroundMeters(targetBBox);

  // Determine output grid dimensions
  const maxDim = Math.max(64, Math.min(2048, options.maxDimension ?? 1024));
  let outCols = 256;
  let outRows = 256;

  if (options.resolutionMode === 'custom-dims') {
    outCols = Math.max(4, Math.min(maxDim, Math.round(options.customCols ?? 256)));
    outRows = Math.max(4, Math.min(maxDim, Math.round(options.customRows ?? 256)));
  } else if (options.resolutionMode === 'custom-ground') {
    const cellM = Math.max(0.05, options.customCellSizeM ?? 1.0);
    outCols = Math.max(4, Math.round(ground.widthM / cellM));
    outRows = Math.max(4, Math.round(ground.heightM / cellM));
    if (outCols > maxDim || outRows > maxDim) {
      const s = Math.min(maxDim / outCols, maxDim / outRows);
      outCols = Math.max(4, Math.round(outCols * s));
      outRows = Math.max(4, Math.round(outRows * s));
    }
  } else {
    // 'finest': use the finest cell spacing across all input DEMs
    let finestDx = Infinity;
    let finestDy = Infinity;
    for (let i = 0; i < inputs.length; i++) {
      const r = rects[i];
      const dx = (r.maxX - r.minX) / inputs[i].grid.cols;
      const dy = (r.maxY - r.minY) / inputs[i].grid.rows;
      if (dx > 0 && dx < finestDx) finestDx = dx;
      if (dy > 0 && dy < finestDy) finestDy = dy;
    }
    outCols = Math.max(4, Math.round((targetRect.maxX - targetRect.minX) / finestDx));
    outRows = Math.max(4, Math.round((targetRect.maxY - targetRect.minY) / finestDy));
    if (outCols > maxDim || outRows > maxDim) {
      const s = Math.min(maxDim / outCols, maxDim / outRows);
      outCols = Math.max(4, Math.round(outCols * s));
      outRows = Math.max(4, Math.round(outRows * s));
    }
  }

  const totalCells = outCols * outRows;
  const values = new Float32Array(totalCells);
  const winningCounts = new Uint32Array(inputs.length);

  const cellStepX = (targetRect.maxX - targetRect.minX) / outCols;
  const cellStepY = (targetRect.maxY - targetRect.minY) / outRows;
  const cellSizeXM = ground.widthM / outCols;
  const cellSizeYM = ground.heightM / outRows;
  const cellAreaM2 = cellSizeXM * cellSizeYM;

  let validCells = 0;
  let croppedOutCells = 0;
  let minM = Infinity;
  let maxM = -Infinity;
  let sumM = 0;
  let cutVolumeM3 = 0;
  let fillVolumeM3 = 0;

  const op = options.operation;
  const strict = options.noDataMode === 'strict';
  const interp = options.resampleMode;
  const numInputs = inputs.length;
  const geoStepLon = (targetBBox.maxLon - targetBBox.minLon) / outCols;
  const geoStepLat = (targetBBox.maxLat - targetBBox.minLat) / outRows;

  for (let row = 0; row < outRows; row++) {
    // Cell center Y (row 0 = north)
    const cy = targetRect.maxY - (row + 0.5) * cellStepY;
    const geoLat = targetBBox.maxLat - (row + 0.5) * geoStepLat;
    for (let col = 0; col < outCols; col++) {
      // Cell center X (col 0 = west)
      const cx = targetRect.minX + (col + 0.5) * cellStepX;
      const outIdx = row * outCols + col;

      if (cropPoly) {
        const geoLon = targetBBox.minLon + (col + 0.5) * geoStepLon;
        if (!pointInCropMask(geoLon, geoLat, cropPoly)) {
          values[outIdx] = Number.NaN;
          croppedOutCells++;
          continue;
        }
      }

      if (op === 'diff') {
        const zA = sampleElevationGridAt(inputs[0].grid, cx, cy, interp, allHaveNative);
        const zB = sampleElevationGridAt(inputs[1].grid, cx, cy, interp, allHaveNative);
        if (Number.isFinite(zA) && Number.isFinite(zB)) {
          const diff = zA - zB;
          values[outIdx] = diff;
          validCells++;
          if (diff < minM) minM = diff;
          if (diff > maxM) maxM = diff;
          sumM += diff;
          if (diff > 0) {
            fillVolumeM3 += diff * cellAreaM2;
            winningCounts[0]++;
          } else if (diff < 0) {
            cutVolumeM3 += -diff * cellAreaM2;
            winningCounts[1]++;
          }
        } else {
          values[outIdx] = Number.NaN;
        }
        continue;
      }

      let cellMin = Infinity;
      let cellMax = -Infinity;
      let cellSum = 0;
      let count = 0;
      let minWinner = -1;
      let maxWinner = -1;
      let missingAny = false;

      for (let i = 0; i < numInputs; i++) {
        const z = sampleElevationGridAt(inputs[i].grid, cx, cy, interp, allHaveNative);
        if (Number.isFinite(z)) {
          count++;
          cellSum += z;
          if (z < cellMin) {
            cellMin = z;
            minWinner = i;
          }
          if (z > cellMax) {
            cellMax = z;
            maxWinner = i;
          }
        } else {
          missingAny = true;
          if (strict) break;
        }
      }

      if (count === 0 || (strict && missingAny)) {
        values[outIdx] = Number.NaN;
        continue;
      }

      let outZ: number;
      if (op === 'min') {
        outZ = cellMin;
        if (minWinner >= 0) winningCounts[minWinner]++;
      } else if (op === 'max') {
        outZ = cellMax;
        if (maxWinner >= 0) winningCounts[maxWinner]++;
      } else if (op === 'mean') {
        outZ = cellSum / count;
        // Count contribution equally
        for (let i = 0; i < numInputs; i++) winningCounts[i]++;
      } else {
        // 'range' = max - min
        outZ = cellMax - cellMin;
        if (maxWinner >= 0) winningCounts[maxWinner]++;
      }

      values[outIdx] = outZ;
      validCells++;
      if (outZ < minM) minM = outZ;
      if (outZ > maxM) maxM = outZ;
      sumM += outZ;
    }
  }

  if (validCells === 0) {
    throw new Error(
      'Comparison produced 0 valid elevation cells. Try switching NoData Handling to "Ignore NoData" or Extent Mode to "Union".'
    );
  }

  const opLabel: Record<DemCompareOperation, string> = {
    min: 'Minimum Elevation',
    max: 'Maximum Elevation',
    mean: 'Mean Elevation',
    diff: 'Elevation Difference (A − B)',
    range: 'Elevation Range (Max − Min)',
  };

  const resultGrid: ElevationGridData = {
    cols: outCols,
    rows: outRows,
    bbox: targetBBox,
    nativeBounds: allHaveNative ? targetRect : undefined,
    nativeCrs: allHaveNative ? inputs[0].grid.nativeCrs : 'EPSG:4326',
    values,
    minM,
    maxM,
    noDataValue: -9999,
    source: cropPoly
      ? `Terrain Compare (${opLabel[op]} of ${inputs.length} DEMs, cropped to ${cropPoly.label})`
      : `Terrain Compare (${opLabel[op]} of ${inputs.length} DEMs)`,
    originalVerticalUnit: 'm',
    georeferenced: !allHaveNative,
  };

  const contributions: DemInputContribution[] = inputs.map((item, idx) => ({
    id: item.id,
    name: item.name,
    winningCells: winningCounts[idx],
    winningPct: validCells > 0 ? (winningCounts[idx] / validCells) * 100 : 0,
  }));

  const stats: DemCompareStats = {
    cols: outCols,
    rows: outRows,
    totalCells,
    validCells,
    noDataCells: totalCells - validCells,
    coveragePct: (validCells / totalCells) * 100,
    minM,
    maxM,
    meanM: sumM / validCells,
    cellSizeXM,
    cellSizeYM,
    contributions,
    cutVolumeM3: op === 'diff' ? cutVolumeM3 : undefined,
    fillVolumeM3: op === 'diff' ? fillVolumeM3 : undefined,
    netVolumeM3: op === 'diff' ? fillVolumeM3 - cutVolumeM3 : undefined,
    croppedByLabel: cropPoly?.label,
    croppedOutCells: cropPoly ? croppedOutCells : undefined,
    elapsedMs: Math.round(performance.now() - t0),
  };

  return { grid: resultGrid, stats };
}

/* ============================================================================
 * Real DEM Exporters: 32-bit IEEE Float GeoTIFF (.tif) & ESRI ASCII Grid (.asc)
 * ========================================================================== */

/**
 * Export an ElevationGridData as a genuine uncompressed 32-bit IEEE Float GeoTIFF (.tif)
 * with ModelPixelScaleTag (33550), ModelTiepointTag (33922), GeoKeyDirectoryTag (34735),
 * and GDAL_NODATA (42113) = "-9999". Opens natively in QGIS, Global Mapper, ArcGIS, Civil 3D.
 */
export function elevationGridToGeoTIFFBlob(
  grid: ElevationGridData,
  outputUnit: 'm' | 'ft' = 'm'
): Blob {
  const { cols, rows } = grid;
  const useNative = !grid.georeferenced && Boolean(grid.nativeBounds);
  const minX = useNative ? grid.nativeBounds!.minX : grid.bbox.minLon;
  const maxX = useNative ? grid.nativeBounds!.maxX : grid.bbox.maxLon;
  const minY = useNative ? grid.nativeBounds!.minY : grid.bbox.minLat;
  const maxY = useNative ? grid.nativeBounds!.maxY : grid.bbox.maxLat;

  const scaleX = (maxX - minX) / cols;
  const scaleY = (maxY - minY) / rows;
  const zMult = outputUnit === 'ft' ? M_TO_FT : 1.0;
  const noDataStr = '-9999\0'; // 6 bytes null-terminated

  const pixelByteLength = cols * rows * 4;
  const numTags = 15;
  const ifdOffset = 8;
  const ifdSize = 2 + numTags * 12 + 4; // 186 bytes

  // Extra tag payload arrays placed immediately after IFD (aligned to 8 bytes)
  let extraCursor = Math.ceil((ifdOffset + ifdSize) / 8) * 8;
  const pixelScaleOffset = extraCursor; // 3 doubles = 24 bytes
  extraCursor += 24;
  const tiepointOffset = extraCursor; // 6 doubles = 48 bytes
  extraCursor += 48;
  const geoKeyOffset = extraCursor; // 16 uint16 = 32 bytes
  extraCursor += 32;
  const noDataOffset = extraCursor; // 6 ASCII bytes padded to 8
  extraCursor += 8;

  const pixelDataOffset = extraCursor;
  const totalBytes = pixelDataOffset + pixelByteLength;
  const buffer = new ArrayBuffer(totalBytes);
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);

  // TIFF Header (Little Endian 'II', magic 42, IFD offset)
  dv.setUint8(0, 0x49);
  dv.setUint8(1, 0x49);
  dv.setUint16(2, 42, true);
  dv.setUint32(4, ifdOffset, true);

  // Write IFD entries in strictly ascending Tag ID order (TIFF 6.0 requirement)
  let p = ifdOffset;
  dv.setUint16(p, numTags, true);
  p += 2;

  const writeTag = (tag: number, type: number, count: number, valueOrOffset: number) => {
    dv.setUint16(p, tag, true);
    dv.setUint16(p + 2, type, true);
    dv.setUint32(p + 4, count, true);
    if (type === 3 && count === 1) {
      dv.setUint16(p + 8, valueOrOffset, true);
      dv.setUint16(p + 10, 0, true);
    } else {
      dv.setUint32(p + 8, valueOrOffset, true);
    }
    p += 12;
  };

  // Type codes: 2=ASCII, 3=SHORT(u16), 4=LONG(u32), 12=DOUBLE(f64)
  writeTag(256, 4, 1, cols); // ImageWidth
  writeTag(257, 4, 1, rows); // ImageLength
  writeTag(258, 3, 1, 32); // BitsPerSample = 32
  writeTag(259, 3, 1, 1); // Compression = 1 (Uncompressed)
  writeTag(262, 3, 1, 1); // PhotometricInterpretation = 1 (BlackIsZero)
  writeTag(273, 4, 1, pixelDataOffset); // StripOffsets
  writeTag(277, 3, 1, 1); // SamplesPerPixel = 1
  writeTag(278, 4, 1, rows); // RowsPerStrip = entire image
  writeTag(279, 4, 1, pixelByteLength); // StripByteCounts
  writeTag(284, 3, 1, 1); // PlanarConfiguration = 1 (Chunky)
  writeTag(339, 3, 1, 3); // SampleFormat = 3 (IEEE Floating Point)
  writeTag(33550, 12, 3, pixelScaleOffset); // ModelPixelScaleTag
  writeTag(33922, 12, 6, tiepointOffset); // ModelTiepointTag
  writeTag(34735, 3, 16, geoKeyOffset); // GeoKeyDirectoryTag
  writeTag(42113, 2, noDataStr.length, noDataOffset); // GDAL_NODATA

  // Next IFD offset = 0
  dv.setUint32(p, 0, true);

  // ModelPixelScaleTag: [ScaleX, ScaleY, ScaleZ]
  dv.setFloat64(pixelScaleOffset, scaleX, true);
  dv.setFloat64(pixelScaleOffset + 8, scaleY, true);
  dv.setFloat64(pixelScaleOffset + 16, 0, true);

  // ModelTiepointTag: [I=0, J=0, K=0, X=minX, Y=maxY, Z=0]
  dv.setFloat64(tiepointOffset, 0, true);
  dv.setFloat64(tiepointOffset + 8, 0, true);
  dv.setFloat64(tiepointOffset + 16, 0, true);
  dv.setFloat64(tiepointOffset + 24, minX, true);
  dv.setFloat64(tiepointOffset + 32, maxY, true);
  dv.setFloat64(tiepointOffset + 40, 0, true);

  // GeoKeyDirectoryTag (3 keys: GTModelType, GTRasterType, GeographicType/VerticalUnits)
  const geoKeys = [
    1, 1, 0, 3, // Header: Version 1, Revision 1.0, 3 keys
    1024, 0, 1, useNative ? 1 : 2, // GTModelTypeGeoKey: 2 = Geographic, 1 = Projected
    1025, 0, 1, 1, // GTRasterTypeGeoKey: 1 = RasterPixelIsArea
    useNative ? 4099 : 2048, 0, 1, useNative ? (outputUnit === 'ft' ? 9002 : 9001) : 4326, // GeographicType=4326 (WGS84) or VerticalUnits
  ];
  for (let i = 0; i < geoKeys.length; i++) {
    dv.setUint16(geoKeyOffset + i * 2, geoKeys[i], true);
  }

  // GDAL_NODATA string
  for (let i = 0; i < noDataStr.length; i++) {
    u8[noDataOffset + i] = noDataStr.charCodeAt(i);
  }

  // Float32 elevation pixel buffer
  for (let i = 0; i < cols * rows; i++) {
    const v = grid.values[i];
    dv.setFloat32(pixelDataOffset + i * 4, Number.isFinite(v) ? v * zMult : -9999, true);
  }

  return new Blob([buffer], { type: 'image/tiff' });
}

/** Export an ElevationGridData as an ESRI ASCII Grid (.asc) */
export function elevationGridToASCIIGrid(
  grid: ElevationGridData,
  outputUnit: 'm' | 'ft' = 'm'
): string {
  const useNative = !grid.georeferenced && Boolean(grid.nativeBounds);
  const minX = useNative ? grid.nativeBounds!.minX : grid.bbox.minLon;
  const maxX = useNative ? grid.nativeBounds!.maxX : grid.bbox.maxLon;
  const minY = useNative ? grid.nativeBounds!.minY : grid.bbox.minLat;
  const maxY = useNative ? grid.nativeBounds!.maxY : grid.bbox.maxLat;
  const dx = (maxX - minX) / grid.cols;
  const dy = (maxY - minY) / grid.rows;
  const zMult = outputUnit === 'ft' ? M_TO_FT : 1.0;

  const lines: string[] = [
    `ncols         ${grid.cols}`,
    `nrows         ${grid.rows}`,
    `xllcorner     ${minX.toFixed(8)}`,
    `yllcorner     ${minY.toFixed(8)}`,
    Math.abs(dx - dy) / Math.max(dx, dy, 1e-12) < 0.02
      ? `cellsize      ${((dx + dy) / 2).toFixed(10)}`
      : `dx            ${dx.toFixed(10)}\ndy            ${dy.toFixed(10)}`,
    `NODATA_value  -9999`,
  ];

  for (let r = 0; r < grid.rows; r++) {
    const rowVals: string[] = new Array(grid.cols);
    for (let c = 0; c < grid.cols; c++) {
      const v = grid.values[r * grid.cols + c];
      rowVals[c] = Number.isFinite(v) ? (v * zMult).toFixed(3) : '-9999';
    }
    lines.push(rowVals.join(' '));
  }
  return lines.join('\n');
}

/* ============================================================================
 * Shared High-Speed DEM Grid Shading (used by 2D MapCanvas & Compare Preview)
 * ========================================================================== */

function hypsometricColor(elevM: number, minM: number, maxM: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, (elevM - minM) / Math.max(0.01, maxM - minM)));
  const stops: Array<[number, [number, number, number]]> = [
    [0.0, [58, 122, 94]],
    [0.25, [126, 170, 112]],
    [0.5, [202, 192, 132]],
    [0.75, [178, 132, 92]],
    [1.0, [232, 226, 218]],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (t >= t0 && t <= t1) {
      const f = (t - t0) / (t1 - t0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return [232, 226, 218];
}

function divergingColor(valM: number, maxAbsM: number): [number, number, number] {
  const t = Math.max(-1, Math.min(1, valM / Math.max(0.01, maxAbsM)));
  if (t < 0) {
    const f = -t; // Cut (negative) -> red/crimson
    return [
      Math.round(240 - f * 30),
      Math.round(242 - f * 185),
      Math.round(245 - f * 195),
    ];
  }
  const f = t; // Fill (positive) -> blue/cyan
  return [
    Math.round(240 - f * 205),
    Math.round(242 - f * 110),
    Math.round(245 - f * 15),
  ];
}

/**
 * Render an ElevationGridData into an offscreen or target HTMLCanvasElement with
 * real hillshade, hypsometric tint, slope, aspect, elevation bands, or diverging diff coloring.
 * NoData cells are rendered fully transparent (alpha = 0).
 */
export function renderElevationGridToCanvas(
  grid: ElevationGridData,
  shader: RasterShaderConfig,
  options?: { divergingDiff?: boolean; targetCanvas?: HTMLCanvasElement }
): HTMLCanvasElement {
  const canvas = options?.targetCanvas ?? document.createElement('canvas');
  canvas.width = grid.cols;
  canvas.height = grid.rows;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const img = ctx.createImageData(grid.cols, grid.rows);
  const data = img.data;
  const { cols, rows, values } = grid;

  const ground = bboxGroundMeters(grid.bbox);
  const cellXM = Math.max(0.1, ground.widthM / cols);
  const cellYM = Math.max(0.1, ground.heightM / rows);

  const azRad = ((360 - shader.azimuth + 90) * Math.PI) / 180;
  const altRad = (shader.altitude * Math.PI) / 180;
  const cosAlt = Math.cos(altRad);
  const sinAlt = Math.sin(altRad);
  const zFactor = Math.max(0.1, shader.zFactor || 1.5);

  const minM = Number.isFinite(shader.minElevationM) ? shader.minElevationM : grid.minM;
  const maxM = Number.isFinite(shader.maxElevationM)
    ? Math.max(minM + 0.01, shader.maxElevationM)
    : Math.max(grid.minM + 0.01, grid.maxM);
  const maxAbsDiff = Math.max(Math.abs(grid.minM), Math.abs(grid.maxM), 0.1);
  const bandStep = Math.max(1, (maxM - minM) / 12);

  for (let r = 0; r < rows; r++) {
    const rPrev = Math.max(0, r - 1);
    const rNext = Math.min(rows - 1, r + 1);
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const z = values[idx];
      const p = idx * 4;
      if (!Number.isFinite(z)) {
        data[p] = 0;
        data[p + 1] = 0;
        data[p + 2] = 0;
        data[p + 3] = 0;
        continue;
      }

      const cPrev = Math.max(0, c - 1);
      const cNext = Math.min(cols - 1, c + 1);
      const zW = Number.isFinite(values[r * cols + cPrev]) ? values[r * cols + cPrev] : z;
      const zE = Number.isFinite(values[r * cols + cNext]) ? values[r * cols + cNext] : z;
      const zN = Number.isFinite(values[rPrev * cols + c]) ? values[rPrev * cols + c] : z;
      const zS = Number.isFinite(values[rNext * cols + c]) ? values[rNext * cols + c] : z;

      const dzdx = ((zE - zW) / (2 * cellXM)) * zFactor;
      const dzdy = ((zN - zS) / (2 * cellYM)) * zFactor;
      const slopeRad = Math.atan(Math.hypot(dzdx, dzdy));
      const aspectRad = Math.atan2(dzdy, -dzdx);

      let hs = sinAlt * Math.cos(slopeRad) + cosAlt * Math.sin(slopeRad) * Math.cos(azRad - aspectRad);
      hs = Math.max(0, Math.min(1, hs));
      const hillshade = Math.round(hs * 255);

      let red = 128;
      let green = 128;
      let blue = 128;

      if (options?.divergingDiff) {
        const [dr, dg, db] = divergingColor(z, maxAbsDiff);
        const shade = 0.78 + hs * 0.28;
        red = Math.min(255, Math.round(dr * shade));
        green = Math.min(255, Math.round(dg * shade));
        blue = Math.min(255, Math.round(db * shade));
      } else if (shader.mode === 'hillshade') {
        red = hillshade;
        green = hillshade;
        blue = Math.min(255, Math.round(hillshade * 1.03));
      } else if (shader.mode === 'hypsometric') {
        const [hr, hg, hb] = hypsometricColor(z, minM, maxM);
        const shade = 0.58 + hs * 0.55;
        red = Math.min(255, Math.round(hr * shade));
        green = Math.min(255, Math.round(hg * shade));
        blue = Math.min(255, Math.round(hb * shade));
      } else if (shader.mode === 'slope') {
        const slopeDeg = (slopeRad * 180) / Math.PI;
        const s = Math.min(1, slopeDeg / 40);
        if (s < 0.5) {
          const f = s * 2;
          red = Math.round(34 + f * 211);
          green = Math.round(166 - f * 8);
          blue = Math.round(92 - f * 70);
        } else {
          const f = (s - 0.5) * 2;
          red = Math.round(245 - f * 25);
          green = Math.round(158 - f * 120);
          blue = Math.round(22 + f * 16);
        }
      } else if (shader.mode === 'aspect') {
        const aspectDeg = ((aspectRad * 180) / Math.PI + 360) % 360;
        const h = aspectDeg / 60;
        const chroma = 175;
        const x = chroma * (1 - Math.abs((h % 2) - 1));
        const m = 55;
        let rr = 0;
        let gg = 0;
        let bb = 0;
        if (h < 1) { rr = chroma; gg = x; }
        else if (h < 2) { rr = x; gg = chroma; }
        else if (h < 3) { gg = chroma; bb = x; }
        else if (h < 4) { gg = x; bb = chroma; }
        else if (h < 5) { rr = x; bb = chroma; }
        else { rr = chroma; bb = x; }
        red = Math.round(rr + m);
        green = Math.round(gg + m);
        blue = Math.round(bb + m);
      } else {
        // Elevation bands
        const bandVal = Math.floor((z - minM) / bandStep) * bandStep + minM;
        const [hr, hg, hb] = hypsometricColor(bandVal, minM, maxM);
        const shade = 0.72 + hs * 0.35;
        red = Math.min(255, Math.round(hr * shade));
        green = Math.min(255, Math.round(hg * shade));
        blue = Math.min(255, Math.round(hb * shade));
      }

      data[p] = red;
      data[p + 1] = green;
      data[p + 2] = blue;
      data[p + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}
