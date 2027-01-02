/**
 * Genuine Single-File MBTiles 1.3 Builder (SQLite 3 via sql.js WebAssembly)
 * Produces standard .mbtiles SQLite databases with `metadata` and `tiles` tables
 * (TMS Y-axis row numbering) compatible with QGIS, Global Mapper, Gaia GPS, Avenza, and CalTopo.
 *
 * Key guarantees:
 * 1. Verified per-tile preloading: every underlying XYZ, ImageServer, WMS, and local MBTiles source
 *    tile required by each output chunk is strictly awaited, decoded, pinned against LRU eviction,
 *    and retried (including 3DEP blurry-tile self-healing) before any tile is rendered and packed.
 * 2. Native-zoom deduplication & adaptive chunking: over-zoomed output tiles share deduplicated
 *    source fetches; dynamic ImageServer/WMS layers (e.g. USGS Hillshade Multidirectional) use
 *    compact 4×4 chunks to prevent server saturation and keep progress responsive.
 * 3. Exact crop-polygon culling: tiles 100% outside the crop polygon are skipped completely.
 * 4. Non-throttled yielding (MessageChannel) avoids browser background-tab setTimeout stalls.
 * 5. Safe multi-part auto-splitting (~480 MB per part) protects multi-GB browser exports from
 *    32-bit sql.js WebAssembly memory ceilings.
 */
import type { BBox, CropPolygonMask, GISLayer, UnitsSystem } from './types';
import { lonLatToTilePixel, tilePixelToLonLat } from './crs';
import { lonLatToScreen, renderMapScene } from './mapRenderer';
import { getSqlJs, preloadLocalMBTile } from './mbtilesStore';
import { getLayerTileSources, tileCache, type ResolvedLayerTileSource } from './onlineCatalog';
import { pointInCropMask } from './polygonCrop';

/** Full Web Mercator / MBTiles 1.3 zoom bounds */
export const MBTILES_MIN_ZOOM = 0;
export const MBTILES_MAX_ZOOM = 22;

/** Soft advisory threshold (UI informs user about build time/memory, never blocks export) */
export const MBTILES_LARGE_EXPORT_ADVISORY_TILES = 10000;

/**
 * Safe per-file SQLite byte budget (~480 MB) so 32-bit sql.js WASM (`db.export()`)
 * never runs out of browser heap memory on multi-gigabyte pyramids.
 */
export const MBTILES_SAFE_PART_BYTES = 480 * 1024 * 1024;

/** Threshold above which auto-splitting into safe ~480 MB .mbtiles parts is recommended */
export const MBTILES_AUTO_SPLIT_RECOMMENDED_BYTES = 750 * 1024 * 1024;

export type MBTilesTileFormat = 'png' | 'jpg';

export interface MBTilesZoomRange {
  z: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  count: number;
}

export interface MBTilesEstimate {
  levels: MBTilesZoomRange[];
  totalTiles: number;
  estimatedBytes: number;
}

export interface MBTilesExportProgress {
  done: number;
  total: number;
  z: number;
  stage: string;
  loadedSourceTiles: number;
  retriedSourceTiles: number;
  failedSourceTiles: number;
  bytesWritten: number;
  tilesPerSec: number;
  etaSec: number | null;
  partIndex: number;
  skippedOutsideCrop: number;
}

export interface MBTilesPartResult {
  partIndex: number;
  blob: Blob;
  tileCount: number;
  minZoom: number;
  maxZoom: number;
}

export interface ExportMBTilesOptions {
  projectName: string;
  bbox: BBox;
  minZoom: number;
  maxZoom: number;
  tileFormat: MBTilesTileFormat;
  layers: GISLayer[];
  crs: string;
  units: UnitsSystem;
  isDarkTheme: boolean;
  offlineMode: boolean;
  cropPolygon?: CropPolygonMask | null;
  signal?: AbortSignal;
  /** Optional byte budget per `.mbtiles` part (enables automatic multi-part splitting for multi-GB exports) */
  maxPartBytes?: number;
  /** Called as each completed part finishes when multi-part splitting is active */
  onPartReady?: (part: MBTilesPartResult) => void | Promise<void>;
  onProgress?: (progress: MBTilesExportProgress) => void;
}

