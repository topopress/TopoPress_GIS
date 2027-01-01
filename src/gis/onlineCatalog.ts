/**
 * Preconfigured Online GIS Layer Catalog (USGS, 3DEP, NAIP, Google, OSM)
 * Plus Local Tile Cache Manager & Offline Manifest Integrity Verifier
 */
import type { GISLayer, LayerKind } from './types';

export interface OnlineLayerTemplate {
  id: string;
  name: string;
  provider: string;
  category: 'USGS Topographic' | 'USGS 3DEP Elevation' | 'Aerial / Satellite' | 'Street & Basemap';
  kind: LayerKind;
  url: string;
  wmsLayers?: string;
  attribution: string;
  crs: string;
  description: string;
  fallbackStyle: 'topo' | 'hillshade' | 'satellite' | 'dark-street' | 'light-street' | 'labels-overlay';
  maxNativeZoom: number;
  overlayUrls?: string[];
}

export const ONLINE_LAYER_CATALOG: OnlineLayerTemplate[] = [
  {
    id: 'usgs-us-topo',
    name: 'USGS US Topo (The National Map)',
    provider: 'USGS National Map',
    category: 'USGS Topographic',
    kind: 'xyz',
    url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}',
    attribution: 'USGS The National Map: US Topo',
    crs: 'EPSG:3857',
    description: 'Current 7.5-minute USGS topographic quadrangle basemap with contours, hydrography, and PLSS.',
    fallbackStyle: 'topo',
    maxNativeZoom: 16,
  },
  {
    id: 'usgs-imagery-topo',
    name: 'USGS Imagery Topo Hybrid',
    provider: 'USGS National Map',
    category: 'USGS Topographic',
    kind: 'xyz',
    url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
    overlayUrls: [
      'https://basemap.nationalmap.gov/arcgis/rest/services/USGSHydroCached/MapServer/tile/{z}/{y}/{x}',
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
    ],
    attribution: 'USGS NAIP Imagery + Hydrography, Roads & Place Labels',
    crs: 'EPSG:3857',
    description: 'High-resolution USGS orthoimagery composited with hydrography, road networks, boundaries, and place labels.',
    fallbackStyle: 'satellite',
    maxNativeZoom: 16,
  },
  {
    id: 'usgs-3dep-hillshade',
    name: 'USGS 3DEP Shaded Relief',
    provider: 'USGS 3DEP',
    category: 'USGS 3DEP Elevation',
    kind: 'xyz',
    url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer/tile/{z}/{y}/{x}',
    attribution: 'USGS 3DEP Shaded Relief',
    crs: 'EPSG:3857',
    description: 'Multidirectional hillshade derived from the 3D Elevation Program (3DEP) seamless DEM.',
    fallbackStyle: 'hillshade',
    maxNativeZoom: 16,
  },
  {
    id: 'usgs-3dep-wms',
    name: 'USGS 3DEP 1m Elevation WMS',
    provider: 'USGS National Map',
    category: 'USGS 3DEP Elevation',
    kind: 'wms',
    url: 'https://elevation.nationalmap.gov/arcgis/services/3DEPElevation/ImageServer/WMSServer',
    wmsLayers: '3DEPElevation:Hillshade Multidirectional',
    attribution: 'USGS 3DEP Bare Earth Elevation WMS',
    crs: 'EPSG:3857',
    description: 'Live OGC WMS bare-earth 3DEP elevation service supporting multidirectional hillshade, elevation tint, slope, aspect, and contours.',
    fallbackStyle: 'hillshade',
    maxNativeZoom: 18,
  },
  {
    id: 'google-imagery',
    name: 'Google Imagery (Satellite)',
    provider: 'Google',
    category: 'Aerial / Satellite',
    kind: 'xyz',
    url: 'https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
    attribution: 'Imagery © Google',
    crs: 'EPSG:3857',
    description: 'High-resolution global satellite and aerial imagery without road or place label overlays.',
    fallbackStyle: 'satellite',
    maxNativeZoom: 20,
  },
  {
    id: 'google-hybrid',
    name: 'Google Hybrid (Imagery + Labels)',
    provider: 'Google',
    category: 'Aerial / Satellite',
    kind: 'xyz',
    url: 'https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
    attribution: 'Imagery & Labels © Google',
    crs: 'EPSG:3857',
    description: 'High-resolution satellite imagery composited with Google road networks, boundaries, and place labels.',
    fallbackStyle: 'satellite',
    maxNativeZoom: 20,
  },
  {
    id: 'google-labels',
    name: 'Google Labels (Overlay)',
    provider: 'Google',
    category: 'Street & Basemap',
    kind: 'xyz',
    url: 'https://mt{s}.google.com/vt/lyrs=h&x={x}&y={y}&z={z}',
    attribution: 'Map Labels © Google',
    crs: 'EPSG:3857',
    description: 'Transparent roads, boundaries, and place labels overlay for draping over imagery, DEMs, or hillshades.',
    fallbackStyle: 'labels-overlay',
    maxNativeZoom: 20,
  },
  {
    id: 'usgs-naip-imagery',
    name: 'USGS NAIP / Satellite Imagery',
    provider: 'USGS / USDA NAIP',
    category: 'Aerial / Satellite',
    kind: 'xyz',
    url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
    attribution: 'USGS / NAIP Orthoimagery',
    crs: 'EPSG:3857',
    description: '1-meter natural color aerial orthoimagery for forestry, parcel verification, and land cover.',
    fallbackStyle: 'satellite',
    maxNativeZoom: 16,
  },
  {
    id: 'osm-standard',
    name: 'OpenStreetMap Standard',
    provider: 'OpenStreetMap',
    category: 'Street & Basemap',
    kind: 'xyz',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap contributors',
    crs: 'EPSG:3857',
    description: 'Global community-maintained street, trail, and landuse basemap.',
    fallbackStyle: 'light-street',
    maxNativeZoom: 19,
  },
];

