/**
 * USGS 1m 3DEP Elevation Service Adapter + Deterministic Fallback Terrain Engine
 *
 * Provides:
 * 1. Live USGS 3DEP Bare-Earth 1m / seamless DEM GeoTIFF grid fetcher directly from
 *    https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage
 *    (uncompressed IEEE Float32 GeoTIFF decoded in pure TypeScript with LRU caching).
 * 2. Live USGS 3DEP Elevation Point Query Service (EPQS) probe.
 * 3. Deterministic terrain fallback when offline or outside USGS 3DEP coverage.
 * 4. Marching Squares contour extraction with Chaikin smoothing & index classification.
 * 5. Real-DEM Slope, Aspect, Hillshade, and 1m terrain elevation profile sampling.
 */
import type { BBox, ContourRequest, GeoFeature, LonLat, ProfileSample } from './types';
import { clipSegmentToCropMask, pointInCropMask } from './polygonCrop';
import { sampleElevationGridAt } from './demCompare';

const USGS_3DEP_IMAGESERVER =
  'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage';
const USGS_3DEP_GETSAMPLES =
  'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/getSamples';
const USGS_3DEP_IDENTIFY =
  'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/identify';

// Deterministic hash & smooth value noise for offline fallback terrain
function hash2(ix: number, iy: number): number {
  const n = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function valueNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm(x: number, y: number, octaves = 5): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    value += amp * valueNoise(x * freq, y * freq);
    freq *= 2.04;
    amp *= 0.48;
  }
  return value;
}

function ridgedFbm(x: number, y: number, octaves = 4): number {
  let value = 0;
  let amp = 0.52;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(valueNoise(x * freq, y * freq) * 2 - 1);
    value += amp * n * n;
    freq *= 2.1;
    amp *= 0.46;
  }
  return value;
}

/**
 * Deterministic fallback elevation model used ONLY when offline or outside USGS 3DEP coverage.
 */
export function sampleSyntheticElevationM(lon: number, lat: number): number {
  const dx = (lon - -82.102) * 88.5;
  const dy = (lat - 37.278) * 111.0;

  const broad = fbm(dx * 0.22 + 11.4, dy * 0.22 - 4.2, 4) * 180;
  const ridges = ridgedFbm(dx * 0.48 - 3.7, dy * 0.48 + 7.1, 4) * 235;
  const micro = fbm(dx * 2.2 + 19.1, dy * 2.2 + 2.8, 3) * 28;

  const riverCenterY = -0.35 * dx + 0.55 * Math.sin(dx * 0.55) + 0.22 * Math.cos(dx * 1.15);
  const distRiver = Math.abs(dy - riverCenterY);
  const riverCarve = 185 * Math.exp(-(distRiver * distRiver) / 0.95);

  const elev = 345 + broad + ridges + micro - riverCarve;
  return Math.max(265, Math.min(890, elev));
}

/**
 * Zero-dependency IEEE Float32 GeoTIFF decoder supporting both Tiled
 * (USGS ArcGIS 3DEPElevation ImageServer default) and Striped uncompressed TIFFs.
 */
function decodeFloat32GeoTIFF(
  buffer: ArrayBuffer
): { width: number; height: number; data: Float32Array; geoBBox?: BBox } | null {
  if (buffer.byteLength < 16) return null;
  const view = new DataView(buffer);
  const b0 = view.getUint8(0);
  const b1 = view.getUint8(1);
  let littleEndian: boolean;
  if (b0 === 0x49 && b1 === 0x49) littleEndian = true; // 'II'
  else if (b0 === 0x4d && b1 === 0x4d) littleEndian = false; // 'MM'
  else return null;

  const magic = view.getUint16(2, littleEndian);
  if (magic !== 42) return null;

  const ifdOffset = view.getUint32(4, littleEndian);
  if (ifdOffset + 2 > buffer.byteLength) return null;

  const numEntries = view.getUint16(ifdOffset, littleEndian);

  const readTagArray = (type: number, count: number, valueOrOffset: number): number[] => {
    const out: number[] = [];
    if (type === 3) {
      if (count === 1) {
        out.push(littleEndian ? valueOrOffset & 0xffff : (valueOrOffset >>> 16) & 0xffff);
      } else if (count === 2) {
        const a = littleEndian ? valueOrOffset & 0xffff : (valueOrOffset >>> 16) & 0xffff;
        const b = littleEndian ? (valueOrOffset >>> 16) & 0xffff : valueOrOffset & 0xffff;
        out.push(a, b);
      } else if (valueOrOffset + count * 2 <= buffer.byteLength) {
        for (let i = 0; i < count; i++) {
          out.push(view.getUint16(valueOrOffset + i * 2, littleEndian));
        }
      }
    } else if (type === 4) {
      if (count === 1) {
        out.push(valueOrOffset);
      } else if (valueOrOffset + count * 4 <= buffer.byteLength) {
        for (let i = 0; i < count; i++) {
          out.push(view.getUint32(valueOrOffset + i * 4, littleEndian));
        }
      }
    }
    return out;
  };

  const readDoubleArray = (type: number, count: number, valueOrOffset: number): number[] => {
    const out: number[] = [];
    if (type === 12 && valueOrOffset + count * 8 <= buffer.byteLength) {
      for (let i = 0; i < count; i++) {
        out.push(view.getFloat64(valueOrOffset + i * 8, littleEndian));
      }
    }
    return out;
  };

  let width = 0;
  let height = 0;
  let bitsPerSample = 32;
  let compression = 1;
  let sampleFormat = 3;
  let rowsPerStrip = 0;
  let stripOffsets: number[] = [];
  let tileWidth = 0;
  let tileLength = 0;
  let tileOffsets: number[] = [];
  let pixelScale: number[] = [];
  let tiepoint: number[] = [];

  for (let i = 0; i < numEntries; i++) {
    const entryOff = ifdOffset + 2 + i * 12;
    if (entryOff + 12 > buffer.byteLength) break;
    const tag = view.getUint16(entryOff, littleEndian);
    const type = view.getUint16(entryOff + 2, littleEndian);
    const count = view.getUint32(entryOff + 4, littleEndian);
    const rawVal = view.getUint32(entryOff + 8, littleEndian);

    if (tag === 33550) {
      pixelScale = readDoubleArray(type, count, rawVal);
      continue;
    }
    if (tag === 33922) {
      tiepoint = readDoubleArray(type, count, rawVal);
      continue;
    }

    const vals = readTagArray(type, count, rawVal);

    if (tag === 256 && vals.length) width = vals[0];
    else if (tag === 257 && vals.length) height = vals[0];
    else if (tag === 258 && vals.length) bitsPerSample = vals[0];
    else if (tag === 259 && vals.length) compression = vals[0];
    else if (tag === 273) stripOffsets = vals;
    else if (tag === 278 && vals.length) rowsPerStrip = vals[0];
    else if (tag === 322 && vals.length) tileWidth = vals[0];
    else if (tag === 323 && vals.length) tileLength = vals[0];
    else if (tag === 324) tileOffsets = vals;
    else if (tag === 339 && vals.length) sampleFormat = vals[0];
  }

  if (
    width <= 0 ||
    height <= 0 ||
    bitsPerSample !== 32 ||
    compression !== 1 ||
    sampleFormat !== 3
  ) {
    return null;
  }

  let geoBBox: BBox | undefined;
  if (pixelScale.length >= 2 && tiepoint.length >= 5 && pixelScale[0] > 0 && pixelScale[1] > 0) {
    const minLon = tiepoint[3] - tiepoint[0] * pixelScale[0];
    const maxLat = tiepoint[4] + tiepoint[1] * pixelScale[1];
    const maxLon = minLon + width * pixelScale[0];
    const minLat = maxLat - height * pixelScale[1];
    if (
      Number.isFinite(minLon) &&
      Number.isFinite(maxLon) &&
      Number.isFinite(minLat) &&
      Number.isFinite(maxLat) &&
      minLon >= -180.5 &&
      maxLon <= 180.5 &&
      minLat >= -90 &&
      maxLat <= 90 &&
      maxLon > minLon &&
      maxLat > minLat
    ) {
      geoBBox = { minLon, minLat, maxLon, maxLat };
    }
  }

  const out = new Float32Array(width * height);

  if (tileOffsets.length > 0 && tileWidth > 0 && tileLength > 0) {
    const tilesAcross = Math.ceil(width / tileWidth);
    const tilesDown = Math.ceil(height / tileLength);
    for (let ty = 0; ty < tilesDown; ty++) {
      for (let tx = 0; tx < tilesAcross; tx++) {
        const tileIdx = ty * tilesAcross + tx;
        const offset = tileOffsets[tileIdx];
        if (offset === undefined || offset >= buffer.byteLength) continue;
        const maxR = Math.min(tileLength, height - ty * tileLength);
        const maxC = Math.min(tileWidth, width - tx * tileWidth);
        for (let r = 0; r < maxR; r++) {
          const dstRow = (ty * tileLength + r) * width + tx * tileWidth;
          const srcRowOff = offset + r * tileWidth * 4;
          for (let c = 0; c < maxC; c++) {
            const pOff = srcRowOff + c * 4;
            if (pOff + 4 <= buffer.byteLength) {
              out[dstRow + c] = view.getFloat32(pOff, littleEndian);
            }
          }
        }
      }
    }
    return { width, height, data: out, geoBBox };
  }

  if (stripOffsets.length > 0) {
    const rps = rowsPerStrip > 0 ? rowsPerStrip : height;
    for (let s = 0; s < stripOffsets.length; s++) {
      const offset = stripOffsets[s];
      const startRow = s * rps;
      const maxR = Math.min(rps, height - startRow);
      for (let r = 0; r < maxR; r++) {
        const dstRow = (startRow + r) * width;
        const srcRowOff = offset + r * width * 4;
        for (let c = 0; c < width; c++) {
          const pOff = srcRowOff + c * 4;
          if (pOff + 4 <= buffer.byteLength) {
            out[dstRow + c] = view.getFloat32(pOff, littleEndian);
          }
        }
      }
    }
    return { width, height, data: out, geoBBox };
  }

  return null;
}

export interface ElevationGrid {
  cols: number;
  rows: number;
  bbox: BBox;
  values: Float32Array;
  minM: number;
  maxM: number;
  source: 'USGS-3DEP-1m-Live' | 'Synthetic-3DEP-Fallback';
}

// LRU cache of recent USGS 3DEP DEM grids to avoid redundant requests
const demGridCache = new Map<string, ElevationGrid>();
const MAX_DEM_CACHE = 18;

