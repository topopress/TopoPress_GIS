/**
 * Genuine Single-File MBTiles 1.3 Builder (SQLite 3 via sql.js WebAssembly)
 * Produces a standard .mbtiles SQLite database with `metadata` and `tiles` tables
 * (TMS Y-axis row numbering) compatible with QGIS, Global Mapper, Gaia GPS, Avenza, and CalTopo.
 */
import initSqlJs, { type SqlJsStatic } from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import type { BBox, CropPolygonMask, GISLayer, UnitsSystem } from './types';
import { lonLatToTilePixel, tilePixelToLonLat } from './crs';
import { lonLatToScreen, renderMapScene } from './mapRenderer';

export const MAX_MBTILES_TILES = 600;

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
  exceedsLimit: boolean;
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
  onProgress?: (done: number, total: number, currentZoom: number) => void;
}

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    const loader =
      typeof initSqlJs === 'function'
        ? initSqlJs
        : (initSqlJs as unknown as { default: typeof initSqlJs }).default;
    sqlJsPromise = loader({
      locateFile: () => sqlWasmUrl,
    });
  }
  return sqlJsPromise;
}

/** Compute exact XYZ tile bounds and total tile count for a geographic BBox across [minZoom..maxZoom] */
export function estimateMBTilesPyramid(bbox: BBox, minZoom: number, maxZoom: number): MBTilesEstimate {
  const zMin = Math.max(0, Math.min(20, Math.round(minZoom)));
  const zMax = Math.max(zMin, Math.min(20, Math.round(maxZoom)));
  const clampedMinLat = Math.max(-85.05, Math.min(85.05, bbox.minLat));
  const clampedMaxLat = Math.max(-85.05, Math.min(85.05, bbox.maxLat));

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
    exceedsLimit: totalTiles > MAX_MBTILES_TILES,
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

/** Pre-request all underlying online tiles needed for a zoom level so final 256×256 renders are crisp */
async function preloadZoomLevelTiles(
  level: MBTilesZoomRange,
  opts: Pick<ExportMBTilesOptions, 'layers' | 'crs' | 'units' | 'isDarkTheme' | 'offlineMode'>
): Promise<void> {
  if (opts.offlineMode) return;
  const cols = level.xMax - level.xMin + 1;
  const rows = level.yMax - level.yMin + 1;
  const centerPxX = ((level.xMin + level.xMax + 1) / 2) * 256;
  const centerPxY = ((level.yMin + level.yMax + 1) / 2) * 256;
  const levelCenter = tilePixelToLonLat(centerPxX, centerPxY, level.z);

  const probe = document.createElement('canvas');
  probe.width = 16;
  probe.height = 16;
  const pCtx = probe.getContext('2d');
  if (!pCtx) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    let idleTimer: number | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      resolve();
    };
    const bumpIdle = () => {
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(finish, 320);
    };

    renderMapScene(pCtx, {
      layers: opts.layers,
      vp: {
        center: levelCenter,
        zoom: level.z,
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

    idleTimer = window.setTimeout(finish, 380);
    window.setTimeout(finish, 2600);
  });
}

/**
 * Build a genuine single-file binary SQLite 3 `.mbtiles` Blob following MBTiles Spec 1.3.
 */
export async function exportSingleMBTilesBlob(
  opts: ExportMBTilesOptions
): Promise<{ blob: Blob; tileCount: number; minZoom: number; maxZoom: number }> {
  const estimate = estimateMBTilesPyramid(opts.bbox, opts.minZoom, opts.maxZoom);
  if (estimate.totalTiles === 0) {
    throw new Error('Selected extent produced 0 tiles.');
  }
  if (estimate.exceedsLimit) {
    throw new Error(
      `Tile count (${estimate.totalTiles.toLocaleString()}) exceeds the ${MAX_MBTILES_TILES}-tile browser export limit. Narrow the zoom range or zoom in closer.`
    );
  }

  const SQL = await getSqlJs();
  const db = new SQL.Database();

  try {
    // MBTiles 1.3 canonical schema
    db.run(`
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
      ['description', opts.cropPolygon ? `Exported from TopoPress GIS (cropped to ${opts.cropPolygon.label})` : 'Exported from TopoPress GIS'],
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

    let done = 0;
    db.run('BEGIN TRANSACTION;');

    for (const level of estimate.levels) {
      await preloadZoomLevelTiles(level, opts);
      const worldTiles = Math.pow(2, level.z);

      for (let y = level.yMin; y <= level.yMax; y++) {
        const tmsRow = worldTiles - 1 - y;
        for (let x = level.xMin; x <= level.xMax; x++) {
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
          opts.onProgress?.(done, estimate.totalTiles, level.z);
          // Yield periodically so UI progress updates smoothly
          if (done % 8 === 0) {
            await new Promise((r) => window.setTimeout(r, 0));
          }
        }
      }
    }

    db.run('COMMIT;');
    insertTile.free();

    const sqliteBytes = db.export();
    // Copy into a standard ArrayBuffer-backed Uint8Array for Blob compatibility
    const copy = new Uint8Array(sqliteBytes.byteLength);
    copy.set(sqliteBytes);
    const blob = new Blob([copy], { type: 'application/vnd.sqlite3' });

    return { blob, tileCount: done, minZoom, maxZoom };
  } finally {
    db.close();
  }
}