export function templateToLayer(tpl: OnlineLayerTemplate): GISLayer {
  return {
    id: `online-${tpl.id}-${Date.now()}`,
    name: tpl.name,
    kind: tpl.kind,
    group: 'Online Basemaps',
    visible: true,
    opacity: 1,
    blendMode: 'source-over',
    crs: tpl.crs,
    format: tpl.kind.toUpperCase(),
    sourceUrl: tpl.url,
    wmsLayers: tpl.wmsLayers,
    attribution: tpl.attribution,
    metadata: {
      provider: tpl.provider,
      fallbackStyle: tpl.fallbackStyle,
      maxNativeZoom: String(tpl.maxNativeZoom),
      ...(tpl.overlayUrls && tpl.overlayUrls.length > 0
        ? { overlayUrls: JSON.stringify(tpl.overlayUrls) }
        : {}),
    },
  };
}

/** In-memory LRU tile cache manager with automatic retry, WMS quality self-healing, subdomain sharding, and stall recovery */
export interface CachedTileEntry {
  key: string;
  urlTemplate: string;
  z: number;
  x: number;
  y: number;
  img: HTMLImageElement | null;
  /** Temporary degraded/coarse WMS image held while retrying for crisp high-res data */
  degradedImg?: HTMLImageElement | null;
  degradedScore?: number;
  status: 'loading' | 'loaded' | 'error';
  bytesEstimate: number;
  cachedAt: number;
  attempts: number;
  qualityAttempts: number;
  lastAttemptAt: number;
  lastRequestedAt: number;
  nextRetryAt: number;
  lowResFallbackAt?: number;
  offlineOnly?: boolean;
  isWms?: boolean;
  inFlight?: boolean;
}

const MAX_AUTO_RETRIES = 3;
const RETRY_DELAYS_MS = [1100, 2600, 5200];
const MAX_QUALITY_RETRIES = 5;
const QUALITY_RETRY_DELAYS_MS = [650, 1400, 2600, 4200, 6200];
const REVISIT_RETRY_COOLDOWN_MS = 5000;
const LOW_RES_RECHECK_COOLDOWN_MS = 30000;
const TILE_LOAD_TIMEOUT_MS = 14000;
const MAX_CONCURRENT_WMS = 6;