export interface ExportMBTilesResult {
  /** Final (or sole) `.mbtiles` Blob. When `onPartReady` is supplied, all parts are emitted via callback too. */
  blob: Blob;
  tileCount: number;
  minZoom: number;
  maxZoom: number;
  partCount: number;
  totalBytes: number;
  loadedSourceTiles: number;
  retriedSourceTiles: number;
  failedSourceTiles: number;
  skippedOutsideCrop: number;
}

/** Estimate average bytes per tile for progress/file-size readout */
export function estimateMBTilesSizeBytes(totalTiles: number, tileFormat: MBTilesTileFormat): number {
  const avgBytesPerTile = tileFormat === 'jpg' ? 18 * 1024 : 52 * 1024;
  return totalTiles * avgBytesPerTile + 16 * 1024;
}

/** Compute exact XYZ tile bounds and total tile count for a geographic BBox across [minZoom..maxZoom] */
export function estimateMBTilesPyramid(
  bbox: BBox,
  minZoom: number,
  maxZoom: number,
  tileFormat: MBTilesTileFormat = 'jpg'
): MBTilesEstimate {
  const zMin = Math.max(MBTILES_MIN_ZOOM, Math.min(MBTILES_MAX_ZOOM, Math.round(minZoom)));
  const zMax = Math.max(zMin, Math.min(MBTILES_MAX_ZOOM, Math.round(maxZoom)));
  const clampedMinLat = Math.max(-85.0511, Math.min(85.0511, bbox.minLat));
  const clampedMaxLat = Math.max(-85.0511, Math.min(85.0511, bbox.maxLat));

  const levels: MBTilesZoomRange[] = [];
  let totalTiles = 0;

  for (let z = zMin; z <= zMax; z++) {
    const worldTiles = Math.pow(2, z);
    const nw = lonLatToTilePixel(bbox.minLon, clampedMaxLat, z);
    const se = lonLatToTilePixel(bbox.maxLon, clampedMinLat, z);

    const xMin = Math.max(0, Math.min(worldTiles - 1, Math.floor(nw.x / 256)));
    const xMax = Math.max(xMin, Math.min(worldTiles - 1, Math.floor((se.x - 1e-6) / 256)));
    const yMin = Math.max(0, Math.min(worldTiles - 1, Math.floor(nw.y / 256)));
    const yMax = Math.max(yMin, Math.min(worldTiles - 1, Math.floor((se.y - 1e-6) / 256)));

    const count = (xMax - xMin + 1) * (yMax - yMin + 1);
    levels.push({ z, xMin, xMax, yMin, yMax, count });
    totalTiles += count;
  }

  return {
    levels,
    totalTiles,
    estimatedBytes: estimateMBTilesSizeBytes(totalTiles, tileFormat),
  };
}

/**
 * Inspect visible online/local basemap layers to report the highest native tile zoom available.
 * Used to advise users when exporting above their basemap's native resolution (over-zooming).
 */
export function getActiveBasemapMaxNativeZoom(
  layers: GISLayer[]
): { maxNativeZoom: number; layerName: string } | null {
  let bestZoom = -1;
  let bestName = '';

  for (const layer of layers) {
    if (!layer.visible) continue;
    if (layer.kind === 'xyz' || layer.kind === 'wms' || layer.kind === 'wmts') {
      const sources = getLayerTileSources(layer);
      for (const src of sources) {
        if (src.isOverlay) continue;
        if (src.maxNativeZoom > bestZoom) {
          bestZoom = src.maxNativeZoom;
          bestName = layer.name;
        }
      }
    } else if (layer.kind === 'raster' && layer.mbtiles) {
      if (layer.mbtiles.maxZoom > bestZoom) {
        bestZoom = layer.mbtiles.maxZoom;
        bestName = layer.name;
      }
    }
  }

  return bestZoom >= 0 ? { maxNativeZoom: bestZoom, layerName: bestName } : null;
}

function canvasToBytes(canvas: HTMLCanvasElement, tileFormat: MBTilesTileFormat): Promise<Uint8Array> {
  const mime = tileFormat === 'jpg' ? 'image/jpeg' : 'image/png';
  const quality = tileFormat === 'jpg' ? 0.88 : undefined;
  return new Promise<Uint8Array>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode raster tile image'));
          return;
        }
        blob
          .arrayBuffer()
          .then((buf) => resolve(new Uint8Array(buf)))
          .catch(reject);
      },
      mime,
      quality
    );
  });
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('MBTiles export cancelled', 'AbortError');
  }
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('MBTiles export cancelled', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('MBTiles export cancelled', 'AbortError'));
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Fast non-throttled yield using MessageChannel (avoids Chrome's 4ms foreground /
 * 1,000ms background-tab setTimeout clamping that stretches large exports to hours).
 */