export type DEMInterpolation = 'nearest' | 'bilinear' | 'cubic';

function gridCacheKey(
  bbox: BBox,
  cols: number,
  rows: number,
  interpolation: DEMInterpolation
): string {
  return `${bbox.minLon.toFixed(5)},${bbox.minLat.toFixed(5)},${bbox.maxLon.toFixed(5)},${bbox.maxLat.toFixed(5)}|${cols}x${rows}|${interpolation}`;
}

/**
 * Fetch a real floating-point elevation grid directly from the USGS 3DEP Bare Earth DEM
 * ImageServer (automatically uses 1m LiDAR DEM where available across the United States).
 */
export async function fetchUSGS3DEPElevationGrid(
  bbox: BBox,
  cols: number,
  rows: number,
  signal?: AbortSignal,
  interpolation: DEMInterpolation = 'bilinear'
): Promise<ElevationGrid | null> {
  const clamped: BBox = {
    minLon: Math.max(-179.99, Math.min(179.99, bbox.minLon)),
    maxLon: Math.max(-179.99, Math.min(179.99, bbox.maxLon)),
    minLat: Math.max(-84.99, Math.min(84.99, bbox.minLat)),
    maxLat: Math.max(-84.99, Math.min(84.99, bbox.maxLat)),
  };
  if (clamped.maxLon - clamped.minLon < 1e-6 || clamped.maxLat - clamped.minLat < 1e-6) {
    return null;
  }

  const key = gridCacheKey(clamped, cols, rows, interpolation);
  const cached = demGridCache.get(key);
  if (cached) return cached;

  const interpParam =
    interpolation === 'cubic'
      ? 'RSP_CubicConvolution'
      : interpolation === 'bilinear'
        ? 'RSP_BilinearInterpolation'
        : 'RSP_NearestNeighbor';
  const url =
    `${USGS_3DEP_IMAGESERVER}?bbox=${clamped.minLon.toFixed(6)},${clamped.minLat.toFixed(6)},${clamped.maxLon.toFixed(6)},${clamped.maxLat.toFixed(6)}` +
    `&bboxSR=4326&imageSR=4326&size=${cols},${rows}&adjustAspectRatio=false` +
    `&format=tiff&pixelType=F32&noData=-9999&interpolation=${interpParam}&f=image`;

  const cellCount = cols * rows;
  const timeoutMs = cellCount >= 400000 ? 60000 : cellCount >= 65536 ? 40000 : 30000;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) return null;
    const ct = resp.headers.get('content-type') ?? '';
    if (!ct.includes('tiff') && !ct.includes('octet-stream')) return null;
    const buf = await resp.arrayBuffer();
    const decoded = decodeFloat32GeoTIFF(buf);
    if (!decoded || decoded.width !== cols || decoded.height !== rows) return null;

    let minM = Infinity;
    let maxM = -Infinity;
    let validCount = 0;
    const vals = decoded.data;

    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      if (Number.isFinite(v) && v > -500 && v < 9000) {
        validCount++;
        if (v < minM) minM = v;
        if (v > maxM) maxM = v;
      }
    }

    if (validCount === 0) return null;

    // Fill NoData pixels (e.g. ocean margins or tiny voids) cleanly
    const fillVal = minM < 5 ? 0 : minM;
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      if (!Number.isFinite(v) || v <= -500 || v >= 9000) {
        vals[i] = fillVal;
        if (fillVal < minM) minM = fillVal;
        if (fillVal > maxM) maxM = fillVal;
      }
    }

    const grid: ElevationGrid = {
      cols,
      rows,
      bbox: decoded.geoBBox ?? clamped,
      values: vals,
      minM,
      maxM,
      source: 'USGS-3DEP-1m-Live',
    };

    if (demGridCache.size >= MAX_DEM_CACHE) {
      const oldest = demGridCache.keys().next().value;
      if (oldest) demGridCache.delete(oldest);
    }
    demGridCache.set(key, grid);
    return grid;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export interface USGSPointElevationResult {
  elevationM: number;
  source: 'USGS 3DEP 1m DEM' | 'USGS 3DEP Seamless DEM' | 'USGS EPQS 3DEP';
  resolutionM?: number;
}

const pointElevCache = new Map<string, USGSPointElevationResult>();
const MAX_POINT_ELEV_CACHE = 500;

function cachePointElevation(key: string, result: USGSPointElevationResult): USGSPointElevationResult {
  if (pointElevCache.size >= MAX_POINT_ELEV_CACHE) {
    const oldest = pointElevCache.keys().next().value;
    if (oldest) pointElevCache.delete(oldest);
  }
  pointElevCache.set(key, result);
  return result;
}

/**
 * Query exact ground elevation (in meters) at a single WGS84 coordinate directly from the
 * USGS 3DEP 1m Bare-Earth DEM mosaic.
 *
 * Strategy:
 * 1. USGS 3DEP ImageServer/getSamples (native 1m LiDAR DEM mosaic with bilinear interpolation)
 * 2. USGS 3DEP ImageServer/identify (point query on the same 3DEP mosaic)
 * 3. USGS EPQS v1 JSON point query service
 * 4. Micro Float32 GeoTIFF exportImage around the point
 */
export async function sampleUSGS1mElevationAtPoint(
  lon: number,
  lat: number,
  signal?: AbortSignal
): Promise<USGSPointElevationResult | null> {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  const cacheKey = `${lon.toFixed(6)},${lat.toFixed(6)}`;
  const cached = pointElevCache.get(cacheKey);
  if (cached) return cached;

  // 1. Primary: USGS 3DEP ImageServer/getSamples (hits native 1m LiDAR DEM where available)
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10000);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const body = new URLSearchParams({
        geometry: JSON.stringify({
          points: [[lon, lat]],
          spatialReference: { wkid: 4326 },
        }),
        geometryType: 'esriGeometryMultipoint',
        returnFirstValueOnly: 'true',
        interpolation: 'RSP_BilinearInterpolation',
        f: 'json',
      });
      const resp = await fetch(USGS_3DEP_GETSAMPLES, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: controller.signal,
      });
      if (resp.ok) {
        const json = (await resp.json()) as USGSGetSamplesResponse;
        const first = Array.isArray(json?.samples) ? json.samples[0] : undefined;
        const val = first ? Number(first.value) : NaN;
        if (Number.isFinite(val) && val > -500 && val < 9000) {
          const resM = typeof first?.resolution === 'number' && first.resolution > 0 ? first.resolution : undefined;
          const source: USGSPointElevationResult['source'] =
            resM !== undefined && resM <= 2.5 ? 'USGS 3DEP 1m DEM' : 'USGS 3DEP Seamless DEM';
          return cachePointElevation(cacheKey, {
            elevationM: val,
            source,
            resolutionM: resM,
          });
        }
      }
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  } catch {
    if (signal?.aborted) return null;
  }

  // 2. Secondary: USGS 3DEP ImageServer/identify
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const geom = encodeURIComponent(
        JSON.stringify({ x: lon, y: lat, spatialReference: { wkid: 4326 } })
      );
      const url =
        `${USGS_3DEP_IDENTIFY}?geometry=${geom}&geometryType=esriGeometryPoint` +
        `&returnGeometry=false&returnCatalogItems=false&returnPixelValues=true&f=json`;
      const resp = await fetch(url, { signal: controller.signal });
      if (resp.ok) {
        const data = (await resp.json()) as { value?: string | number };
        const val = Number(data?.value);
        if (Number.isFinite(val) && val > -500 && val < 9000) {
          return cachePointElevation(cacheKey, {
            elevationM: val,
            source: 'USGS 3DEP 1m DEM',
          });
        }
      }
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  } catch {
    if (signal?.aborted) return null;
  }

  // 3. Tertiary: USGS EPQS v1 JSON service
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const url = `https://epqs.nationalmap.gov/v1/json?x=${lon.toFixed(6)}&y=${lat.toFixed(6)}&wkid=4326&units=Meters&includeDate=false`;
      const resp = await fetch(url, { signal: controller.signal });
      if (resp.ok) {
        const data = (await resp.json()) as { value?: number | string };
        const val = Number(data.value);
        if (Number.isFinite(val) && val > -500 && val < 9000) {
          return cachePointElevation(cacheKey, {
            elevationM: val,
            source: 'USGS EPQS 3DEP',
          });
        }
      }
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  } catch {
    if (signal?.aborted) return null;
  }

  // 4. Micro Float32 GeoTIFF export around the exact point (~16m x 16m patch at ~2m cells)
  if (!signal?.aborted) {
    const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
    const dLat = 8 / 110975;
    const dLon = 8 / (111320 * cosLat);
    const microGrid = await fetchUSGS3DEPElevationGrid(
      { minLon: lon - dLon, maxLon: lon + dLon, minLat: lat - dLat, maxLat: lat + dLat },
      8,
      8,
      signal,
      'bilinear'
    );
    if (microGrid) {
      const val = sampleGridElevationM(microGrid, lon, lat);
      if (Number.isFinite(val) && val > -500 && val < 9000) {
        return cachePointElevation(cacheKey, {
          elevationM: val,
          source: 'USGS 3DEP 1m DEM',
        });
      }
    }
  }

  return null;
}

/**
 * Live USGS 3DEP Elevation Point Query Service (EPQS) probe
 */
export async function probeUSGS3DEPLive(lon: number, lat: number): Promise<{
  elevationM: number;
  source: 'USGS-3DEP-Live' | 'Synthetic-3DEP-Fallback';
}> {
  const live = await sampleUSGS1mElevationAtPoint(lon, lat);
  if (live) {
    return { elevationM: live.elevationM, source: 'USGS-3DEP-Live' };
  }
  return {
    elevationM: sampleSyntheticElevationM(lon, lat),
    source: 'Synthetic-3DEP-Fallback',
  };
}

/**
 * Sample a full elevation grid: pulls real USGS 3DEP 1m/bare-earth DEM GeoTIFF when online,
 * falling back to deterministic terrain only if offline or outside USGS 3DEP coverage.
 */
