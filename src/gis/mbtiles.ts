/**
 * Genuine Single-File MBTiles 1.3 Builder (SQLite 3 via sql.js WebAssembly)
 * Produces a standard .mbtiles SQLite database with `metadata` and `tiles` tables
 * (TMS Y-axis row numbering) compatible with QGIS, Global Mapper, Gaia GPS, Avenza, and CalTopo.
 * Supports full MBTiles 1.3 zoom range (z0–z22) with uncapped tile pyramids via chunked preloading
 * and batched SQLite transactions.
 */
import type { BBox, CropPolygonMask, GISLayer, UnitsSystem } from './types';
import { lonLatToTilePixel, tilePixelToLonLat } from './crs';
import { lonLatToScreen, renderMapScene } from './mapRenderer';
import { getSqlJs } from './mbtilesStore';
import { tileCache } from './onlineCatalog';

/** Full Web Mercator / MBTiles 1.3 zoom bounds */
export const MBTILES_MIN_ZOOM = 0;
export const MBTILES_MAX_ZOOM = 22;

/** Soft advisory threshold (UI informs user about build time/memory, never blocks export) */
export const MBTILES_LARGE_EXPORT_ADVISORY_TILES = 10000;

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
  onProgress?: (done: number, total: number, currentZoom: number) => void;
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

/**
 * Preload underlying online/local tiles for a compact chunk of output tiles (e.g., 6×6)
 * so large multi-thousand-tile exports never flood the browser or evict cached tiles before encoding.
 */
async function preloadTileChunk(
  z: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  opts: Pick<ExportMBTilesOptions, 'layers' | 'crs' | 'units' | 'isDarkTheme' | 'offlineMode' | 'signal'>
): Promise<void> {
  checkAborted(opts.signal);
  const hasOnline =
    !opts.offlineMode &&
    opts.layers.some((l) => l.visible && (l.kind === 'xyz' || l.kind === 'wms' || l.kind === 'wmts'));
  const hasLocalMB = opts.layers.some((l) => l.visible && l.mbtiles);
  if (!hasOnline && !hasLocalMB) return;

  const cols = x1 - x0 + 1;
  const rows = y1 - y0 + 1;
  const centerPxX = ((x0 + x1 + 1) / 2) * 256;
  const centerPxY = ((y0 + y1 + 1) / 2) * 256;
  const chunkCenter = tilePixelToLonLat(centerPxX, centerPxY, z);

  const probe = document.createElement('canvas');
  probe.width = 16;
  probe.height = 16;
  const pCtx = probe.getContext('2d');
  if (!pCtx) return;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let pollTimer: number | null = null;
    let idleTimer: number | null = null;
    let maxTimer: number | null = null;

    const cleanup = () => {
      if (pollTimer !== null) window.clearInterval(pollTimer);
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      if (maxTimer !== null) window.clearTimeout(maxTimer);
      opts.signal?.removeEventListener('abort', onAbort);
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException('MBTiles export cancelled', 'AbortError'));
    };

    if (opts.signal?.aborted) {
      onAbort();
      return;
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    const bumpIdle = () => {
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      if (tileCache.getLoadingCount() === 0) {
        idleTimer = window.setTimeout(finish, 90);
      } else {
        idleTimer = window.setTimeout(finish, 480);
      }
    };

    renderMapScene(pCtx, {
      layers: opts.layers,
      vp: {
        center: chunkCenter,
        zoom: z,
        width: cols * 256,
        height: rows * 256,
      },
      crs: opts.crs,
      units: opts.units,
      isDarkTheme: opts.isDarkTheme,
      offlineMode: opts.offlineMode,
      showGraticule: false,
      showScaleBar: false,
      showNorthArrow: false,
      onTileLoaded: bumpIdle,
    });

    if (tileCache.getLoadingCount() === 0 && !hasLocalMB) {
      finish();
      return;
    }

    pollTimer = window.setInterval(() => {
      if (tileCache.getLoadingCount() === 0) {
        finish();
      }
    }, 120);

    idleTimer = window.setTimeout(() => {
      if (tileCache.getLoadingCount() === 0) finish();
    }, 450);

    // Allow generous time for retries on slow tile servers without hanging forever
    maxTimer = window.setTimeout(finish, 8500);
  });
}