let sharedYieldChannel: MessageChannel | null = null;
function yieldFast(): Promise<void> {
  if (typeof MessageChannel !== 'undefined') {
    if (!sharedYieldChannel) {
      sharedYieldChannel = new MessageChannel();
    }
    const ch = sharedYieldChannel;
    return new Promise((resolve) => {
      ch.port1.onmessage = () => resolve();
      ch.port2.postMessage(null);
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Liang-Barsky exact line-segment vs axis-aligned box intersection test */
function segmentIntersectsBox(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - minX, maxX - x1, y1 - minY, maxY - y1];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

/** Exact test for whether XYZ tile (z, x, y) overlaps the active crop polygon */
export function tileIntersectsCropPolygon(
  z: number,
  x: number,
  y: number,
  cropMask: CropPolygonMask
): boolean {
  const [minLon, maxLat] = tilePixelToLonLat(x * 256, y * 256, z);
  const [maxLon, minLat] = tilePixelToLonLat((x + 1) * 256, (y + 1) * 256, z);
  const cb = cropMask.bbox;
  if (maxLon < cb.minLon || minLon > cb.maxLon || maxLat < cb.minLat || minLat > cb.maxLat) {
    return false;
  }

  // 1. Check tile corners + center inside polygon
  const midLon = (minLon + maxLon) * 0.5;
  const midLat = (minLat + maxLat) * 0.5;
  if (
    pointInCropMask(midLon, midLat, cropMask) ||
    pointInCropMask(minLon, minLat, cropMask) ||
    pointInCropMask(maxLon, minLat, cropMask) ||
    pointInCropMask(minLon, maxLat, cropMask) ||
    pointInCropMask(maxLon, maxLat, cropMask)
  ) {
    return true;
  }

  // 2. Check if any polygon vertex falls inside tile OR any ring edge crosses tile
  for (const poly of cropMask.polygons) {
    for (const ring of poly) {
      const len = ring.length;
      if (len < 3) continue;
      for (let i = 0; i < len; i++) {
        const a = ring[i];
        if (a[0] >= minLon && a[0] <= maxLon && a[1] >= minLat && a[1] <= maxLat) {
          return true;
        }
        const b = ring[(i + 1) % len];
        if (segmentIntersectsBox(a[0], a[1], b[0], b[1], minLon, minLat, maxLon, maxLat)) {
          return true;
        }
      }
    }
  }
  return false;
}

interface SourceTileTask {
  key: string;
  urlTemplate: string;
  z: number;
  x: number;
  y: number;
  isWms: boolean;
}

interface LocalMBTileTask {
  archiveId: string;
  z: number;
  x: number;
  y: number;
}

interface ResolvedOnlineLayerEntry {
  layer: GISLayer;
  sources: ResolvedLayerTileSource[];
}

/**
 * Strictly preload, verify, decode, and pin EVERY underlying online & local source tile
 * required to render `activeTiles` at output zoom `outputZoom`.
 *
 * Unlike timeout-based preloading, this function NEVER bails out early while tiles are in flight
 * or retrying (including 3DEP ImageServer blurry-tile quality self-healing retries).
 */
async function preloadChunkTilesVerified(
  outputZoom: number,
  activeTiles: Array<{ x: number; y: number }>,
  onlineLayers: ResolvedOnlineLayerEntry[],
  localMbtilesLayers: GISLayer[],
  offlineMode: boolean,
  signal?: AbortSignal,
  onSubProgress?: (loadedInChunk: number, totalInChunk: number, retriedNow: number) => void
): Promise<{
  loadedCount: number;
  retriedCount: number;
  failedCount: number;
  pinnedKeys: Set<string>;
}> {
  checkAborted(signal);
  if (activeTiles.length === 0) {
    return { loadedCount: 0, retriedCount: 0, failedCount: 0, pinnedKeys: new Set() };
  }

  const uniqueOnlineTasks = new Map<string, SourceTileTask>();
  const uniqueLocalTasks = new Map<string, LocalMBTileTask>();

  if (!offlineMode) {
    for (const { layer, sources } of onlineLayers) {
      const layerCrop = layer.cropMask && !layer.cropInvert ? layer.cropMask : null;
      for (const src of sources) {
        const srcZ = Math.max(0, Math.min(src.maxNativeZoom, Math.round(outputZoom)));
        const shift = outputZoom - srcZ;
        const factor = Math.pow(2, shift);
        const worldTiles = Math.pow(2, srcZ);

        // Compute optional layer-crop tile bounds at srcZ (matching mapRenderer.ts)
        let cropMinTx = 0;
        let cropMaxTx = worldTiles - 1;
        let cropMinTy = 0;
        let cropMaxTy = worldTiles - 1;
        if (layerCrop) {
          const cb = layerCrop.bbox;
          const cMinLat = Math.max(-85.05, Math.min(85.05, cb.minLat));
          const cMaxLat = Math.max(-85.05, Math.min(85.05, cb.maxLat));
          const nw = lonLatToTilePixel(cb.minLon, cMaxLat, srcZ);
          const se = lonLatToTilePixel(cb.maxLon, cMinLat, srcZ);
          cropMinTx = Math.floor(nw.x / 256);
          cropMaxTx = Math.floor(se.x / 256);
          cropMinTy = Math.floor(nw.y / 256);
          cropMaxTy = Math.floor(se.y / 256);
        }

        for (const t of activeTiles) {
          const sx = Math.floor(t.x / factor);
          const sy = Math.floor(t.y / factor);
          if (sy < 0 || sy >= worldTiles) continue;
          if (layerCrop && (sx < cropMinTx || sx > cropMaxTx || sy < cropMinTy || sy > cropMaxTy)) {
            continue;
          }
          const wrappedX = ((sx % worldTiles) + worldTiles) % worldTiles;
          const key = `${src.urlTemplate}|${srcZ}|${wrappedX}|${sy}`;
          if (!uniqueOnlineTasks.has(key)) {
            uniqueOnlineTasks.set(key, {
              key,
              urlTemplate: src.urlTemplate,
              z: srcZ,
              x: wrappedX,
              y: sy,
              isWms: src.isWms,
            });
          }
        }
      }
    }
  }

  for (const layer of localMbtilesLayers) {
    const mb = layer.mbtiles;
    if (!mb) continue;
    const srcZ = Math.max(mb.minZoom, Math.min(mb.maxZoom, Math.round(outputZoom)));
    const factor = Math.pow(2, outputZoom - srcZ);
    const worldTiles = Math.pow(2, srcZ);
    for (const t of activeTiles) {
      const sx = Math.max(0, Math.min(worldTiles - 1, Math.floor(t.x / factor)));
      const sy = Math.max(0, Math.min(worldTiles - 1, Math.floor(t.y / factor)));
      const key = `${mb.archiveId}|${srcZ}|${sx}|${sy}`;
      if (!uniqueLocalTasks.has(key)) {
        uniqueLocalTasks.set(key, { archiveId: mb.archiveId, z: srcZ, x: sx, y: sy });
      }
    }
  }

  // Pin every source tile needed by this chunk BEFORE fetching so LRU never evicts them mid-chunk
  const pinnedKeys = new Set<string>(uniqueOnlineTasks.keys());
  tileCache.setPinnedKeys(pinnedKeys);

  // 1. Preload any imported local MBTiles tiles (fast SQLite + Image decode)
  if (uniqueLocalTasks.size > 0) {
    await Promise.all(
      Array.from(uniqueLocalTasks.values()).map((lt) =>
        preloadLocalMBTile(lt.archiveId, lt.z, lt.x, lt.y)
      )
    );
  }

  const allTasks = Array.from(uniqueOnlineTasks.values());
  if (allTasks.length === 0) {
    return { loadedCount: 0, retriedCount: 0, failedCount: 0, pinnedKeys };
  }

  // Separate fast static XYZ tasks from dynamic WMS / ImageServer tasks (e.g. USGS Hillshade Multidirectional)
  const xyzTasks = allTasks.filter((t) => !t.isWms);
  const wmsTasks = allTasks.filter((t) => t.isWms);

  let loadedCount = 0;
  let retriedCount = 0;
  const failedTasks: SourceTileTask[] = [];
  const totalInChunk = allTasks.length;

  const runPool = async (
    tasks: SourceTileTask[],
    concurrency: number,
    retryLowResFallback: boolean
  ): Promise<SourceTileTask[]> => {
    const failed: SourceTileTask[] = [];
    if (tasks.length === 0) return failed;
    let cursor = 0;
    const workerCount = Math.min(concurrency, tasks.length);

    const worker = async () => {
      while (cursor < tasks.length) {
        checkAborted(signal);
        const task = tasks[cursor++];
        const res = await tileCache.fetchTileVerified(task.urlTemplate, task.z, task.x, task.y, {
          signal,
          forceRetryIfFailed: true,
          retryLowResFallback,
        });
        if (res.retried) {
          retriedCount += 1;
        }
        if (res.status === 'loaded') {
          loadedCount += 1;
        } else {
          failed.push(task);
        }
        onSubProgress?.(loadedCount, totalInChunk, retriedCount);
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return failed;
  };

  // Run fast XYZ pool (12 concurrent) & dynamic ImageServer/WMS pool (6 concurrent) in parallel
  const [xyzFailed, wmsFailed] = await Promise.all([
    runPool(xyzTasks, 12, false),
    runPool(wmsTasks, 6, true),
  ]);
  failedTasks.push(...xyzFailed, ...wmsFailed);

  // Up to 2 chunk-level retry passes with backoff for transient rate limits (HTTP 429/503)
  let remainingFailed = failedTasks;
  const retryDelays = [1800, 3800];
  for (let pass = 0; pass < retryDelays.length && remainingFailed.length > 0; pass++) {
    checkAborted(signal);
    await sleepAbortable(retryDelays[pass], signal);
    retriedCount += remainingFailed.length;
    remainingFailed = await runPool(remainingFailed, 3, false);
  }

  // If any tile permanently failed (e.g., server 404 at max zoom), verify its parent zoom tile (z-1)
  // so renderMapScene has a crisp verified ancestor instead of a blank tile
  if (remainingFailed.length > 0) {
    const parentMap = new Map<string, SourceTileTask>();
    for (const f of remainingFailed) {
      if (f.z <= 0) continue;
      const pz = f.z - 1;
      const px = Math.floor(f.x / 2);
      const py = Math.floor(f.y / 2);
      const pKey = `${f.urlTemplate}|${pz}|${px}|${py}`;
      if (!parentMap.has(pKey)) {
        pinnedKeys.add(pKey);
        parentMap.set(pKey, {
          key: pKey,
          urlTemplate: f.urlTemplate,
          z: pz,
          x: px,
          y: py,
          isWms: f.isWms,
        });
      }
    }
    tileCache.setPinnedKeys(pinnedKeys);
    if (parentMap.size > 0) {
      await runPool(Array.from(parentMap.values()), 4, false);
    }
  }

  return {
    loadedCount,
    retriedCount,
    failedCount: remainingFailed.length,
    pinnedKeys,
  };
}

function createMBTilesDatabase(
  SQL: Awaited<ReturnType<typeof getSqlJs>>,
  opts: ExportMBTilesOptions,
  minZoom: number,
  maxZoom: number,
  partIndex: number,
  isMultiPart: boolean
) {
  const db = new SQL.Database();
  db.run(`
    PRAGMA journal_mode = OFF;
    PRAGMA synchronous = OFF;
    PRAGMA page_size = 4096;
    CREATE TABLE metadata (name TEXT, value TEXT);
    CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB);
    CREATE UNIQUE INDEX name ON metadata (name);
    CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);
  `);

  const centerLon = (opts.bbox.minLon + opts.bbox.maxLon) / 2;
  const centerLat = (opts.bbox.minLat + opts.bbox.maxLat) / 2;
  const defaultZoom = Math.round((minZoom + maxZoom) / 2);

  const activeAttributions = Array.from(
    new Set(
      opts.layers
        .filter((l) => l.visible && l.attribution)
        .map((l) => l.attribution as string)
    )
  ).join(' | ');

  const partSuffix = isMultiPart ? ` (Part ${partIndex})` : '';
  const metadataRows: Array<[string, string]> = [
    ['name', `${opts.projectName}${partSuffix}`],
    ['format', opts.tileFormat],
    [
      'bounds',
      `${opts.bbox.minLon.toFixed(6)},${opts.bbox.minLat.toFixed(6)},${opts.bbox.maxLon.toFixed(6)},${opts.bbox.maxLat.toFixed(6)}`,
    ],
    ['center', `${centerLon.toFixed(6)},${centerLat.toFixed(6)},${defaultZoom}`],
    ['minzoom', String(minZoom)],
    ['maxzoom', String(maxZoom)],
    ['type', 'baselayer'],
    ['version', '1.3'],
    ['scheme', 'tms'],
    [
      'description',
      opts.cropPolygon
        ? `Exported from TopoPress GIS (cropped to ${opts.cropPolygon.label})${partSuffix}`
        : `Exported from TopoPress GIS${partSuffix}`,
    ],
    ...(activeAttributions ? [['attribution', activeAttributions] as [string, string]] : []),
  ];

  const insertMeta = db.prepare('INSERT INTO metadata (name, value) VALUES (?, ?)');
  for (const [k, v] of metadataRows) {
    insertMeta.run([k, v]);
  }
  insertMeta.free();

  return db;
}

/**
 * Build genuine SQLite 3 `.mbtiles` Blob(s) following MBTiles Spec 1.3.
 * Strictly verifies, decodes, and pins every underlying source tile before rendering & packing,
 * and supports safe ~480 MB auto-splitting for multi-GB pyramids.
 */
export async function exportSingleMBTilesBlob(
  opts: ExportMBTilesOptions
): Promise<ExportMBTilesResult> {
  checkAborted(opts.signal);
  const estimate = estimateMBTilesPyramid(opts.bbox, opts.minZoom, opts.maxZoom, opts.tileFormat);
  if (estimate.totalTiles === 0) {
    throw new Error('Selected extent produced 0 tiles.');
  }

  const SQL = await getSqlJs();
  const minZoom = estimate.levels[0].z;
  const maxZoom = estimate.levels[estimate.levels.length - 1].z;

  // Pre-resolve online & local MBTiles tile sources once
  const onlineLayers: ResolvedOnlineLayerEntry[] = [];
  let hasDynamicWmsOrImageServer = false;
  for (const layer of opts.layers) {
    if (!layer.visible) continue;
    const sources = getLayerTileSources(layer);
    if (sources.length > 0) {
      if (sources.some((s) => s.isWms)) {
        hasDynamicWmsOrImageServer = true;
      }
      onlineLayers.push({ layer, sources });
    }
  }
  const localMbtilesLayers = opts.layers.filter((l) => l.visible && l.kind === 'raster' && Boolean(l.mbtiles));

  // Use compact 4×4 chunks when dynamic ImageServer/WMS layers (like USGS Hillshade Multidirectional)
  // are active so every chunk finishes swiftly & crisply without saturating the server.
  const CHUNK_DIM = hasDynamicWmsOrImageServer ? 4 : 6;
  const COMMIT_BATCH = 250;
  const maxPartBytes = opts.maxPartBytes && opts.maxPartBytes > 0 ? opts.maxPartBytes : Infinity;
  const isMultiPartEnabled = Number.isFinite(maxPartBytes);

  const tileCanvas = document.createElement('canvas');
  tileCanvas.width = 256;
  tileCanvas.height = 256;
  const ctx = tileCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for MBTiles rendering');
  }

  let partIndex = 1;
  let db = createMBTilesDatabase(SQL, opts, minZoom, maxZoom, partIndex, isMultiPartEnabled);
  let insertTile = db.prepare(
    'INSERT OR REPLACE INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)'
  );
  let partBytes = 0;
  let partTiles = 0;
  let partMinZ = maxZoom;
  let partMaxZ = minZoom;
  let inTx = 0;

  let done = 0;
  let packedCount = 0;
  let skippedOutsideCrop = 0;
  let totalBytesWritten = 0;
  let totalLoadedSourceTiles = 0;
  let totalRetriedSourceTiles = 0;
  let totalFailedSourceTiles = 0;
  let emittedParts = 0;
  let lastBlob: Blob | null = null;

  const startMs = performance.now();
  let lastYieldMs = startMs;
  let lastProgressMs = 0;

  const emitProgress = (z: number, stage: string, force = false) => {
    const now = performance.now();
    if (!force && now - lastProgressMs < 90) return;
    lastProgressMs = now;
    const elapsedSec = Math.max(0.05, (now - startMs) / 1000);
    const tilesPerSec = done / elapsedSec;
    const remaining = Math.max(0, estimate.totalTiles - done);
    const etaSec = done >= 8 && tilesPerSec > 0.05 ? remaining / tilesPerSec : null;
    opts.onProgress?.({
      done,
      total: estimate.totalTiles,
      z,
      stage,
      loadedSourceTiles: totalLoadedSourceTiles,
      retriedSourceTiles: totalRetriedSourceTiles,
      failedSourceTiles: totalFailedSourceTiles,
      bytesWritten: totalBytesWritten,
      tilesPerSec,
      etaSec,
      partIndex,
      skippedOutsideCrop,
    });
  };

  const finalizeCurrentPart = async (openNextPart: boolean): Promise<Blob> => {
    db.run('COMMIT;');
    inTx = 0;
    insertTile.free();

    // Update part's actual min/max zoom metadata if split across parts
    if (isMultiPartEnabled && partTiles > 0) {
      const upd = db.prepare('INSERT OR REPLACE INTO metadata (name, value) VALUES (?, ?)');
      upd.run(['minzoom', String(partMinZ)]);
      upd.run(['maxzoom', String(partMaxZ)]);
      upd.free();
    }

    const sqliteBytes = db.export();
    const copy = new Uint8Array(sqliteBytes.byteLength);
    copy.set(sqliteBytes);
    const blob = new Blob([copy], { type: 'application/vnd.sqlite3' });
    lastBlob = blob;
    emittedParts += 1;

    // Immediately close SQLite WASM heap before downloading or opening the next part
    db.close();

    if (opts.onPartReady) {
      await opts.onPartReady({
        partIndex,
        blob,
        tileCount: partTiles,
        minZoom: partTiles > 0 ? partMinZ : minZoom,
        maxZoom: partTiles > 0 ? partMaxZ : maxZoom,
      });
    }

    if (openNextPart) {
      partIndex += 1;
      db = createMBTilesDatabase(SQL, opts, minZoom, maxZoom, partIndex, true);
      insertTile = db.prepare(
        'INSERT OR REPLACE INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)'
      );
      db.run('BEGIN TRANSACTION;');
      partBytes = 0;
      partTiles = 0;
      partMinZ = maxZoom;
      partMaxZ = minZoom;
      inTx = 0;
    }

    return blob;
  };

  tileCache.setExportMode(true);
  db.run('BEGIN TRANSACTION;');

  try {
    for (const level of estimate.levels) {
      const worldTiles = Math.pow(2, level.z);

      for (let cy = level.yMin; cy <= level.yMax; cy += CHUNK_DIM) {
        const yEnd = Math.min(level.yMax, cy + CHUNK_DIM - 1);
        for (let cx = level.xMin; cx <= level.xMax; cx += CHUNK_DIM) {
          const xEnd = Math.min(level.xMax, cx + CHUNK_DIM - 1);
          checkAborted(opts.signal);

          // Collect only output tiles that actually intersect the active crop polygon
          const activeChunkTiles: Array<{ x: number; y: number }> = [];
          for (let y = cy; y <= yEnd; y++) {
            for (let x = cx; x <= xEnd; x++) {
              if (opts.cropPolygon && !tileIntersectsCropPolygon(level.z, x, y, opts.cropPolygon)) {
                skippedOutsideCrop += 1;
                done += 1;
              } else {
                activeChunkTiles.push({ x, y });
              }
            }
          }

          if (activeChunkTiles.length === 0) {
            emitProgress(level.z, `Skipping exterior tiles (z${level.z})`);
            continue;
          }

          emitProgress(
            level.z,
            hasDynamicWmsOrImageServer
              ? `Loading & verifying 3DEP / map tiles (z${level.z})...`
              : `Loading & verifying tiles (z${level.z})...`,
            true
          );

          // Strictly await, verify, decode, and pin EVERY source tile required for this chunk
          const preloadStats = await preloadChunkTilesVerified(
            level.z,
            activeChunkTiles,
            onlineLayers,
            localMbtilesLayers,
            opts.offlineMode,
            opts.signal,
            (chunkLoaded, chunkTotal) => {
              emitProgress(
                level.z,
                `Verifying source tiles z${level.z} (${chunkLoaded}/${chunkTotal})...`
              );
            }
          );

          totalLoadedSourceTiles += preloadStats.loadedCount;
          totalRetriedSourceTiles += preloadStats.retriedCount;
          totalFailedSourceTiles += preloadStats.failedCount;

          emitProgress(level.z, `Packing verified tiles (z${level.z})...`, true);

          for (const { x, y } of activeChunkTiles) {
            checkAborted(opts.signal);

            const tmsRow = worldTiles - 1 - y;
            const tileCenter = tilePixelToLonLat((x + 0.5) * 256, (y + 0.5) * 256, level.z);
            const tileVp = { center: tileCenter, zoom: level.z, width: 256, height: 256 };
            ctx.clearRect(0, 0, 256, 256);

            if (opts.cropPolygon) {
              if (opts.tileFormat === 'jpg') {
                ctx.fillStyle = opts.isDarkTheme ? '#0f172a' : '#ffffff';
                ctx.fillRect(0, 0, 256, 256);
              }
              ctx.save();
              ctx.beginPath();
              for (const poly of opts.cropPolygon.polygons) {
                for (const ring of poly) {
                  if (ring.length < 3) continue;
                  ring.forEach((pt, idx) => {
                    const [sx, sy] = lonLatToScreen(pt, tileVp);
                    if (idx === 0) ctx.moveTo(sx, sy);
                    else ctx.lineTo(sx, sy);
                  });
                  ctx.closePath();
                }
              }
              ctx.clip('evenodd');
              renderMapScene(ctx, {
                layers: opts.layers,
                vp: tileVp,
                crs: opts.crs,
                units: opts.units,
                isDarkTheme: opts.isDarkTheme,
                offlineMode: opts.offlineMode,
                showGraticule: false,
                showScaleBar: false,
                showNorthArrow: false,
              });
              ctx.restore();
            } else {
              renderMapScene(ctx, {
                layers: opts.layers,
                vp: tileVp,
                crs: opts.crs,
                units: opts.units,
                isDarkTheme: opts.isDarkTheme,
                offlineMode: opts.offlineMode,
                showGraticule: false,
                showScaleBar: false,
                showNorthArrow: false,
              });
            }

            const tileBytes = await canvasToBytes(tileCanvas, opts.tileFormat);
            insertTile.run([level.z, x, tmsRow, tileBytes]);

            done += 1;
            packedCount += 1;
            partTiles += 1;
            inTx += 1;
            partBytes += tileBytes.byteLength + 64;
            totalBytesWritten += tileBytes.byteLength;
            if (level.z < partMinZ) partMinZ = level.z;
            if (level.z > partMaxZ) partMaxZ = level.z;

            if (inTx >= COMMIT_BATCH) {
              db.run('COMMIT; BEGIN TRANSACTION;');
              inTx = 0;
            }

            // Auto-split into a fresh SQLite part before approaching 32-bit WASM heap ceiling
            if (isMultiPartEnabled && partBytes >= maxPartBytes && done < estimate.totalTiles) {
              emitProgress(level.z, `Saving Part ${partIndex} (.mbtiles)...`, true);
              await finalizeCurrentPart(true);
            }

            emitProgress(level.z, `Packing verified tiles (z${level.z})...`);

            // Yield smoothly every >= 32 ms via MessageChannel (never clamped by background-tab timers)
            const now = performance.now();
            if (now - lastYieldMs >= 32) {
              lastYieldMs = now;
              await yieldFast();
            }
          }

          // Unpin completed chunk keys so cache stays fresh for the next chunk
          tileCache.setPinnedKeys(null);
        }
      }
    }

    emitProgress(maxZoom, `Finalizing SQLite .mbtiles${emittedParts > 0 ? ` (Part ${partIndex})` : ''}...`, true);
    const finalBlob = await finalizeCurrentPart(false);

    return {
      blob: lastBlob ?? finalBlob,
      tileCount: packedCount,
      minZoom,
      maxZoom,
      partCount: emittedParts,
      totalBytes: totalBytesWritten,
      loadedSourceTiles: totalLoadedSourceTiles,
      retriedSourceTiles: totalRetriedSourceTiles,
      failedSourceTiles: totalFailedSourceTiles,
      skippedOutsideCrop,
    };
  } catch (err) {
    try {
      db.run('ROLLBACK;');
    } catch {
      // ignore if transaction already closed
    }
    try {
      insertTile.free();
    } catch {
      // ignore if already freed
    }
    try {
      db.close();
    } catch {
      // ignore if already closed
    }
    throw err;
  } finally {
    tileCache.setPinnedKeys(null);
    tileCache.setExportMode(false);
  }
}