export async function sampleElevationGrid(
  bbox: BBox,
  cols: number,
  rows: number,
  useLive3DEP = true,
  signal?: AbortSignal,
  interpolation: DEMInterpolation = 'bilinear'
): Promise<ElevationGrid> {
  if (useLive3DEP) {
    const live = await fetchUSGS3DEPElevationGrid(bbox, cols, rows, signal, interpolation);
    if (live) return live;
    if (interpolation === 'cubic' && !signal?.aborted) {
      const bilinearFallback = await fetchUSGS3DEPElevationGrid(
        bbox,
        cols,
        rows,
        signal,
        'bilinear'
      );
      if (bilinearFallback) return bilinearFallback;
    }
  }

  const values = new Float32Array(cols * rows);
  let minM = Infinity;
  let maxM = -Infinity;

  for (let r = 0; r < rows; r++) {
    const ty = r / Math.max(1, rows - 1);
    const lat = bbox.maxLat - ty * (bbox.maxLat - bbox.minLat);
    for (let c = 0; c < cols; c++) {
      const tx = c / Math.max(1, cols - 1);
      const lon = bbox.minLon + tx * (bbox.maxLon - bbox.minLon);
      const z = sampleSyntheticElevationM(lon, lat);
      values[r * cols + c] = z;
      if (z < minM) minM = z;
      if (z > maxM) maxM = z;
    }
  }

  return { cols, rows, bbox, values, minM, maxM, source: 'Synthetic-3DEP-Fallback' };
}

/** Smooth bilinear elevation interpolation on an ElevationGrid (pixel-center aligned) */
export function sampleGridElevationM(grid: ElevationGrid, lon: number, lat: number): number {
  const { bbox, cols, rows, values } = grid;
  const u = Math.max(0, Math.min(1, (lon - bbox.minLon) / Math.max(1e-9, bbox.maxLon - bbox.minLon)));
  const v = Math.max(0, Math.min(1, (bbox.maxLat - lat) / Math.max(1e-9, bbox.maxLat - bbox.minLat)));
  // GeoTIFF ModelTiepointTag maps pixel (0,0) outer corner to (minLon, maxLat),
  // so pixel (c, r) center sits at (c + 0.5) / cols and (r + 0.5) / rows.
  const fx = Math.max(0, Math.min(cols - 1, u * cols - 0.5));
  const fy = Math.max(0, Math.min(rows - 1, v * rows - 0.5));
  const c0 = Math.floor(fx);
  const r0 = Math.floor(fy);
  const c1 = Math.min(cols - 1, c0 + 1);
  const r1 = Math.min(rows - 1, r0 + 1);
  const dx = fx - c0;
  const dy = fy - r0;

  const z00 = values[r0 * cols + c0];
  const z10 = values[r0 * cols + c1];
  const z01 = values[r1 * cols + c0];
  const z11 = values[r1 * cols + c1];
  const top = z00 + (z10 - z00) * dx;
  const bot = z01 + (z11 - z01) * dx;
  return top + (bot - top) * dy;
}

/** Compute slope (deg), aspect (deg 0-360), and hillshade (0-255) directly from a real ElevationGrid cell */
export function computeGridDerivatives(
  grid: ElevationGrid,
  col: number,
  row: number,
  azimuthDeg = 315,
  altitudeDeg = 45,
  zFactor = 1.5
): { elevationM: number; slopeDeg: number; aspectDeg: number; hillshade: number } {
  const { cols, rows, bbox, values } = grid;
  const c = Math.max(0, Math.min(cols - 1, col));
  const r = Math.max(0, Math.min(rows - 1, row));
  const cL = Math.max(0, c - 1);
  const cR = Math.min(cols - 1, c + 1);
  const rU = Math.max(0, r - 1);
  const rD = Math.min(rows - 1, r + 1);

  const midLat = (bbox.minLat + bbox.maxLat) / 2;
  const cellLonDeg = (bbox.maxLon - bbox.minLon) / Math.max(1, cols - 1);
  const cellLatDeg = (bbox.maxLat - bbox.minLat) / Math.max(1, rows - 1);
  const dxM = Math.max(0.5, cellLonDeg * Math.max(1, cR - cL) * 111320 * Math.cos((midLat * Math.PI) / 180));
  const dyM = Math.max(0.5, cellLatDeg * Math.max(1, rD - rU) * 110975);

  const zC = values[r * cols + c];
  const zW = values[r * cols + cL];
  const zE = values[r * cols + cR];
  const zN = values[rU * cols + c];
  const zS = values[rD * cols + c];

  const dzdx = ((zE - zW) / dxM) * zFactor;
  const dzdy = ((zN - zS) / dyM) * zFactor;

  const slopeRad = Math.atan(Math.sqrt(dzdx * dzdx + dzdy * dzdy));
  let aspectRad = Math.atan2(dzdy, -dzdx);
  if (aspectRad < 0) aspectRad += Math.PI * 2;

  const zenithRad = ((90 - altitudeDeg) * Math.PI) / 180;
  const azRad = ((360 - azimuthDeg + 90) * Math.PI) / 180;

  const shade =
    Math.cos(zenithRad) * Math.cos(slopeRad) +
    Math.sin(zenithRad) * Math.sin(slopeRad) * Math.cos(azRad - aspectRad);

  return {
    elevationM: zC,
    slopeDeg: (slopeRad * 180) / Math.PI,
    aspectDeg: (aspectRad * 180) / Math.PI,
    hillshade: Math.max(0, Math.min(255, Math.round(shade * 255))),
  };
}

/** Compute slope (deg), aspect (deg 0-360), and hillshade (0-255) at a point (offline fallback) */
export function computeTerrainDerivatives(
  lon: number,
  lat: number,
  azimuthDeg = 315,
  altitudeDeg = 45,
  zFactor = 1.5
): { elevationM: number; slopeDeg: number; aspectDeg: number; hillshade: number } {
  const dLon = 0.00025;
  const dLat = 0.00022;
  const dxM = dLon * 111320 * Math.cos((lat * Math.PI) / 180);
  const dyM = dLat * 110975;

  const zC = sampleSyntheticElevationM(lon, lat);
  const zE = sampleSyntheticElevationM(lon + dLon, lat);
  const zW = sampleSyntheticElevationM(lon - dLon, lat);
  const zN = sampleSyntheticElevationM(lon, lat + dLat);
  const zS = sampleSyntheticElevationM(lon, lat - dLat);

  const dzdx = ((zE - zW) / (2 * dxM)) * zFactor;
  const dzdy = ((zN - zS) / (2 * dyM)) * zFactor;

  const slopeRad = Math.atan(Math.sqrt(dzdx * dzdx + dzdy * dzdy));
  let aspectRad = Math.atan2(dzdy, -dzdx);
  if (aspectRad < 0) aspectRad += Math.PI * 2;

  const zenithRad = ((90 - altitudeDeg) * Math.PI) / 180;
  const azRad = ((360 - azimuthDeg + 90) * Math.PI) / 180;

  const shade =
    Math.cos(zenithRad) * Math.cos(slopeRad) +
    Math.sin(zenithRad) * Math.sin(slopeRad) * Math.cos(azRad - aspectRad);

  return {
    elevationM: zC,
    slopeDeg: (slopeRad * 180) / Math.PI,
    aspectDeg: (aspectRad * 180) / Math.PI,
    hillshade: Math.max(0, Math.min(255, Math.round(shade * 255))),
  };
}

/**
 * Strictly collinear vertex pruner (< 1.1 mm perpendicular deviation) that compacts
 * redundant midpoints on flat/uniform slopes WITHOUT shifting curved vertices or
 * breaking parallel vertex alignment between adjacent contour lines.
 */
function pruneCollinearContourVertices(pts: LonLat[]): LonLat[] {
  const n = pts.length;
  if (n <= 3) return pts;
  const first = pts[0];
  const last = pts[n - 1];
  const isClosed =
    n >= 5 &&
    Math.abs(first[0] - last[0]) < 1e-8 &&
    Math.abs(first[1] - last[1]) < 1e-8;

  // ~1.1 mm lateral tolerance at mid-latitudes — zero visible curve distortion, zero crossings
  const maxPerpDegSq = 1e-16;
  const out: LonLat[] = [pts[0]];
  const limit = isClosed ? n - 1 : n - 1;

  for (let i = 1; i < limit; i++) {
    const a = out[out.length - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const dx = c[0] - a[0];
    const dy = c[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-22) continue;
    const cross = (b[0] - a[0]) * dy - (b[1] - a[1]) * dx;
    const perpSq = (cross * cross) / lenSq;
    if (perpSq > maxPerpDegSq) {
      out.push(b);
    }
  }
  out.push(pts[n - 1]);
  return out.length >= (isClosed ? 4 : 2) ? out : pts;
}

/**
 * Convert a Global Mapper-style Simplification slider value (0..100) into an exact
 * ground lateral tolerance in meters relative to the DEM cell size.
 * Uses a smooth perceptual power curve so the full 0–100% slider range provides
 * progressive control from gentle sub-pixel cleanup to heavy CAD vertex reduction:
 * - 0   => 0 m (exact, strictly collinear-only pruning)
 * - 15  => ~0.01 × DEM cell (ultra-light cleanup)
 * - 40  => ~0.09 × DEM cell (balanced smooth curves, strong vertex reduction)
 * - 70  => ~0.30 × DEM cell (heavy reduction for lean CAD/DXF)
 * - 100 => ~0.65 × DEM cell (maximum generalization)
 */
export function computeSimplificationToleranceM(
  simplificationLevel: number,
  demCellSizeM: number
): number {
  const level = Math.max(0, Math.min(100, Number(simplificationLevel) || 0));
  if (level <= 0) return 0;
  const norm = level / 100;
  return Math.max(0.01, demCellSizeM) * 0.65 * Math.pow(norm, 2.2);
}

/**
 * Slope-Aware, Topology-Guarded Douglas-Peucker Contour Simplification.
 *
 * Mirrors Global Mapper's Simplification slider (reducing vertices via distance-tolerance
 * Douglas-Peucker generalization as the slider moves right), with an optional local-slope
 * guard that caps lateral deviation at <= 35% of the local horizontal spacing between
 * neighboring contour lines (interval / |grad z|) so contours NEVER cross on steep highwalls.
 */
function simplifyContourDouglasPeucker(
  pts: LonLat[],
  requestedTolM: number,
  metersPerDegLon: number,
  metersPerDegLat: number,
  originLon: number,
  originLat: number,
  localCapFn: ((lon: number, lat: number) => number) | null
): LonLat[] {
  const n = pts.length;
  if (n <= 3 || requestedTolM <= 0) return pts;

  const first = pts[0];
  const last = pts[n - 1];
  const isClosed =
    n >= 5 &&
    Math.abs(first[0] - last[0]) < 1e-8 &&
    Math.abs(first[1] - last[1]) < 1e-8;

  const runDpOpen = (arr: LonLat[]): LonLat[] => {
    const m = arr.length;
    if (m <= 2) return arr;

    const xs = new Float64Array(m);
    const ys = new Float64Array(m);
    const tols = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      xs[i] = (arr[i][0] - originLon) * metersPerDegLon;
      ys[i] = (arr[i][1] - originLat) * metersPerDegLat;
      tols[i] = localCapFn
        ? Math.min(requestedTolM, localCapFn(arr[i][0], arr[i][1]))
        : requestedTolM;
    }

    const keep = new Uint8Array(m);
    keep[0] = 1;
    keep[m - 1] = 1;
    const stack: Array<[number, number]> = [[0, m - 1]];

    while (stack.length > 0) {
      const [start, end] = stack.pop()!;
      if (end - start <= 1) continue;

      const ax = xs[start];
      const ay = ys[start];
      const bx = xs[end];
      const by = ys[end];
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;

      let maxRatioSq = -1;
      let maxIdx = -1;

      for (let i = start + 1; i < end; i++) {
        const px = xs[i];
        const py = ys[i];
        let dSq: number;
        if (lenSq < 1e-12) {
          const ex = px - ax;
          const ey = py - ay;
          dSq = ex * ex + ey * ey;
        } else {
          const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
          const ex = px - (ax + t * dx);
          const ey = py - (ay + t * dy);
          dSq = ex * ex + ey * ey;
        }
        const tol = Math.max(1e-4, tols[i]);
        const ratioSq = dSq / (tol * tol);
        if (ratioSq > maxRatioSq) {
          maxRatioSq = ratioSq;
          maxIdx = i;
        }
      }

      if (maxRatioSq > 1.0 && maxIdx > start && maxIdx < end) {
        keep[maxIdx] = 1;
        stack.push([start, maxIdx], [maxIdx, end]);
      }
    }

    const out: LonLat[] = [];
    for (let i = 0; i < m; i++) {
      if (keep[i]) out.push(arr[i]);
    }
    return out;
  };

  if (!isClosed) {
    return runDpOpen(pts);
  }

  // Symmetrically split closed loop at the vertex farthest from pts[0]
  const ring = pts.slice(0, -1);
  let splitIdx = Math.floor(ring.length / 2);
  let bestDSq = -1;
  for (let i = 1; i < ring.length; i++) {
    const dx = (ring[i][0] - ring[0][0]) * metersPerDegLon;
    const dy = (ring[i][1] - ring[0][1]) * metersPerDegLat;
    const dSq = dx * dx + dy * dy;
    if (dSq > bestDSq) {
      bestDSq = dSq;
      splitIdx = i;
    }
  }
  const halfA = runDpOpen(ring.slice(0, splitIdx + 1));
  const halfB = runDpOpen([...ring.slice(splitIdx), ring[0]]);
  const combined = [...halfA.slice(0, -1), ...halfB];
  return combined.length >= 4 ? combined : pts;
}

