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

export type DEMInterpolation = 'nearest' | 'bilinear';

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
  interpolation: DEMInterpolation = 'nearest'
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
    interpolation === 'nearest' ? 'RSP_NearestNeighbor' : 'RSP_BilinearInterpolation';
  const url =
    `${USGS_3DEP_IMAGESERVER}?bbox=${clamped.minLon.toFixed(6)},${clamped.minLat.toFixed(6)},${clamped.maxLon.toFixed(6)},${clamped.maxLat.toFixed(6)}` +
    `&bboxSR=4326&imageSR=4326&size=${cols},${rows}&adjustAspectRatio=false` +
    `&format=tiff&pixelType=F32&noData=-9999&interpolation=${interpParam}&f=image`;

  const timeoutMs = cols * rows >= 65536 ? 38000 : 30000;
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
  interpolation: DEMInterpolation = 'nearest'
): Promise<ElevationGrid> {
  if (useLive3DEP) {
    const live = await fetchUSGS3DEPElevationGrid(bbox, cols, rows, signal, interpolation);
    if (live) return live;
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

/** Chaikin corner-cutting curve smoother for clean cartographic contour lines */
function chaikinSmooth(pts: LonLat[], iterations = 2): LonLat[] {
  let curr = pts;
  for (let it = 0; it < iterations; it++) {
    if (curr.length < 3) break;
    const next: LonLat[] = [curr[0]];
    for (let i = 0; i < curr.length - 1; i++) {
      const [x0, y0] = curr[i];
      const [x1, y1] = curr[i + 1];
      next.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1]);
      next.push([0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
    }
    next.push(curr[curr.length - 1]);
    curr = next;
  }
  return curr;
}

/** Chain raw marching-squares line segments into continuous polylines */
function stitchSegments(segments: Array<[LonLat, LonLat]>): LonLat[][] {
  const key = (p: LonLat) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
  const adj = new Map<string, number[]>();
  segments.forEach((seg, idx) => {
    const k0 = key(seg[0]);
    const k1 = key(seg[1]);
    if (!adj.has(k0)) adj.set(k0, []);
    if (!adj.has(k1)) adj.set(k1, []);
    adj.get(k0)!.push(idx);
    adj.get(k1)!.push(idx);
  });

  const used = new Uint8Array(segments.length);
  const polylines: LonLat[][] = [];

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const line: LonLat[] = [segments[i][0], segments[i][1]];

    let growing = true;
    while (growing) {
      growing = false;
      const tailKey = key(line[line.length - 1]);
      const candidates = adj.get(tailKey) ?? [];
      for (const ci of candidates) {
        if (used[ci]) continue;
        used[ci] = 1;
        const [a, b] = segments[ci];
        line.push(key(a) === tailKey ? b : a);
        growing = true;
        break;
      }
    }

    growing = true;
    while (growing) {
      growing = false;
      const headKey = key(line[0]);
      const candidates = adj.get(headKey) ?? [];
      for (const ci of candidates) {
        if (used[ci]) continue;
        used[ci] = 1;
        const [a, b] = segments[ci];
        line.unshift(key(a) === headKey ? b : a);
        growing = true;
        break;
      }
    }

    if (line.length >= 2) {
      polylines.push(line);
    }
  }
  return polylines;
}

/**
 * Marching Squares Contour Generator supporting:
 * 1. Any loaded ElevationGridData (imported DEMs, Terrain Comparison outputs, Raster Calculator outputs)
 * 2. Live USGS 3DEP 1m/bare-earth DEM GeoTIFF grids (with offline deterministic fallback)
 * Supports polygon boundary cropping, NoData cell skipping, Chaikin smoothing, and index classification.
 */
export async function generateContours3DEP(req: ContourRequest): Promise<{
  features: GeoFeature[];
  source: string;
  minM: number;
  maxM: number;
  gridSize: string;
  bounds: BBox;
}> {
  const intervalM = req.intervalUnit === 'ft' ? req.intervalValue * 0.3048 : req.intervalValue;
  const safeIntervalM = Math.max(0.05, intervalM);

  const cropMask = req.cropPolygon ?? null;
  const requestedBBox = cropMask ? cropMask.bbox : req.bbox;

  let effectiveBBox: BBox = requestedBBox;
  let cols = 112;
  let rows = 92;
  let values: Float32Array;
  let gridMinM = Infinity;
  let gridMaxM = -Infinity;
  let sourceName: string;

  if (req.sourceGrid) {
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
    const srcLonSpan = Math.max(1e-12, gBox.maxLon - gBox.minLon);
    const srcLatSpan = Math.max(1e-12, gBox.maxLat - gBox.minLat);
    const rawCols = Math.max(6, Math.round(((maxLon - minLon) / srcLonSpan) * srcGrid.cols));
    const rawRows = Math.max(6, Math.round(((maxLat - minLat) / srcLatSpan) * srcGrid.rows));
    const maxDim = 220;
    const scale = Math.max(rawCols, rawRows) > maxDim ? maxDim / Math.max(rawCols, rawRows) : 1;
    cols = Math.max(6, Math.min(maxDim, Math.round(rawCols * scale)));
    rows = Math.max(6, Math.min(maxDim, Math.round(rawRows * scale)));

    values = new Float32Array(cols * rows);
    const eLonSpan = effectiveBBox.maxLon - effectiveBBox.minLon;
    const eLatSpan = effectiveBBox.maxLat - effectiveBBox.minLat;

    for (let r = 0; r < rows; r++) {
      const lat = effectiveBBox.maxLat - (r / (rows - 1)) * eLatSpan;
      for (let c = 0; c < cols; c++) {
        const lon = effectiveBBox.minLon + (c / (cols - 1)) * eLonSpan;
        const z = sampleElevationGridAt(srcGrid, lon, lat, 'bilinear', false);
        values[r * cols + c] = z;
        if (Number.isFinite(z)) {
          if (z < gridMinM) gridMinM = z;
          if (z > gridMaxM) gridMaxM = z;
        }
      }
    }
    sourceName = req.sourceLabel || srcGrid.source || 'Loaded Elevation Grid';
  } else {
    const grid = await sampleElevationGrid(effectiveBBox, cols, rows, req.useLive3DEP);
    values = grid.values;
    gridMinM = grid.minM;
    gridMaxM = grid.maxM;
    sourceName = grid.source;
  }

  const lonSpan = effectiveBBox.maxLon - effectiveBBox.minLon;
  const latSpan = effectiveBBox.maxLat - effectiveBBox.minLat;
  const toLon = (cx: number) => effectiveBBox.minLon + (cx / (cols - 1)) * lonSpan;
  const toLat = (ry: number) => effectiveBBox.maxLat - (ry / (rows - 1)) * latSpan;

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

  const startLevel = Math.ceil(activeMinM / safeIntervalM) * safeIntervalM;
  const maxLevels = 120;
  const stepCount = Math.min(maxLevels, Math.floor((activeMaxM - startLevel) / safeIntervalM) + 1);
  const actualIntervalM =
    (activeMaxM - startLevel) / Math.max(1, stepCount) > safeIntervalM * 1.15
      ? safeIntervalM * Math.ceil((activeMaxM - startLevel) / (maxLevels * safeIntervalM))
      : safeIntervalM;

  const features: GeoFeature[] = [];
  let featureIdx = 1;
  const fineDecimals = req.intervalValue < 1 ? 2 : 1;

  for (let level = startLevel; level <= activeMaxM + 1e-9; level += actualIntervalM) {
    const segments: Array<[LonLat, LonLat]> = [];

    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const tl = values[r * cols + c];
        const tr = values[r * cols + c + 1];
        const br = values[(r + 1) * cols + c + 1];
        const bl = values[(r + 1) * cols + c];

        // Skip any cell touching a NoData (NaN) sample
        if (
          !Number.isFinite(tl) ||
          !Number.isFinite(tr) ||
          !Number.isFinite(br) ||
          !Number.isFinite(bl)
        ) {
          continue;
        }

        const mask =
          (tl >= level ? 8 : 0) |
          (tr >= level ? 4 : 0) |
          (br >= level ? 2 : 0) |
          (bl >= level ? 1 : 0);

        if (mask === 0 || mask === 15) continue;

        const interp = (v1: number, v2: number) => {
          const denom = v2 - v1;
          return Math.abs(denom) < 1e-6 ? 0.5 : (level - v1) / denom;
        };

        const top: LonLat = [toLon(c + interp(tl, tr)), toLat(r)];
        const right: LonLat = [toLon(c + 1), toLat(r + interp(tr, br))];
        const bottom: LonLat = [toLon(c + interp(bl, br)), toLat(r + 1)];
        const left: LonLat = [toLon(c), toLat(r + interp(tl, bl))];

        const addSeg = (p1: LonLat, p2: LonLat) => {
          if (cropMask) {
            const clipped = clipSegmentToCropMask(p1, p2, cropMask);
            for (const seg of clipped) {
              segments.push(seg);
            }
          } else {
            segments.push([p1, p2]);
          }
        };

        switch (mask) {
          case 1:
          case 14:
            addSeg(left, bottom);
            break;
          case 2:
          case 13:
            addSeg(bottom, right);
            break;
          case 3:
          case 12:
            addSeg(left, right);
            break;
          case 4:
          case 11:
            addSeg(top, right);
            break;
          case 5:
            addSeg(left, top);
            addSeg(bottom, right);
            break;
          case 6:
          case 9:
            addSeg(top, bottom);
            break;
          case 7:
          case 8:
            addSeg(left, top);
            break;
          case 10:
            addSeg(top, right);
            addSeg(left, bottom);
            break;
        }
      }
    }

    const polylines = stitchSegments(segments);
    const elevFtRaw = level / 0.3048;
    const displayElev =
      req.intervalUnit === 'ft'
        ? req.intervalValue < 1
          ? Number(elevFtRaw.toFixed(2))
          : Math.round(elevFtRaw)
        : Number(level.toFixed(fineDecimals));
    const stepIndex = Math.round(displayElev / Math.max(1e-6, req.intervalValue));
    const isIndex = Math.abs(stepIndex % Math.max(1, req.indexEvery)) === 0;
    const minVertices = cropMask ? 2 : 3;

    for (const rawLine of polylines) {
      if (rawLine.length < minVertices) continue;
      const coords = req.smooth && rawLine.length >= 3 ? chaikinSmooth(rawLine, 1) : rawLine;
      const labelText =
        req.intervalUnit === 'ft'
          ? `${req.intervalValue < 1 ? elevFtRaw.toFixed(2) : Math.round(elevFtRaw)} ft`
          : `${level.toFixed(fineDecimals)} m`;
      features.push({
        id: `ctr-${featureIdx++}`,
        geometry: {
          type: 'LineString',
          coordinates: coords,
        },
        properties: {
          ...(req.intervalUnit === 'ft'
            ? { elevation_ft: Number(elevFtRaw.toFixed(fineDecimals)) }
            : { elevation_m: Number(level.toFixed(fineDecimals)) }),
          label: labelText,
          contour_type: isIndex ? 'Index' : 'Intermediate',
          source: sourceName,
        },
      });
    }
  }

  return {
    features,
    source: sourceName,
    minM: activeMinM,
    maxM: activeMaxM,
    gridSize: `${cols}×${rows}`,
    bounds: effectiveBBox,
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