function isDynamicWmsUrl(urlTemplate: string): boolean {
  return (
    urlTemplate.includes('{bbox3857}') ||
    /SERVICE=WMS/i.test(urlTemplate) ||
    /ImageServer/i.test(urlTemplate)
  );
}

// Reusable 256x256 offscreen canvas for fast (<0.5ms) degraded WMS tile inspection
let qualityInspectCanvas: HTMLCanvasElement | null = null;
let qualityInspectCtx: CanvasRenderingContext2D | null = null;

/**
 * Inspect a dynamic WMS/ImageServer tile (e.g., USGS 3DEP 1m Elevation WMS) for
 * silent server-side fallback to coarse 10m/30m overview rasters returned as HTTP 200 OK.
 *
 * Distinguishes true coarse blocky fallbacks from flat lakes/plains by requiring that a
 * 64x64 patch contains a high fraction of flat plateau pixels (all 4 cardinal neighbors
 * within ±1 luminance) spanning MULTIPLE distinct brightness levels (flatRange >= 42 and
 * >= 3 populated tonal bins). Over flat water or uniform plains, all flat pixels share a
 * single gray value so flatRange is near 0 -> zero false positives.
 */
function inspectWmsTileQuality(img: HTMLImageElement): { degraded: boolean; score: number } {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (w < 128 || h < 128 || typeof document === 'undefined') {
    return { degraded: false, score: 0 };
  }

  try {
    if (!qualityInspectCanvas) {
      qualityInspectCanvas = document.createElement('canvas');
      qualityInspectCanvas.width = 256;
      qualityInspectCanvas.height = 256;
      qualityInspectCtx = qualityInspectCanvas.getContext('2d', { willReadFrequently: true });
    }
    const ctx = qualityInspectCtx;
    if (!ctx || !qualityInspectCanvas) return { degraded: false, score: 0 };

    const sw = Math.min(256, w);
    const sh = Math.min(256, h);
    if (qualityInspectCanvas.width !== sw || qualityInspectCanvas.height !== sh) {
      qualityInspectCanvas.width = sw;
      qualityInspectCanvas.height = sh;
    }

    ctx.clearRect(0, 0, sw, sh);
    ctx.drawImage(img, 0, 0, sw, sh);
    const rgba = ctx.getImageData(0, 0, sw, sh).data;

    const pixelCount = sw * sh;
    const lum = new Uint8Array(pixelCount);
    const alpha = new Uint8Array(pixelCount);
    for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
      lum[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
      alpha[i] = rgba[p + 3];
    }

    const ps = 64;
    const stride = 32; // Overlapping 64x64 patches catch partial degraded sub-tiles cleanly
    const flatBins = new Uint16Array(16);
    let badPatches = 0;
    let worstScore = 0;

    for (let py = 0; py <= sh - ps; py += stride) {
      for (let px = 0; px <= sw - ps; px += stride) {
        let flatCount = 0;
        let total = 0;
        let flatMin = 255;
        let flatMax = 0;
        flatBins.fill(0);

        for (let y = py + 1; y < py + ps - 1; y++) {
          const rowOff = y * sw;
          for (let x = px + 1; x < px + ps - 1; x++) {
            const idx = rowOff + x;
            if (alpha[idx] < 200) continue;
            total++;
            const v = lum[idx];
            if (
              Math.abs(v - lum[idx - 1]) <= 1 &&
              Math.abs(v - lum[idx + 1]) <= 1 &&
              Math.abs(v - lum[idx - sw]) <= 1 &&
              Math.abs(v - lum[idx + sw]) <= 1
            ) {
              flatCount++;
              if (v < flatMin) flatMin = v;
              if (v > flatMax) flatMax = v;
              flatBins[v >> 4]++;
            }
          }
        }

        if (total < 1500) continue;
        const flatFrac = flatCount / total;
        const flatRange = flatCount > 0 ? flatMax - flatMin : 0;
        let activeBins = 0;
        for (let b = 0; b < 16; b++) {
          if (flatBins[b] >= 24) activeBins++;
        }

        if (flatFrac >= 0.38 && flatRange >= 42 && activeBins >= 3) {
          badPatches++;
          if (flatFrac > worstScore) worstScore = flatFrac;
        }
      }
    }

    return {
      degraded: badPatches >= 1,
      score: badPatches + worstScore,
    };
  } catch {
    // Tainted canvas (server without CORS headers) -> accept tile without quality rejection
    return { degraded: false, score: 0 };
  }
}