/**
 * Determine optimal monotone bicubic surface subdivision factor for smooth,
 * topology-preserving contour extraction without exceeding browser memory budgets.
 */
export function computeContourSurfaceSubdivision(
  cols: number,
  rows: number,
  smooth: boolean
): number {
  if (!smooth || cols < 3 || rows < 3) return 1;
  const maxDim = Math.max(cols, rows);
  const cells = cols * rows;
  if (cells * 9 <= 1_600_000 && maxDim * 3 <= 1600) return 3;
  if (cells * 4 <= 2_200_000 && maxDim * 2 <= 2000) return 2;
  return 1;
}

/**
 * Separable Fritsch-Carlson Monotone Cubic Hermite (PCHIP) DEM Surface Refinement.
 *
 * Refines an elevation grid by an integer factor `sub` (2x or 3x) in 3D elevation space:
 * - C1 continuous smooth curves around ridges, noses, and hollows
 * - Strictly interpolating (preserves every original DEM sample identically)
 * - Strictly monotone (ZERO overshoot / Gibbs ringing at steep highwall crests or toes)
 * - NaN-safe around NoData boundaries
 */
function refineDemGridMonotoneCubic(
  src: Float32Array,
  cols: number,
  rows: number,
  sub: number
): { values: Float32Array; cols: number; rows: number } {
  if (sub <= 1 || cols < 3 || rows < 3) {
    return { values: src, cols, rows };
  }

  const rCols = (cols - 1) * sub + 1;
  const rRows = (rows - 1) * sub + 1;

  // Precompute Hermite basis weights for each sub-step s in [0 .. sub - 1]
  const h00 = new Float64Array(sub);
  const h10 = new Float64Array(sub);
  const h01 = new Float64Array(sub);
  const h11 = new Float64Array(sub);
  for (let s = 0; s < sub; s++) {
    const t = s / sub;
    const t2 = t * t;
    const t3 = t2 * t;
    h00[s] = 2 * t3 - 3 * t2 + 1;
    h10[s] = t3 - 2 * t2 + t;
    h01[s] = -2 * t3 + 3 * t2;
    h11[s] = t3 - t2;
  }

  // Pass 1: Horizontal PCHIP upsampling (cols x rows -> rCols x rows)
  const horiz = new Float32Array(rCols * rows);
  const dBufX = new Float64Array(Math.max(cols, rows));
  const mBufX = new Float64Array(Math.max(cols, rows));

  for (let r = 0; r < rows; r++) {
    const srcOff = r * cols;
    const dstOff = r * rCols;
    for (let c = 0; c < cols - 1; c++) {
      dBufX[c] = src[srcOff + c + 1] - src[srcOff + c];
    }
    mBufX[0] = Number.isFinite(dBufX[0]) ? dBufX[0] : 0;
    mBufX[cols - 1] = Number.isFinite(dBufX[cols - 2]) ? dBufX[cols - 2] : 0;
    for (let c = 1; c < cols - 1; c++) {
      const dp = dBufX[c - 1];
      const dn = dBufX[c];
      if (!Number.isFinite(dp)) {
        mBufX[c] = Number.isFinite(dn) ? dn : 0;
      } else if (!Number.isFinite(dn)) {
        mBufX[c] = dp;
      } else if (dp * dn <= 0) {
        mBufX[c] = 0;
      } else {
        mBufX[c] = (2 * dp * dn) / (dp + dn);
      }
    }

    for (let c = 0; c < cols - 1; c++) {
      const y0 = src[srcOff + c];
      const y1 = src[srcOff + c + 1];
      const outBase = dstOff + c * sub;
      horiz[outBase] = y0;
      if (!Number.isFinite(y0) || !Number.isFinite(y1)) {
        for (let s = 1; s < sub; s++) horiz[outBase + s] = NaN;
      } else {
        const m0 = mBufX[c];
        const m1 = mBufX[c + 1];
        for (let s = 1; s < sub; s++) {
          horiz[outBase + s] = h00[s] * y0 + h10[s] * m0 + h01[s] * y1 + h11[s] * m1;
        }
      }
    }
    horiz[dstOff + rCols - 1] = src[srcOff + cols - 1];
  }

  // Pass 2: Vertical PCHIP upsampling (rCols x rows -> rCols x rRows)
  const out = new Float32Array(rCols * rRows);
  for (let c = 0; c < rCols; c++) {
    for (let r = 0; r < rows - 1; r++) {
      dBufX[r] = horiz[(r + 1) * rCols + c] - horiz[r * rCols + c];
    }
    mBufX[0] = Number.isFinite(dBufX[0]) ? dBufX[0] : 0;
    mBufX[rows - 1] = Number.isFinite(dBufX[rows - 2]) ? dBufX[rows - 2] : 0;
    for (let r = 1; r < rows - 1; r++) {
      const dp = dBufX[r - 1];
      const dn = dBufX[r];
      if (!Number.isFinite(dp)) {
        mBufX[r] = Number.isFinite(dn) ? dn : 0;
      } else if (!Number.isFinite(dn)) {
        mBufX[r] = dp;
      } else if (dp * dn <= 0) {
        mBufX[r] = 0;
      } else {
        mBufX[r] = (2 * dp * dn) / (dp + dn);
      }
    }

    for (let r = 0; r < rows - 1; r++) {
      const y0 = horiz[r * rCols + c];
      const y1 = horiz[(r + 1) * rCols + c];
      const outRowBase = r * sub;
      out[outRowBase * rCols + c] = y0;
      if (!Number.isFinite(y0) || !Number.isFinite(y1)) {
        for (let s = 1; s < sub; s++) out[(outRowBase + s) * rCols + c] = NaN;
      } else {
        const m0 = mBufX[r];
        const m1 = mBufX[r + 1];
        for (let s = 1; s < sub; s++) {
          out[(outRowBase + s) * rCols + c] =
            h00[s] * y0 + h10[s] * m0 + h01[s] * y1 + h11[s] * m1;
        }
      }
    }
    out[(rRows - 1) * rCols + c] = horiz[(rows - 1) * rCols + c];
  }

  return { values: out, cols: rCols, rows: rRows };
}

/** NaN-safe separable Gaussian pre-smoothing filter to eliminate LiDAR pixel stair-stepping */
function applyGaussianDemSmoothing(
  src: Float32Array,
  cols: number,
  rows: number,
  mode: 'none' | 'light' | 'medium'
): Float32Array {
  if (mode === 'none' || cols < 3 || rows < 3) return src;
  const kernel =
    mode === 'medium'
      ? [1 / 16, 4 / 16, 6 / 16, 4 / 16, 1 / 16]
      : [0.25, 0.5, 0.25];
  const radius = (kernel.length - 1) >> 1;

  const tmp = new Float32Array(cols * rows);
  // Horizontal pass
  for (let r = 0; r < rows; r++) {
    const rowOff = r * cols;
    for (let c = 0; c < cols; c++) {
      const center = src[rowOff + c];
      if (!Number.isFinite(center)) {
        tmp[rowOff + c] = NaN;
        continue;
      }
      let sum = 0;
      let wSum = 0;
      for (let k = -radius; k <= radius; k++) {
        const cc = Math.max(0, Math.min(cols - 1, c + k));
        const v = src[rowOff + cc];
        if (Number.isFinite(v)) {
          const w = kernel[k + radius];
          sum += v * w;
          wSum += w;
        }
      }
      tmp[rowOff + c] = wSum > 0 ? sum / wSum : center;
    }
  }

  const out = new Float32Array(cols * rows);
  // Vertical pass
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const center = tmp[r * cols + c];
      if (!Number.isFinite(center)) {
        out[r * cols + c] = NaN;
        continue;
      }
      let sum = 0;
      let wSum = 0;
      for (let k = -radius; k <= radius; k++) {
        const rr = Math.max(0, Math.min(rows - 1, r + k));
        const v = tmp[rr * cols + c];
        if (Number.isFinite(v)) {
          const w = kernel[k + radius];
          sum += v * w;
          wSum += w;
        }
      }
      out[r * cols + c] = wSum > 0 ? sum / wSum : center;
    }
  }
  return out;
}