/**
 * Build a genuine single-file binary SQLite 3 `.mbtiles` Blob following MBTiles Spec 1.3.
 * Supports uncapped multi-zoom tile pyramids using chunked tile preloading and batched transactions.
 */
export async function exportSingleMBTilesBlob(
  opts: ExportMBTilesOptions
): Promise<{ blob: Blob; tileCount: number; minZoom: number; maxZoom: number }> {
  checkAborted(opts.signal);
  const estimate = estimateMBTilesPyramid(opts.bbox, opts.minZoom, opts.maxZoom, opts.tileFormat);
  if (estimate.totalTiles === 0) {
    throw new Error('Selected extent produced 0 tiles.');
  }

  const SQL = await getSqlJs();
  const db = new SQL.Database();

  try {
    // Tune SQLite pragmas for minimal in-memory journal overhead on large tile archives
    db.run(`
      PRAGMA journal_mode = OFF;
      PRAGMA synchronous = OFF;
      PRAGMA page_size = 4096;
      CREATE TABLE metadata (name TEXT, value TEXT);
      CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB);
      CREATE UNIQUE INDEX name ON metadata (name);
      CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);
    `);

    const minZoom = estimate.levels[0].z;
    const maxZoom = estimate.levels[estimate.levels.length - 1].z;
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

    const metadataRows: Array<[string, string]> = [
      ['name', opts.projectName],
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
          ? `Exported from TopoPress GIS (cropped to ${opts.cropPolygon.label})`
          : 'Exported from TopoPress GIS',
      ],
      ...(activeAttributions ? [['attribution', activeAttributions] as [string, string]] : []),
    ];

    const insertMeta = db.prepare('INSERT INTO metadata (name, value) VALUES (?, ?)');
    for (const [k, v] of metadataRows) {
      insertMeta.run([k, v]);
    }
    insertMeta.free();

    const tileCanvas = document.createElement('canvas');
    tileCanvas.width = 256;
    tileCanvas.height = 256;
    const ctx = tileCanvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context for MBTiles rendering');
    }

    const insertTile = db.prepare(
      'INSERT OR REPLACE INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)'
    );

    const CHUNK_DIM = 6; // Preload 6×6 = 36 tiles per batch to keep tile cache hot & network smooth
    const COMMIT_BATCH = 250;

    let done = 0;
    let inTx = 0;
    db.run('BEGIN TRANSACTION;');

    try {
      for (const level of estimate.levels) {
        const worldTiles = Math.pow(2, level.z);

        for (let cy = level.yMin; cy <= level.yMax; cy += CHUNK_DIM) {
          const yEnd = Math.min(level.yMax, cy + CHUNK_DIM - 1);
          for (let cx = level.xMin; cx <= level.xMax; cx += CHUNK_DIM) {
            const xEnd = Math.min(level.xMax, cx + CHUNK_DIM - 1);
            checkAborted(opts.signal);

            await preloadTileChunk(level.z, cx, xEnd, cy, yEnd, opts);

            for (let y = cy; y <= yEnd; y++) {
              const tmsRow = worldTiles - 1 - y;
              for (let x = cx; x <= xEnd; x++) {
                checkAborted(opts.signal);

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
                inTx += 1;
                opts.onProgress?.(done, estimate.totalTiles, level.z);

                if (inTx >= COMMIT_BATCH) {
                  db.run('COMMIT; BEGIN TRANSACTION;');
                  inTx = 0;
                }

                if (done % 4 === 0) {
                  await new Promise((r) => window.setTimeout(r, 0));
                }
              }
            }
          }
        }
      }

      db.run('COMMIT;');
    } catch (err) {
      try {
        db.run('ROLLBACK;');
      } catch {
        // ignore if transaction already closed
      }
      insertTile.free();
      throw err;
    }

    insertTile.free();

    const sqliteBytes = db.export();
    // Wrap directly in an ArrayBuffer-backed view for Blob download
    const copy = new Uint8Array(sqliteBytes.byteLength);
    copy.set(sqliteBytes);
    const blob = new Blob([copy], { type: 'application/vnd.sqlite3' });

    return { blob, tileCount: done, minZoom, maxZoom };
  } finally {
    db.close();
  }
}