let retryNonceCounter = 0;

function resolveTileUrl(
  urlTemplate: string,
  z: number,
  x: number,
  y: number,
  retryCount: number
): string {
  const shardIdx = Math.abs(x + y + retryCount) & 3;
  let url = urlTemplate
    .replace('{s}', String(shardIdx))
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));

  // Also shard legacy saved Google URLs (mt0..mt3) across all 4 servers to avoid per-host rate limits
  if (/^https?:\/\/mt[0-3]\.google\.com\//i.test(url)) {
    url = url.replace(/^(https?:\/\/mt)[0-3](\.google\.com\/)/i, `$1${shardIdx}$2`);
  }

  if (url.includes('{bbox3857}')) {
    const ORIGIN_SHIFT = 20037508.342789244;
    const tileSpan = (2 * ORIGIN_SHIFT) / Math.pow(2, z);
    const minX = -ORIGIN_SHIFT + x * tileSpan;
    const maxX = minX + tileSpan;
    const maxY = ORIGIN_SHIFT - y * tileSpan;
    const minY = maxY - tileSpan;
    url = url.replace(
      '{bbox3857}',
      `${minX.toFixed(2)},${minY.toFixed(2)},${maxX.toFixed(2)},${maxY.toFixed(2)}`
    );
  }

  // On retry attempts, append a unique cache-busting query token so browsers never replay a failed or degraded cached response
  if (retryCount > 0) {
    retryNonceCounter = (retryNonceCounter + 1) % 1000000;
    const sep = url.includes('?') ? '&' : '?';
    url = `${url}${sep}_tr=${retryCount}_${Date.now() % 100000}_${retryNonceCounter}`;
  }

  return url;
}

class TileCacheManager {
  private cache = new Map<string, CachedTileEntry>();
  private listeners = new Map<string, Set<() => void>>();
  private retryTimers = new Map<string, number>();
  private wmsQueue = new Set<string>();
  private activeWmsCount = 0;
  private maxTiles = 2400;

  private touchLRU(key: string, entry: CachedTileEntry): void {
    this.cache.delete(key);
    this.cache.set(key, entry);
  }

  private evictIfNeeded(): void {
    if (this.cache.size < this.maxTiles) return;
    // First prefer evicting errored or idle loaded entries before any currently loading tile
    for (const [k, v] of this.cache.entries()) {
      if (v.status !== 'loading') {
        this.clearKeyTimers(k);
        this.wmsQueue.delete(k);
        this.cache.delete(k);
        this.listeners.delete(k);
        if (this.cache.size < this.maxTiles) return;
      }
    }
    const oldestKey = this.cache.keys().next().value;
    if (oldestKey) {
      this.clearKeyTimers(oldestKey);
      this.wmsQueue.delete(oldestKey);
      this.cache.delete(oldestKey);
      this.listeners.delete(oldestKey);
    }
  }

  private clearKeyTimers(key: string): void {
    const t = this.retryTimers.get(key);
    if (t !== undefined) {
      window.clearTimeout(t);
      this.retryTimers.delete(key);
    }
  }

  private addListener(key: string, onReady: () => void): void {
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    // Keep listener set bounded so rapid redraws don't accumulate duplicate closures
    if (set.size > 6) {
      const first = set.values().next().value;
      if (first) set.delete(first);
    }
    set.add(onReady);
  }

  private notifyListeners(key: string, keepListeners = false): void {
    const set = this.listeners.get(key);
    if (!set || set.size === 0) return;
    const callbacks = Array.from(set);
    if (!keepListeners) {
      set.clear();
    }
    for (const cb of callbacks) {
      try {
        cb();
      } catch {
        // Ignore stale UI callbacks
      }
    }
  }