export interface ContourGridDimensionEstimate {
  cols: number;
  rows: number;
  widthM: number;
  heightM: number;
  cellSizeM: number;
  cellSizeFt: number;
  wasClamped: boolean;
  maxAxisCap: number;
}

/**
 * Compute square-cell DEM sampling dimensions from an extraction bounding box and
 * optional custom ground resolution (meters or feet). Shared by ContourModal preview
 * and generateContours3DEP so displayed estimates match actual extracted grid size.
 */
export function computeContourGridDimensions(
  bbox: BBox,
  options?: {
    gridResolutionValue?: number | null;
    gridResolutionUnit?: 'm' | 'ft';
    sourceGrid?: { cols: number; rows: number; bbox: BBox } | null;
  }
): ContourGridDimensionEstimate {
  const FT_PER_M = 3.280839895;
  const sourceGrid = options?.sourceGrid ?? null;

  let effBBox = bbox;
  if (sourceGrid) {
    const gBox = sourceGrid.bbox;
    const minLon = Math.max(bbox.minLon, gBox.minLon);
    const maxLon = Math.min(bbox.maxLon, gBox.maxLon);
    const minLat = Math.max(bbox.minLat, gBox.minLat);
    const maxLat = Math.min(bbox.maxLat, gBox.maxLat);
    if (maxLon > minLon && maxLat > minLat) {
      effBBox = { minLon, minLat, maxLon, maxLat };
    }
  }

  const midLat = (effBBox.minLat + effBBox.maxLat) * 0.5;
  const cosLat = Math.max(0.1, Math.cos((midLat * Math.PI) / 180));
  const widthM = Math.max(1, (effBBox.maxLon - effBBox.minLon) * 111320 * cosLat);
  const heightM = Math.max(1, (effBBox.maxLat - effBBox.minLat) * 110975);

  const maxAxisCap = sourceGrid ? 1200 : 1600;
  const maxTotalCells = 1_600_000;

  let rawCols: number;
  let rawRows: number;
  const customVal = options?.gridResolutionValue;

  if (customVal && Number.isFinite(customVal) && customVal > 0) {
    const requestedResM =
      options?.gridResolutionUnit === 'ft' ? customVal * 0.3048 : customVal;
    const safeResM = Math.max(0.1, requestedResM);
    rawCols = Math.max(12, Math.round(widthM / safeResM));
    rawRows = Math.max(12, Math.round(heightM / safeResM));
  } else if (sourceGrid) {
    const srcLonSpan = Math.max(1e-12, sourceGrid.bbox.maxLon - sourceGrid.bbox.minLon);
    const srcLatSpan = Math.max(1e-12, sourceGrid.bbox.maxLat - sourceGrid.bbox.minLat);
    const nativeCols = Math.max(
      8,
      Math.round(((effBBox.maxLon - effBBox.minLon) / srcLonSpan) * sourceGrid.cols)
    );
    const nativeRows = Math.max(
      8,
      Math.round(((effBBox.maxLat - effBBox.minLat) / srcLatSpan) * sourceGrid.rows)
    );
    const autoCap = 800;
    const scale =
      Math.max(nativeCols, nativeRows) > autoCap ? autoCap / Math.max(nativeCols, nativeRows) : 1;
    rawCols = Math.max(8, Math.round(nativeCols * scale));
    rawRows = Math.max(8, Math.round(nativeRows * scale));
  } else {
    // Auto mode for USGS 3DEP 1m DEM: target crisp square cells (~560 on longest side,
    // never oversampling finer than native 1m LiDAR resolution except on tiny <32m sites)
    const maxSpanM = Math.max(widthM, heightM);
    const autoCellM = Math.max(1.0, maxSpanM / 560);
    rawCols = Math.max(24, Math.round(widthM / autoCellM));
    rawRows = Math.max(24, Math.round(heightM / autoCellM));
  }

  let cols = rawCols;
  let rows = rawRows;
  if (Math.max(cols, rows) > maxAxisCap) {
    const s = maxAxisCap / Math.max(cols, rows);
    cols = Math.max(12, Math.round(cols * s));
    rows = Math.max(12, Math.round(rows * s));
  }
  if (cols * rows > maxTotalCells) {
    const s = Math.sqrt(maxTotalCells / (cols * rows));
    cols = Math.max(12, Math.round(cols * s));
    rows = Math.max(12, Math.round(rows * s));
  }

  const wasClamped = Boolean(customVal && customVal > 0 && (cols < rawCols || rows < rawRows));
  const cellSizeM = (widthM / Math.max(1, cols) + heightM / Math.max(1, rows)) * 0.5;
  return {
    cols,
    rows,
    widthM,
    heightM,
    cellSizeM,
    cellSizeFt: cellSizeM * FT_PER_M,
    wasClamped,
    maxAxisCap,
  };
}

/**
 * Chain raw marching-triangles line segments (packed flat as [ax, ay, bx, by, ...])
 * into continuous polylines in O(N) time using zero-string 52-bit integer endpoint keys
 * and a flat Int32Array half-edge linked list (zero per-vertex array allocations).
 */
function stitchSegments(
  segs: number[],
  originLon: number,
  originLat: number,
  invSpanLon: number,
  invSpanLat: number
): LonLat[][] {
  const segLen = segs.length >> 2;
  if (segLen === 0) return [];
  // Scale coordinates into [0 .. 67,108,863] (26 bits each -> 52-bit safe JS integer key, <0.1mm precision)
  const SCALE = 67108863;
  const STRIDE = 67108864;

  const segK0 = new Float64Array(segLen);
  const segK1 = new Float64Array(segLen);
  const nextEdge = new Int32Array(segLen * 2);
  const head = new Map<number, number>();

  for (let idx = 0; idx < segLen; idx++) {
    const base = idx << 2;
    const k0 =
      Math.round((segs[base] - originLon) * invSpanLon * SCALE) * STRIDE +
      Math.round((originLat - segs[base + 1]) * invSpanLat * SCALE);
    const k1 =
      Math.round((segs[base + 2] - originLon) * invSpanLon * SCALE) * STRIDE +
      Math.round((originLat - segs[base + 3]) * invSpanLat * SCALE);
    segK0[idx] = k0;
    segK1[idx] = k1;

    const he0 = idx << 1;
    const prev0 = head.get(k0);
    nextEdge[he0] = prev0 === undefined ? -1 : prev0;
    head.set(k0, he0);

    const he1 = he0 | 1;
    const prev1 = head.get(k1);
    nextEdge[he1] = prev1 === undefined ? -1 : prev1;
    head.set(k1, he1);
  }

  const used = new Uint8Array(segLen);
  const polylines: LonLat[][] = [];

  for (let i = 0; i < segLen; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const baseI = i << 2;
    const tail: LonLat[] = [
      [segs[baseI], segs[baseI + 1]],
      [segs[baseI + 2], segs[baseI + 3]],
    ];

    let tailKey = segK1[i];
    while (true) {
      let he = head.get(tailKey);
      let nextIdx = -1;
      while (he !== undefined && he !== -1) {
        const ci = he >> 1;
        if (!used[ci]) {
          nextIdx = ci;
          break;
        }
        he = nextEdge[he];
      }
      if (nextIdx === -1) break;
      used[nextIdx] = 1;
      const b = nextIdx << 2;
      if (segK0[nextIdx] === tailKey) {
        tail.push([segs[b + 2], segs[b + 3]]);
        tailKey = segK1[nextIdx];
      } else {
        tail.push([segs[b], segs[b + 1]]);
        tailKey = segK0[nextIdx];
      }
    }

    const headRev: LonLat[] = [];
    let headKey = segK0[i];
    while (true) {
      let he = head.get(headKey);
      let nextIdx = -1;
      while (he !== undefined && he !== -1) {
        const ci = he >> 1;
        if (!used[ci]) {
          nextIdx = ci;
          break;
        }
        he = nextEdge[he];
      }
      if (nextIdx === -1) break;
      used[nextIdx] = 1;
      const b = nextIdx << 2;
      if (segK0[nextIdx] === headKey) {
        headRev.push([segs[b + 2], segs[b + 3]]);
        headKey = segK1[nextIdx];
      } else {
        headRev.push([segs[b], segs[b + 1]]);
        headKey = segK0[nextIdx];
      }
    }

    if (headRev.length > 0) {
      headRev.reverse();
      for (let k = 0; k < tail.length; k++) {
        headRev.push(tail[k]);
      }
      polylines.push(headRev);
    } else if (tail.length >= 2) {
      polylines.push(tail);
    }
  }
  return polylines;
}

const yieldToMainThread = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

/**
 * Marching Squares Contour Generator supporting:
 * 1. Any loaded ElevationGridData (imported DEMs, Terrain Comparison outputs, Raster Calculator outputs)
 * 2. Live USGS 3DEP 1m/bare-earth DEM GeoTIFF grids with Cubic/Bilinear resampling and custom ground spacing
 * Supports polygon boundary cropping, NaN-safe Gaussian DEM pre-smoothing, saddle asymptotic decider,
 * NoData cell skipping, closed-loop cyclic Chaikin smoothing, and index classification.
 */
export async function generateContours3DEP(req: ContourRequest): Promise<{
  features: GeoFeature[];
  source: string;
  minM: number;
  maxM: number;
  gridSize: string;
  bounds: BBox;
  rawVertexCount: number;
  finalVertexCount: number;
  discardedClosedCount: number;
  simplificationTolM: number;
}> {
  const M_PER_FT = 0.3048;
  const unitInterval = Math.max(0.01, req.intervalValue);
  const report = (percent: number, stage: string, detail?: string) => {
    req.onProgress?.({
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      stage,
      detail,
    });
  };
  const checkAborted = () => {
    if (req.signal?.aborted) {
      throw new DOMException('Contour generation cancelled.', 'AbortError');
    }
  };

  const cropMask = req.cropPolygon ?? null;
  const requestedBBox = cropMask ? cropMask.bbox : req.bbox;

  let effectiveBBox: BBox = requestedBBox;
  let cols: number;
  let rows: number;
  let values: Float32Array;
  let gridMinM = Infinity;
  let gridMaxM = -Infinity;
  let sourceName: string;
  let usePixelCenterCoords = false;

  const dimEst = computeContourGridDimensions(requestedBBox, {
    gridResolutionValue: req.gridResolutionValue ?? null,
    gridResolutionUnit: req.gridResolutionUnit ?? req.intervalUnit,
    sourceGrid: req.sourceGrid ?? null,
  });

  checkAborted();
  if (req.sourceGrid) {
    report(
      5,
      `Sampling "${req.sourceLabel || req.sourceGrid.source}"...`,
      `${dimEst.cols}×${dimEst.rows} DEM grid`
    );
    await yieldToMainThread();
    checkAborted();
    const srcGrid = req.sourceGrid;
    const gBox = srcGrid.bbox;
    const minLon = Math.max(requestedBBox.minLon, gBox.minLon);
    const maxLon = Math.min(requestedBBox.maxLon, gBox.maxLon);
    const minLat = Math.max(requestedBBox.minLat, gBox.minLat);
    const maxLat = Math.min(requestedBBox.maxLat, gBox.maxLat);

    if (maxLon <= minLon || maxLat <= minLat) {
      throw new Error(
        cropMask
          ? `The crop polygon "${cropMask.label}" does not overlap "${req.sourceLabel || srcGrid.source}".`
          : `The selected extraction extent does not overlap "${req.sourceLabel || srcGrid.source}".`
      );
    }

    effectiveBBox = { minLon, minLat, maxLon, maxLat };
    cols = dimEst.cols;
    rows = dimEst.rows;

    values = new Float32Array(cols * rows);
    const eLonSpan = effectiveBBox.maxLon - effectiveBBox.minLon;
    const eLatSpan = effectiveBBox.maxLat - effectiveBBox.minLat;

    for (let r = 0; r < rows; r++) {
      const lat = effectiveBBox.maxLat - (r / (rows - 1)) * eLatSpan;
      for (let c = 0; c < cols; c++) {
        const lon = effectiveBBox.minLon + (c / (cols - 1)) * eLonSpan;
        const z = sampleElevationGridAt(srcGrid, lon, lat, 'bilinear', false);
        values[r * cols + c] = z;
      }
    }
    sourceName = req.sourceLabel || srcGrid.source || 'Loaded Elevation Grid';
  } else {
    cols = dimEst.cols;
    rows = dimEst.rows;
    report(
      5,
      'Fetching USGS 3DEP 1m DEM...',
      `${cols}×${rows} · ${dimEst.cellSizeFt.toFixed(1)} ft (${dimEst.cellSizeM.toFixed(2)} m)/cell`
    );
    const interp: DEMInterpolation = req.demInterpolation ?? 'cubic';
    const grid = await sampleElevationGrid(
      effectiveBBox,
      cols,
      rows,
      req.useLive3DEP,
      req.signal,
      interp
    );
    checkAborted();
    effectiveBBox = grid.bbox;
    values = grid.values;
    sourceName = grid.source;
    usePixelCenterCoords = grid.source === 'USGS-3DEP-1m-Live';
  }

  // Optional Gaussian DEM pre-smoothing (defaults to 'light' on live USGS 3DEP to remove
  // 1m LiDAR pixel staircases & micro-terracing while preserving ridge/valley accuracy)
  const demSmoothingMode: 'none' | 'light' | 'medium' =
    req.demSmoothing ?? (req.sourceGrid ? 'none' : 'light');
  if (demSmoothingMode !== 'none') {
    report(20, 'Pre-smoothing elevation surface...', `${demSmoothingMode} Gaussian filter`);
    await yieldToMainThread();
    checkAborted();
    values = applyGaussianDemSmoothing(values, cols, rows, demSmoothingMode);
  }

  for (let i = 0; i < values.length; i++) {
    const z = values[i];
    if (Number.isFinite(z)) {
      if (z < gridMinM) gridMinM = z;
      if (z > gridMaxM) gridMaxM = z;
    }
  }

  const lonSpan = effectiveBBox.maxLon - effectiveBBox.minLon;
  const latSpan = effectiveBBox.maxLat - effectiveBBox.minLat;
  const toLon = usePixelCenterCoords
    ? (cx: number) => effectiveBBox.minLon + ((cx + 0.5) / cols) * lonSpan
    : (cx: number) => effectiveBBox.minLon + (cx / (cols - 1)) * lonSpan;
  const toLat = usePixelCenterCoords
    ? (ry: number) => effectiveBBox.maxLat - ((ry + 0.5) / rows) * latSpan
    : (ry: number) => effectiveBBox.maxLat - (ry / (rows - 1)) * latSpan;

  // Compute elevation range strictly inside the crop polygon when cropping is enabled
  let activeMinM = gridMinM;
  let activeMaxM = gridMaxM;
  if (cropMask) {
    let cMin = Infinity;
    let cMax = -Infinity;
    for (let r = 0; r < rows; r++) {
      const lat = toLat(r);
      for (let c = 0; c < cols; c++) {
        const lon = toLon(c);
        if (pointInCropMask(lon, lat, cropMask)) {
          const v = values[r * cols + c];
          if (Number.isFinite(v)) {
            if (v < cMin) cMin = v;
            if (v > cMax) cMax = v;
          }
        }
      }
    }
    if (!Number.isFinite(cMin) || !Number.isFinite(cMax)) {
      throw new Error(
        `No valid elevation cells were found inside crop polygon "${cropMask.label}".`
      );
    }
    activeMinM = cMin;
    activeMaxM = cMax;
  } else if (!Number.isFinite(activeMinM) || !Number.isFinite(activeMaxM)) {
    throw new Error('No valid (non-NoData) elevation cells were found in the selected extent.');
  }

  if (activeMaxM - activeMinM < 1e-4) {
    throw new Error('Selected elevation surface is completely flat — no contour levels exist.');
  }

  // Compute exact integer-indexed contour steps in the user's requested unit so the
  // interval is NEVER silently scaled up (e.g. 1 ft -> 6 ft / 7 ft) and has zero float drift.
  const activeMinInUnit = req.intervalUnit === 'ft' ? activeMinM / M_PER_FT : activeMinM;
  const activeMaxInUnit = req.intervalUnit === 'ft' ? activeMaxM / M_PER_FT : activeMaxM;
  const firstStep = Math.ceil(activeMinInUnit / unitInterval - 1e-9);
  const lastStep = Math.floor(activeMaxInUnit / unitInterval + 1e-9);
  const totalLevels = lastStep - firstStep + 1;

  if (totalLevels <= 0) {
    throw new Error(
      'No contour levels fall within the elevation range of the selected area. Try a smaller contour interval.'
    );
  }

  const MAX_CONTOUR_LEVELS = 5000;
  if (totalLevels > MAX_CONTOUR_LEVELS) {
    const reliefStr =
      req.intervalUnit === 'ft'
        ? `${Math.round(activeMaxInUnit - activeMinInUnit).toLocaleString()} ft`
        : `${(activeMaxInUnit - activeMinInUnit).toFixed(1)} m`;
    throw new Error(
      `The requested ${req.intervalValue} ${req.intervalUnit} interval spans ${totalLevels.toLocaleString()} contour levels across ${reliefStr} of relief (limit ${MAX_CONTOUR_LEVELS.toLocaleString()}). Increase the contour interval or crop to a smaller area.`
    );
  }

  const levelElevsUnit = new Float64Array(totalLevels);
  const levelElevsM = new Float64Array(totalLevels);
  for (let li = 0; li < totalLevels; li++) {
    const elevUnit = (firstStep + li) * unitInterval;
    levelElevsUnit[li] = elevUnit;
    levelElevsM[li] = req.intervalUnit === 'ft' ? elevUnit * M_PER_FT : elevUnit;
  }

  // Compute exact geographic coordinate span of the original DEM sample centers BEFORE
  // optional monotone bicubic surface subdivision so georeferencing stays pixel-exact.
  const startLon = usePixelCenterCoords
    ? effectiveBBox.minLon + (0.5 / cols) * lonSpan
    : effectiveBBox.minLon;
  const endLon = usePixelCenterCoords
    ? effectiveBBox.minLon + ((cols - 0.5) / cols) * lonSpan
    : effectiveBBox.maxLon;
  const startLat = usePixelCenterCoords
    ? effectiveBBox.maxLat - (0.5 / rows) * latSpan
    : effectiveBBox.maxLat;
  const endLat = usePixelCenterCoords
    ? effectiveBBox.maxLat - ((rows - 0.5) / rows) * latSpan
    : effectiveBBox.minLat;

  // Topology-preserving surface smoothing: refine the 3D DEM surface with Monotone Cubic
  // Hermite (PCHIP) interpolation BEFORE contour extraction instead of cutting 2D polyline
  // corners afterward. Because every contour level is extracted from the SAME continuous
  // triangulated surface, contours remain smooth around ridges, parallel with aligned vertices,
  // and mathematically guaranteed NEVER to cross or overlap even on vertical highwalls.
  const subFactor = computeContourSurfaceSubdivision(cols, rows, req.smooth);
  if (subFactor > 1) {
    report(
      24,
      `Refining 3D surface (${subFactor}× monotone cubic)...`,
      `${cols}×${rows} → ${(cols - 1) * subFactor + 1}×${(rows - 1) * subFactor + 1} cells`
    );
    await yieldToMainThread();
    checkAborted();
  }
  const refined =
    subFactor > 1
      ? refineDemGridMonotoneCubic(values, cols, rows, subFactor)
      : { values, cols, rows };
  const rValues = refined.values;
  const rCols = refined.cols;
  const rRows = refined.rows;

  const baseLevelM = levelElevsM[0];
  const exactIntervalM = req.intervalUnit === 'ft' ? unitInterval * M_PER_FT : unitInterval;
  const lonStep = (endLon - startLon) / Math.max(1, rCols - 1);
  const latStep = (startLat - endLat) / Math.max(1, rRows - 1);
  const invSpanLon = 1 / Math.max(1e-9, endLon - startLon);
  const invSpanLat = 1 / Math.max(1e-9, startLat - endLat);

  // Precompute per-cell-row elevation min/max so elevation-band streaming skips non-intersecting rows in O(1)
  const cellRows = rRows - 1;
  const rowMin = new Float32Array(cellRows);
  const rowMax = new Float32Array(cellRows);
  for (let r = 0; r < cellRows; r++) {
    let mn = Infinity;
    let mx = -Infinity;
    const off0 = r * rCols;
    const off1 = off0 + rCols;
    for (let c = 0; c < rCols; c++) {
      const v0 = rValues[off0 + c];
      const v1 = rValues[off1 + c];
      if (Number.isFinite(v0)) {
        if (v0 < mn) mn = v0;
        if (v0 > mx) mx = v0;
      }
      if (Number.isFinite(v1)) {
        if (v1 < mn) mn = v1;
        if (v1 > mx) mx = v1;
      }
    }
    rowMin[r] = mn;
    rowMax[r] = mx;
  }

  // Emit exact non-crossing contour segment across a single planar triangle (Global Mapper / CONREC method)
  // Appends 4 packed floats [ax, ay, bx, by] directly into targetSegs with zero intermediate tuple allocations.
  const processTriangle = (
    x0: number,
    y0: number,
    z0: number,
    b0: number,
    x1: number,
    y1: number,
    z1: number,
    b1: number,
    x2: number,
    y2: number,
    z2: number,
    b2: number,
    lv: number,
    targetSegs: number[]
  ) => {
    const tMask = b0 | (b1 << 1) | (b2 << 2);
    if (tMask === 0 || tMask === 7) return;

    let ax: number;
    let ay: number;
    let bx: number;
    let by: number;
    if (tMask === 1 || tMask === 6) {
      const d1 = z1 - z0;
      const t1 = Math.abs(d1) < 1e-12 ? 0.5 : Math.max(0, Math.min(1, (lv - z0) / d1));
      ax = x0 + (x1 - x0) * t1;
      ay = y0 + (y1 - y0) * t1;
      const d2 = z2 - z0;
      const t2 = Math.abs(d2) < 1e-12 ? 0.5 : Math.max(0, Math.min(1, (lv - z0) / d2));
      bx = x0 + (x2 - x0) * t2;
      by = y0 + (y2 - y0) * t2;
    } else if (tMask === 2 || tMask === 5) {
      const d1 = z0 - z1;
      const t1 = Math.abs(d1) < 1e-12 ? 0.5 : Math.max(0, Math.min(1, (lv - z1) / d1));
      ax = x1 + (x0 - x1) * t1;
      ay = y1 + (y0 - y1) * t1;
      const d2 = z2 - z1;
      const t2 = Math.abs(d2) < 1e-12 ? 0.5 : Math.max(0, Math.min(1, (lv - z1) / d2));
      bx = x1 + (x2 - x1) * t2;
      by = y1 + (y2 - y1) * t2;
    } else {
      const d1 = z0 - z2;
      const t1 = Math.abs(d1) < 1e-12 ? 0.5 : Math.max(0, Math.min(1, (lv - z2) / d1));
      ax = x2 + (x0 - x2) * t1;
      ay = y2 + (y0 - y2) * t1;
      const d2 = z1 - z2;
      const t2 = Math.abs(d2) < 1e-12 ? 0.5 : Math.max(0, Math.min(1, (lv - z2) / d2));
      bx = x2 + (x1 - x2) * t2;
      by = y2 + (y1 - y2) * t2;
    }

    if (Math.abs(ax - bx) < 1e-12 && Math.abs(ay - by) < 1e-12) return;

    if (cropMask) {
      const clipped = clipSegmentToCropMask([ax, ay], [bx, by], cropMask);
      for (let k = 0; k < clipped.length; k++) {
        const s = clipped[k];
        targetSegs.push(s[0][0], s[0][1], s[1][0], s[1][1]);
      }
    } else {
      targetSegs.push(ax, ay, bx, by);
    }
  };

  const features: GeoFeature[] = [];
  let featureIdx = 1;
  const isWholeInterval = Math.abs(unitInterval - Math.round(unitInterval)) < 1e-6;
  const fineDecimals = unitInterval < 1 ? 2 : 1;
  const safeIndexEvery = Math.max(1, Math.round(req.indexEvery));
  const minVertices = cropMask ? 2 : 3;

  // Local flat-Earth metric projection for isotropic Douglas-Peucker simplification & loop lengths
  const midLatRad = (((startLat + endLat) * 0.5) * Math.PI) / 180;
  const metersPerDegLon = 111320 * Math.max(0.1, Math.cos(midLatRad));
  const metersPerDegLat = 110975;
  const rCellSizeXM = Math.max(1e-3, lonStep * metersPerDegLon);
  const rCellSizeYM = Math.max(1e-3, latStep * metersPerDegLat);

  const simplificationLevel = Math.max(0, Math.min(100, Number(req.simplification) || 0));
  const simplificationTolM = computeSimplificationToleranceM(simplificationLevel, dimEst.cellSizeM);
  const preventCrossings = req.preventSimplificationCrossings ?? true;

  const discardClosedUnit = req.discardShortClosedUnit ?? req.intervalUnit;
  const minClosedLengthM =
    req.discardShortClosedLength && req.discardShortClosedLength > 0
      ? discardClosedUnit === 'ft'
        ? req.discardShortClosedLength * M_PER_FT
        : req.discardShortClosedLength
      : 0;

  // Local slope-clamped lateral cap: <= 35% of horizontal spacing to adjacent contour (interval / |grad z|)
  const localSpacingCapM =
    simplificationTolM > 0 && preventCrossings
      ? (lon: number, lat: number): number => {
          const fc = Math.max(1, Math.min(rCols - 2, Math.round((lon - startLon) / lonStep)));
          const fr = Math.max(1, Math.min(rRows - 2, Math.round((startLat - lat) / latStep)));
          const zL = rValues[fr * rCols + (fc - 1)];
          const zR = rValues[fr * rCols + (fc + 1)];
          const zT = rValues[(fr - 1) * rCols + fc];
          const zB = rValues[(fr + 1) * rCols + fc];
          if (
            !Number.isFinite(zL) ||
            !Number.isFinite(zR) ||
            !Number.isFinite(zT) ||
            !Number.isFinite(zB)
          ) {
            return simplificationTolM;
          }
          const dzdx = (zR - zL) / (2 * rCellSizeXM);
          const dzdy = (zB - zT) / (2 * rCellSizeYM);
          const grad = Math.hypot(dzdx, dzdy);
          if (grad < 1e-5) return simplificationTolM;
          const localSpacing = exactIntervalM / grad;
          return 0.35 * localSpacing;
        }
      : null;

  let rawVertexCount = 0;
  let finalVertexCount = 0;
  let discardedClosedCount = 0;

  // Elevation-Band Streaming CONREC Extraction:
  // Process contour levels in adaptive bands (10-12 passes max) so raw segments for only one
  // band live in memory at once while avoiding excessive grid re-scans.
  const BAND_SIZE = Math.max(80, Math.min(200, Math.ceil(totalLevels / 10)));
  for (let bandStart = 0; bandStart < totalLevels; bandStart += BAND_SIZE) {
    checkAborted();
    const bandEnd = Math.min(totalLevels - 1, bandStart + BAND_SIZE - 1);
    const bandCount = bandEnd - bandStart + 1;
    const bandMinM = levelElevsM[bandStart];
    const bandMaxM = levelElevsM[bandEnd];

    const bandSegments: number[][] = new Array(bandCount);
    for (let bi = 0; bi < bandCount; bi++) {
      bandSegments[bi] = [];
    }

    for (let r = 0; r < cellRows; r++) {
      if (rowMax[r] < bandMinM || rowMin[r] > bandMaxM) continue;
      const rowOff = r * rCols;
      const nextRowOff = rowOff + rCols;
      const yTop = startLat - r * latStep;
      const yBot = startLat - (r + 1) * latStep;
      const yMid = (yTop + yBot) * 0.5;

      for (let c = 0; c < rCols - 1; c++) {
        const tl = rValues[rowOff + c];
        const tr = rValues[rowOff + c + 1];
        const br = rValues[nextRowOff + c + 1];
        const bl = rValues[nextRowOff + c];

        if (
          !Number.isFinite(tl) ||
          !Number.isFinite(tr) ||
          !Number.isFinite(br) ||
          !Number.isFinite(bl)
        ) {
          continue;
        }

        let cMin = tl;
        let cMax = tl;
        if (tr < cMin) cMin = tr;
        else if (tr > cMax) cMax = tr;
        if (br < cMin) cMin = br;
        else if (br > cMax) cMax = br;
        if (bl < cMin) cMin = bl;
        else if (bl > cMax) cMax = bl;

        if (cMax < bandMinM || cMin > bandMaxM) continue;

        const liStart = Math.max(bandStart, Math.floor((cMin - baseLevelM) / exactIntervalM));
        const liEnd = Math.min(bandEnd, Math.ceil((cMax - baseLevelM) / exactIntervalM));
        if (liStart > liEnd) continue;

        const xLeft = startLon + c * lonStep;
        const xRight = startLon + (c + 1) * lonStep;
        const xMid = (xLeft + xRight) * 0.5;
        const zc = (tl + tr + br + bl) * 0.25;

        for (let li = liStart; li <= liEnd; li++) {
          const lv = levelElevsM[li] + 1e-6;
          const bTL = tl >= lv ? 1 : 0;
          const bTR = tr >= lv ? 1 : 0;
          const bBR = br >= lv ? 1 : 0;
          const bBL = bl >= lv ? 1 : 0;
          const bC = zc >= lv ? 1 : 0;

          if (bTL === bTR && bTR === bBR && bBR === bBL && bBL === bC) continue;

          const targetSegs = bandSegments[li - bandStart];
          processTriangle(xLeft, yTop, tl, bTL, xRight, yTop, tr, bTR, xMid, yMid, zc, bC, lv, targetSegs);
          processTriangle(xRight, yTop, tr, bTR, xRight, yBot, br, bBR, xMid, yMid, zc, bC, lv, targetSegs);
          processTriangle(xRight, yBot, br, bBR, xLeft, yBot, bl, bBL, xMid, yMid, zc, bC, lv, targetSegs);
          processTriangle(xLeft, yBot, bl, bBL, xLeft, yTop, tl, bTL, xMid, yMid, zc, bC, lv, targetSegs);
        }
      }
    }

    // Immediately stitch, simplify, and free raw segments for this band
    for (let bi = 0; bi < bandCount; bi++) {
      if (bi > 0 && (bi & 31) === 0) {
        checkAborted();
        const doneSoFar = bandStart + bi;
        report(
          28 + (doneSoFar / totalLevels) * 70,
          'Stitching & simplifying contours...',
          `${doneSoFar.toLocaleString()} / ${totalLevels.toLocaleString()} levels · ${features.length.toLocaleString()} lines · ${finalVertexCount.toLocaleString()} verts`
        );
        await yieldToMainThread();
      }
      const segments = bandSegments[bi];
      if (segments.length === 0) continue;

      const li = bandStart + bi;
      const polylines = stitchSegments(segments, startLon, startLat, invSpanLon, invSpanLat);
      bandSegments[bi] = [];

      const stepIndex = firstStep + li;
      const elevUnit = levelElevsUnit[li];
      const levelM = levelElevsM[li];
      const isIndex = Math.abs(stepIndex % safeIndexEvery) === 0;
      const labelNum = isWholeInterval
        ? String(Math.round(elevUnit))
        : String(Number(elevUnit.toFixed(fineDecimals)));
      const labelText = `${labelNum} ${req.intervalUnit}`;

      for (const rawLine of polylines) {
        if (rawLine.length < minVertices) continue;

        if (minClosedLengthM > 0 && rawLine.length >= 4) {
          const p0 = rawLine[0];
          const pLast = rawLine[rawLine.length - 1];
          const isClosed =
            Math.abs(p0[0] - pLast[0]) < 1e-6 && Math.abs(p0[1] - pLast[1]) < 1e-6;
          if (isClosed) {
            let perimM = 0;
            for (let k = 1; k < rawLine.length; k++) {
              const dx = (rawLine[k][0] - rawLine[k - 1][0]) * metersPerDegLon;
              const dy = (rawLine[k][1] - rawLine[k - 1][1]) * metersPerDegLat;
              perimM += Math.hypot(dx, dy);
            }
            if (perimM < minClosedLengthM) {
              discardedClosedCount++;
              continue;
            }
          }
        }

        const cleanLine = rawLine.length > 3 ? pruneCollinearContourVertices(rawLine) : rawLine;
        rawVertexCount += cleanLine.length;

        const coords =
          simplificationTolM > 0 && cleanLine.length > 3
            ? simplifyContourDouglasPeucker(
                cleanLine,
                simplificationTolM,
                metersPerDegLon,
                metersPerDegLat,
                startLon,
                endLat,
                localSpacingCapM
              )
            : cleanLine;
        finalVertexCount += coords.length;

        features.push({
          id: `ctr-${featureIdx++}`,
          geometry: {
            type: 'LineString',
            coordinates: coords,
          },
          properties: {
            ...(req.intervalUnit === 'ft'
              ? { elevation_ft: Number(elevUnit.toFixed(fineDecimals)) }
              : { elevation_m: Number(levelM.toFixed(fineDecimals)) }),
            label: labelText,
            contour_type: isIndex ? 'Index' : 'Intermediate',
            source: sourceName,
          },
        });
      }
    }

    const doneLevels = bandEnd + 1;
    const pct = 28 + (doneLevels / totalLevels) * 70;
    report(
      pct,
      'Extracting & stitching contours...',
      `${doneLevels.toLocaleString()} / ${totalLevels.toLocaleString()} levels · ${features.length.toLocaleString()} lines · ${finalVertexCount.toLocaleString()} verts`
    );
    await yieldToMainThread();
  }

  report(
    100,
    'Contours ready',
    `${features.length.toLocaleString()} lines · ${finalVertexCount.toLocaleString()} vertices`
  );

  const resLabel =
    req.intervalUnit === 'ft'
      ? `${dimEst.cellSizeFt.toFixed(1)} ft (${dimEst.cellSizeM.toFixed(2)} m)`
      : `${dimEst.cellSizeM.toFixed(2)} m (${dimEst.cellSizeFt.toFixed(1)} ft)`;

  return {
    features,
    source: sourceName,
    minM: activeMinM,
    maxM: activeMaxM,
    gridSize:
      subFactor > 1
        ? `${cols}×${rows} (${resLabel}) → ${rCols}×${rRows} (${subFactor}× cubic)`
        : `${cols}×${rows} · ${resLabel}/cell`,
    bounds: effectiveBBox,
    rawVertexCount,
    finalVertexCount,
    discardedClosedCount,
    simplificationTolM,
  };
}