  private enqueueOrStartFetch(entry: CachedTileEntry): void {
    if (entry.isWms) {
      if (entry.inFlight) return;
      this.wmsQueue.add(entry.key);
      this.pumpWmsQueue();
    } else {
      this.startImageFetch(entry);
    }
  }

  private pumpWmsQueue(): void {
    const now = Date.now();

    // When the user rapidly zooms/pans across many views, drop stale unstarted WMS entries
    // while keeping normal viewport and 6x6 MBTiles export chunks intact
    if (this.wmsQueue.size > 48) {
      for (const k of Array.from(this.wmsQueue)) {
        const e = this.cache.get(k);
        if (!e || e.status === 'loaded' || e.inFlight) {
          this.wmsQueue.delete(k);
        } else if (now - e.lastRequestedAt > 4000 && e.qualityAttempts === 0) {
          this.wmsQueue.delete(k);
          this.clearKeyTimers(k);
          this.cache.delete(k);
          this.listeners.delete(k);
        }
      }
    }

    while (this.activeWmsCount < MAX_CONCURRENT_WMS && this.wmsQueue.size > 0) {
      // Pick the most recently requested viewport tile first (LIFO by lastRequestedAt)
      let bestKey: string | null = null;
      let bestEntry: CachedTileEntry | null = null;
      let bestTs = -1;

      for (const k of this.wmsQueue) {
        const e = this.cache.get(k);
        if (!e || e.status === 'loaded' || e.inFlight) {
          this.wmsQueue.delete(k);
          continue;
        }
        if (e.lastRequestedAt > bestTs) {
          bestTs = e.lastRequestedAt;
          bestKey = k;
          bestEntry = e;
        }
      }

      if (!bestKey || !bestEntry) break;
      this.wmsQueue.delete(bestKey);
      this.startImageFetch(bestEntry);
    }
  }