function haversineDistanceM(a: LonLat, b: LonLat): number {
  const R = 6371008.8;
  const toRad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toRad;
  const dLon = (b[0] - a[0]) * toRad;
  const lat1 = a[1] * toRad;
  const lat2 = b[1] * toRad;
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

function buildProfileSamplesFromSampler(
  start: LonLat,
  end: LonLat,
  samples: number,
  sampleElev: (lon: number, lat: number) => number
): ProfileSample[] {
  const result: ProfileSample[] = [];
  const totalDistM = haversineDistanceM(start, end);

  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const lon = start[0] + (end[0] - start[0]) * t;
    const lat = start[1] + (end[1] - start[1]) * t;
    const distM = totalDistM * t;
    const elevM = sampleElev(lon, lat);

    result.push({
      distanceM: Number(distM.toFixed(2)),
      lon,
      lat,
      elevationM: Number(elevM.toFixed(2)),
    });
  }

  return result;
}

/** Synchronous elevation profile fallback */
export function computeElevationProfile(start: LonLat, end: LonLat, samples = 80): ProfileSample[] {
  return buildProfileSamplesFromSampler(start, end, samples, sampleSyntheticElevationM);
}

interface USGSGetSamplesResponse {
  samples?: Array<{
    location?: { x: number; y: number };
    locationId?: number;
    value?: string | number;
    resolution?: number;
  }>;
  error?: { code?: number; message?: string };
}