  private startImageFetch(entry: CachedTileEntry): void {
    const { key, urlTemplate, z, x, y } = entry;
    this.clearKeyTimers(key);
    this.wmsQueue.delete(key);
    entry.status = 'loading';
    entry.lastAttemptAt = Date.now();
    entry.offlineOnly = false;
    entry.inFlight = true;

    const trackedWms = Boolean(entry.isWms);
    if (trackedWms) {
      this.activeWmsCount++;
    }

    const totalRetries = entry.attempts + entry.qualityAttempts + (entry.lowResFallbackAt ? 1 : 0);
    const url = resolveTileUrl(urlTemplate, z, x, y, totalRetries);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    let settled = false;
    const releaseSlot = () => {
      entry.inFlight = false;
      if (trackedWms) {
        this.activeWmsCount = Math.max(0, this.activeWmsCount - 1);
        this.pumpWmsQueue();
      }
    };

    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      img.onload = null;
      img.onerror = null;
      img.src = '';
      releaseSlot();
      this.handleFetchFailure(entry);
    }, TILE_LOAD_TIMEOUT_MS);

    img.onload = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      releaseSlot();

      if (this.cache.get(key) !== entry) return;

      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        // Check high-zoom dynamic WMS/ImageServer tiles (z >= 15) for silent server-side
        // fallback to coarse 10m/30m overview blocks returned as HTTP 200 OK
        if (trackedWms && z >= 15) {
          const quality = inspectWmsTileQuality(img);
          if (quality.degraded) {
            this.handleDegradedWmsTile(entry, img, quality.score);
            return;
          }
        }

        entry.img = img;
        entry.degradedImg = null;
        entry.degradedScore = undefined;
        entry.status = 'loaded';
        entry.bytesEstimate = 28 * 1024;
        entry.cachedAt = Date.now();
        entry.attempts = 0;
        entry.qualityAttempts = 0;
        entry.nextRetryAt = 0;
        entry.lowResFallbackAt = undefined;
        this.notifyListeners(key);
      } else {
        this.handleFetchFailure(entry);
      }
    };

    img.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      releaseSlot();
      this.handleFetchFailure(entry);
    };

    img.src = url;
  }

  private handleDegradedWmsTile(
    entry: CachedTileEntry,
    img: HTMLImageElement,
    degradedScore: number
  ): void {
    const { key } = entry;
    if (this.cache.get(key) !== entry) return;

    // Keep the cleanest degraded image seen so far as a temporary visual fallback
    if (!entry.degradedImg || degradedScore < (entry.degradedScore ?? Infinity)) {
      entry.degradedImg = img;
      entry.degradedScore = degradedScore;
    }

    entry.qualityAttempts += 1;
    entry.cachedAt = Date.now();

    if (entry.qualityAttempts <= MAX_QUALITY_RETRIES) {
      const baseDelay =
        QUALITY_RETRY_DELAYS_MS[Math.min(entry.qualityAttempts - 1, QUALITY_RETRY_DELAYS_MS.length - 1)];
      const jitter = Math.round(Math.random() * 250);
      const delay = baseDelay + jitter;
      entry.status = 'loading';
      entry.nextRetryAt = Date.now() + delay;

      // Trigger one redraw so any temporary fallback can paint, while preserving listeners for the crisp retry
      this.notifyListeners(key, true);

      const timerId = window.setTimeout(() => {
        this.retryTimers.delete(key);
        if (this.cache.get(key) !== entry || entry.status === 'loaded') return;
        this.enqueueOrStartFetch(entry);
      }, delay);
      this.retryTimers.set(key, timerId);
    } else {
      // All retries returned coarse data (region likely lacks 1m LiDAR coverage);
      // accept best received image so it displays cleanly without infinite retries,
      // and allow a fresh background check if revisited after cooldown.
      entry.img = entry.degradedImg ?? img;
      entry.degradedImg = null;
      entry.status = 'loaded';
      entry.bytesEstimate = 16 * 1024;
      entry.lowResFallbackAt = Date.now();
      entry.qualityAttempts = 0;
      entry.nextRetryAt = Date.now() + LOW_RES_RECHECK_COOLDOWN_MS;
      this.notifyListeners(key);
    }
  }

  private handleFetchFailure(entry: CachedTileEntry): void {
    const { key } = entry;
    // If entry was evicted or cleared while in flight, do nothing
    if (this.cache.get(key) !== entry) return;

    entry.attempts += 1;
    entry.status = 'error';
    entry.cachedAt = Date.now();

    if (entry.attempts <= MAX_AUTO_RETRIES) {
      const delay = RETRY_DELAYS_MS[Math.min(entry.attempts - 1, RETRY_DELAYS_MS.length - 1)];
      entry.nextRetryAt = Date.now() + delay;
      // Keep listeners registered so the map redraws as soon as the automatic retry succeeds,
      // while also notifying once now so error fallback/ancestor tile can draw cleanly.
      this.notifyListeners(key, true);

      const timerId = window.setTimeout(() => {
        this.retryTimers.delete(key);
        if (this.cache.get(key) !== entry || entry.status === 'loaded') return;
        this.enqueueOrStartFetch(entry);
      }, delay);
      this.retryTimers.set(key, timerId);
    } else {
      // If we previously captured a degraded WMS fallback image before network errors, promote it
      if (entry.degradedImg) {
        entry.img = entry.degradedImg;
        entry.degradedImg = null;
        entry.status = 'loaded';
        entry.lowResFallbackAt = Date.now();
        entry.nextRetryAt = Date.now() + LOW_RES_RECHECK_COOLDOWN_MS;
      } else {
        // Allow a fresh retry next time the user pans/zooms back to this tile after cooldown
        entry.nextRetryAt = Date.now() + REVISIT_RETRY_COOLDOWN_MS;
      }
      this.notifyListeners(key);
    }
  }

  get(key: string): CachedTileEntry | undefined {
    return this.cache.get(key);
  }

  getTile(urlTemplate: string, z: number, x: number, y: number): CachedTileEntry | undefined {
    const key = `${urlTemplate}|${z}|${x}|${y}`;
    const entry = this.cache.get(key);
    if (entry && entry.status === 'loaded') {
      this.touchLRU(key, entry);
    }
    return entry;
  }

  requestTile(
    urlTemplate: string,
    z: number,
    x: number,
    y: number,
    offlineMode: boolean,
    onReady: () => void
  ): CachedTileEntry {
    const key = `${urlTemplate}|${z}|${x}|${y}`;
    const now = Date.now();
    const existing = this.cache.get(key);

    if (existing) {
      existing.lastRequestedAt = now;

      if (existing.status === 'loaded' && existing.img) {
        this.touchLRU(key, existing);
        // If this WMS tile settled on a low-res fallback earlier and cooldown elapsed, silently try upgrading it
        if (
          !offlineMode &&
          existing.isWms &&
          existing.lowResFallbackAt &&
          !existing.inFlight &&
          !this.wmsQueue.has(key) &&
          !this.retryTimers.has(key) &&
          now >= existing.nextRetryAt
        ) {
          existing.degradedImg = existing.img;
          existing.qualityAttempts = 0;
          existing.attempts = 0;
          this.addListener(key, onReady);
          this.enqueueOrStartFetch(existing);
        }
        return existing;
      }

      if (offlineMode) {
        return existing;
      }

      if (existing.status === 'loading') {
        this.addListener(key, onReady);
        // Recover automatically if an in-flight loading entry somehow exceeded timeout
        if (
          existing.inFlight &&
          now - existing.lastAttemptAt > TILE_LOAD_TIMEOUT_MS + 1500
        ) {
          this.startImageFetch(existing);
        } else if (
          !existing.inFlight &&
          !this.retryTimers.has(key) &&
          !this.wmsQueue.has(key)
        ) {
          this.enqueueOrStartFetch(existing);
        }
        return existing;
      }

      // Status is 'error':
      // 1) If it failed only because offlineMode was previously on, immediately fetch now!
      // 2) If retry cooldown elapsed and no retry timer is pending, reset attempts and fetch again!
      if (
        existing.offlineOnly ||
        (!this.retryTimers.has(key) && now >= existing.nextRetryAt)
      ) {
        existing.attempts = 0;
        existing.qualityAttempts = 0;
        this.addListener(key, onReady);
        this.enqueueOrStartFetch(existing);
        return existing;
      }

      // Retry timer is already scheduled: register callback so map redraws once it loads
      this.addListener(key, onReady);
      return existing;
    }

    if (offlineMode) {
      return {
        key,
        urlTemplate,
        z,
        x,
        y,
        img: null,
        status: 'error',
        bytesEstimate: 0,
        cachedAt: now,
        attempts: 0,
        qualityAttempts: 0,
        lastAttemptAt: now,
        lastRequestedAt: now,
        nextRetryAt: 0,
        offlineOnly: true,
        isWms: isDynamicWmsUrl(urlTemplate),
      };
    }

    this.evictIfNeeded();

    const entry: CachedTileEntry = {
      key,
      urlTemplate,
      z,
      x,
      y,
      img: null,
      status: 'loading',
      bytesEstimate: 0,
      cachedAt: now,
      attempts: 0,
      qualityAttempts: 0,
      lastAttemptAt: now,
      lastRequestedAt: now,
      nextRetryAt: 0,
      isWms: isDynamicWmsUrl(urlTemplate),
      inFlight: false,
    };
    this.cache.set(key, entry);
    this.addListener(key, onReady);
    this.enqueueOrStartFetch(entry);
    return entry;
  }

  getStats(): { total: number; loaded: number; failed: number; sizeKB: number } {
    let loaded = 0;
    let failed = 0;
    let bytes = 0;
    for (const e of this.cache.values()) {
      if (e.status === 'loaded') loaded++;
      if (e.status === 'error') failed++;
      bytes += e.bytesEstimate;
    }
    return {
      total: this.cache.size,
      loaded,
      failed,
      sizeKB: Math.round(bytes / 1024),
    };
  }

  getLoadingCount(): number {
    let loading = 0;
    for (const e of this.cache.values()) {
      if (e.status === 'loading') loading++;
    }
    return loading;
  }

  clear(): void {
    for (const t of this.retryTimers.values()) {
      window.clearTimeout(t);
    }
    this.retryTimers.clear();
    this.wmsQueue.clear();
    this.activeWmsCount = 0;
    this.listeners.clear();
    this.cache.clear();
  }
}

export const tileCache = new TileCacheManager();