/**
 * Query USGS 3DEP ImageServer/getSamples directly with exact multipoint coordinates along the line.
 * This hits the native 1m LiDAR DEM mosaic (resolution = 1m where available across the US)
 * instead of a downsampled GeoTIFF overview, and preserves exact start/end station coordinates.
 */
async function fetchUSGS3DEPProfileGetSamples(
  coords: LonLat[],
  signal?: AbortSignal
): Promise<{ elevations: number[]; has1mDem: boolean } | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 35000);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const body = new URLSearchParams({
      geometry: JSON.stringify({
        points: coords,
        spatialReference: { wkid: 4326 },
      }),
      geometryType: 'esriGeometryMultipoint',
      returnFirstValueOnly: 'true',
      interpolation: 'RSP_BilinearInterpolation',
      f: 'json',
    });

    const resp = await fetch(USGS_3DEP_GETSAMPLES, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: controller.signal,
    });
    if (!resp.ok) return null;

    const json = (await resp.json()) as USGSGetSamplesResponse;
    if (!json || json.error || !Array.isArray(json.samples) || json.samples.length === 0) {
      return null;
    }

    // ArcGIS getSamples groups points by rasterId rather than preserving input order.
    // Re-index strictly by locationId so each elevation maps to its exact coordinate along the line.
    const elevations = new Array<number>(coords.length).fill(NaN);
    let validCount = 0;
    let oneMeterCount = 0;

    for (const s of json.samples) {
      const idx = typeof s.locationId === 'number' ? s.locationId : -1;
      if (idx < 0 || idx >= coords.length) continue;
      const val = Number(s.value);
      if (Number.isFinite(val) && val > -500 && val < 9000) {
        elevations[idx] = val;
        validCount++;
        if (typeof s.resolution === 'number' && s.resolution > 0 && s.resolution <= 2.5) {
          oneMeterCount++;
        }
      }
    }

    if (validCount < Math.max(2, Math.floor(coords.length * 0.25))) {
      return null;
    }

    // Linearly interpolate any isolated NoData gaps from nearest valid neighbors
    for (let i = 0; i < elevations.length; i++) {
      if (Number.isFinite(elevations[i])) continue;
      let prev = i - 1;
      while (prev >= 0 && !Number.isFinite(elevations[prev])) prev--;
      let next = i + 1;
      while (next < elevations.length && !Number.isFinite(elevations[next])) next++;
      if (prev >= 0 && next < elevations.length) {
        const t = (i - prev) / (next - prev);
        elevations[i] = elevations[prev] + (elevations[next] - elevations[prev]) * t;
      } else if (prev >= 0) {
        elevations[i] = elevations[prev];
      } else if (next < elevations.length) {
        elevations[i] = elevations[next];
      }
    }

    return {
      elevations,
      has1mDem: oneMeterCount > 0,
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Live USGS 3DEP 1m DEM terrain elevation profile */
export async function computeElevationProfileLive(
  start: LonLat,
  end: LonLat,
  samples = 80,
  offlineMode = false,
  signal?: AbortSignal
): Promise<{
  samples: ProfileSample[];
  source: ElevationGrid['source'];
  resolutionLabel: string;
}> {
  const count = Math.max(8, Math.min(160, Math.round(samples)));
  const totalDistM = haversineDistanceM(start, end);
  const coords: LonLat[] = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    coords.push([start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t]);
  }

  if (!offlineMode) {
    // 1. Primary: Exact native 1m DEM sampling via USGS 3DEP ImageServer/getSamples
    const direct = await fetchUSGS3DEPProfileGetSamples(coords, signal);
    if (direct) {
      const pts: ProfileSample[] = coords.map((pt, i) => ({
        distanceM: Number(((totalDistM * i) / count).toFixed(2)),
        lon: pt[0],
        lat: pt[1],
        elevationM: Number(direct.elevations[i].toFixed(2)),
      }));
      return {
        samples: pts,
        source: 'USGS-3DEP-1m-Live',
        resolutionLabel: direct.has1mDem ? 'USGS 3DEP 1m DEM' : 'USGS 3DEP Seamless DEM',
      };
    }

    // 2. Fallback: High-resolution Float32 GeoTIFF grid from USGS 3DEP exportImage
    if (!signal?.aborted) {
      const padLon = Math.max(0.0004, Math.abs(end[0] - start[0]) * 0.08);
      const padLat = Math.max(0.0004, Math.abs(end[1] - start[1]) * 0.08);
      const bbox: BBox = {
        minLon: Math.min(start[0], end[0]) - padLon,
        maxLon: Math.max(start[0], end[0]) + padLon,
        minLat: Math.min(start[1], end[1]) - padLat,
        maxLat: Math.max(start[1], end[1]) + padLat,
      };
      const grid = await fetchUSGS3DEPElevationGrid(bbox, 256, 256, signal, 'bilinear');
      if (grid) {
        const pts = buildProfileSamplesFromSampler(start, end, count, (lon, lat) =>
          sampleGridElevationM(grid, lon, lat)
        );
        return {
          samples: pts,
          source: 'USGS-3DEP-1m-Live',
          resolutionLabel: 'USGS 3DEP DEM Grid',
        };
      }
    }
  }

  const pts = buildProfileSamplesFromSampler(start, end, count, sampleSyntheticElevationM);
  return {
    samples: pts,
    source: 'Synthetic-3DEP-Fallback',
    resolutionLabel: 'Offline Terrain Fallback',
  };
}
