/**
 * Local MBTiles 1.3 SQLite Archive Reader & On-Demand Tile Cache
 *
 * Uses sql.js (SQLite 3 WebAssembly) to open standard .mbtiles raster tile archives
 * (PNG, JPG/JPEG, WebP) with TMS or XYZ row numbering, zero network access required.
 * Tiles are queried lazily from SQLite and decoded into a bounded LRU HTMLImageElement cache.
 */
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import type { BBox, GISLayer, MBTilesLayerInfo } from './types';
import { tilePixelToLonLat } from './crs';

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

/** Shared singleton sql.js WASM initializer for both MBTiles import and export */
export function getSqlJs(): Promise<SqlJsStatic> {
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

export interface LocalMBTileEntry {
  status: 'loading' | 'loaded' | 'missing';
  img: HTMLImageElement | null;
}

export interface LocalMBTilesArchive {
  id: string;
  db: Database;
  info: MBTilesLayerInfo;
  mimeType: string;
  tileCache: Map<string, LocalMBTileEntry>;
}

const MAX_CACHED_TILES_PER_ARCHIVE = 450;
const archiveRegistry = new Map<string, LocalMBTilesArchive>();

function detectImageMime(bytes: Uint8Array, fallbackMime: string): string {
  if (bytes.length >= 4) {
    // PNG: 89 50 4E 47
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return 'image/png';
    }
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'image/jpeg';
    }
    // WebP: RIFF....WEBP
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
  }
  return fallbackMime;
}

function formatToMime(format: string): string {
  const f = format.trim().toLowerCase();
  if (f === 'jpg' || f === 'jpeg') return 'image/jpeg';
  if (f === 'webp') return 'image/webp';
  return 'image/png';
}

function parseBoundsMetadata(raw?: string): BBox | null {
  if (!raw) return null;
  const parts = raw.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [minLon, minLat, maxLon, maxLat] = parts;
  if (maxLon <= minLon || maxLat <= minLat) return null;
  if (minLon < -180.5 || maxLon > 180.5 || minLat < -90.5 || maxLat > 90.5) return null;
  return { minLon, minLat, maxLon, maxLat };
}

/**
 * Open and index a local `.mbtiles` file as a first-class TopoPress GIS raster tile layer.
 */
export async function importMBTilesFile(file: File): Promise<GISLayer> {
  const SQL = await getSqlJs();
  const buf = await file.arrayBuffer();
  let db: Database;
  try {
    db = new SQL.Database(new Uint8Array(buf));
  } catch {
    throw new Error(`"${file.name}" is not a valid SQLite / MBTiles file.`);
  }

  try {
    // 1. Verify `tiles` table or view exists
    const tableCheck = db.exec(
      "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name = 'tiles'"
    );
    if (!tableCheck.length || tableCheck[0].values.length === 0) {
      throw new Error(`"${file.name}" does not contain a standard MBTiles 'tiles' table.`);
    }

    // 2. Read optional `metadata` key/value pairs
    const meta: Record<string, string> = {};
    try {
      const metaRes = db.exec('SELECT name, value FROM metadata');
      if (metaRes.length > 0) {
        for (const row of metaRes[0].values) {
          if (row[0] != null && row[1] != null) {
            meta[String(row[0]).toLowerCase()] = String(row[1]);
          }
        }
      }
    } catch {
      // Some minimalist MBTiles files omit the metadata table
    }

    const declaredFormat = (meta.format || 'png').toLowerCase();
    if (declaredFormat === 'pbf' || declaredFormat === 'mvt') {
      throw new Error(
        `"${file.name}" contains vector tiles (${declaredFormat.toUpperCase()}). Raster MBTiles (PNG, JPG, WebP) are supported.`
      );
    }

    // 3. Inspect actual zoom levels and tile count in `tiles`
    const zoomRes = db.exec(
      'SELECT DISTINCT zoom_level FROM tiles WHERE tile_data IS NOT NULL ORDER BY zoom_level ASC'
    );
    const availableZooms: number[] =
      zoomRes.length > 0
        ? zoomRes[0].values
            .map((r) => Number(r[0]))
            .filter((z) => Number.isFinite(z) && z >= 0 && z <= 24)
        : [];

    if (availableZooms.length === 0) {
      throw new Error(`MBTiles archive "${file.name}" contains 0 raster tiles.`);
    }

    const countRes = db.exec('SELECT COUNT(*) FROM tiles WHERE tile_data IS NOT NULL');
    const tileCount =
      countRes.length > 0 && countRes[0].values.length > 0
        ? Number(countRes[0].values[0][0]) || 0
        : 0;

    const minZoom = availableZooms[0];
    const maxZoom = availableZooms[availableZooms.length - 1];
    const scheme: 'tms' | 'xyz' = meta.scheme?.toLowerCase() === 'xyz' ? 'xyz' : 'tms';

    // 4. Sniff actual image MIME from first tile so mismatched metadata never breaks decoding
    let mimeType = formatToMime(declaredFormat);
    try {
      const sampleRes = db.exec(
        'SELECT tile_data FROM tiles WHERE tile_data IS NOT NULL LIMIT 1'
      );
      const rawSample = sampleRes[0]?.values?.[0]?.[0];
      if (rawSample instanceof Uint8Array) {
        mimeType = detectImageMime(rawSample, mimeType);
      }
    } catch {
      // keep metadata mime
    }

    // 5. Resolve geographic bounds (prefer metadata.bounds, otherwise compute from tile indices at maxZoom)
    let bounds = parseBoundsMetadata(meta.bounds);
    if (!bounds) {
      const extRes = db.exec(
        `SELECT MIN(tile_column), MAX(tile_column), MIN(tile_row), MAX(tile_row) FROM tiles WHERE zoom_level = ${maxZoom}`
      );
      if (extRes.length > 0 && extRes[0].values.length > 0) {
        const [minCol, maxCol, minRowRaw, maxRowRaw] = extRes[0].values[0].map(Number);
        const worldTiles = Math.pow(2, maxZoom);
        const yMinXYZ = scheme === 'tms' ? worldTiles - 1 - maxRowRaw : minRowRaw;
        const yMaxXYZ = scheme === 'tms' ? worldTiles - 1 - minRowRaw : maxRowRaw;
        const [minLon, maxLat] = tilePixelToLonLat(minCol * 256, yMinXYZ * 256, maxZoom);
        const [maxLon, minLat] = tilePixelToLonLat((maxCol + 1) * 256, (yMaxXYZ + 1) * 256, maxZoom);
        bounds = {
          minLon: Math.max(-180, minLon),
          maxLon: Math.min(180, maxLon),
          minLat: Math.max(-85.05, minLat),
          maxLat: Math.min(85.05, maxLat),
        };
      } else {
        bounds = { minLon: -180, minLat: -85, maxLon: 180, maxLat: 85 };
      }
    }

    const archiveId = `mbtiles-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const cleanFileName = file.name.replace(/\.mbtiles$/i, '');
    const displayName = (meta.name && meta.name.trim()) || cleanFileName;
    const formatShort =
      mimeType === 'image/jpeg' ? 'JPG' : mimeType === 'image/webp' ? 'WEBP' : 'PNG';

    const info: MBTilesLayerInfo = {
      archiveId,
      fileName: file.name,
      format: formatShort,
      scheme,
      minZoom,
      maxZoom,
      availableZooms,
      tileCount,
      bounds,
    };

    archiveRegistry.set(archiveId, {
      id: archiveId,
      db,
      info,
      mimeType,
      tileCache: new Map(),
    });

    return {
      id: archiveId,
      name: displayName,
      kind: 'raster',
      group: 'Imported MBTiles',
      visible: true,
      opacity: 1,
      blendMode: 'source-over',
      crs: 'EPSG:3857',
      format: `MBTiles (${formatShort})`,
      attribution: meta.attribution || undefined,
      bounds,
      mbtiles: info,
      metadata: {
        File: file.name,
        'Zoom Levels': `z${minZoom} – z${maxZoom} (${availableZooms.length} level${availableZooms.length === 1 ? '' : 's'})`,
        'Total Tiles': tileCount.toLocaleString(),
        'Tile Format': `${formatShort} (${scheme.toUpperCase()})`,
        ...(meta.description ? { Description: meta.description } : {}),
      },
    };
  } catch (err) {
    db.close();
    throw err;
  }
}

export function getLocalMBTilesArchive(archiveId: string): LocalMBTilesArchive | undefined {
  return archiveRegistry.get(archiveId);
}

/** Look up an already-decoded tile from the archive LRU cache (used for smooth ancestor fallback) */
export function getLocalMBTileCached(
  archiveId: string,
  z: number,
  x: number,
  y: number
): LocalMBTileEntry | undefined {
  const archive = archiveRegistry.get(archiveId);
  if (!archive) return undefined;
  return archive.tileCache.get(`${z}|${x}|${y}`);
}

/**
 * Request a tile at XYZ coordinates (z, x, y) from an open local MBTiles SQLite archive.
 * Queries SQLite synchronously and decodes the image asynchronously into the LRU cache.
 */
export function requestLocalMBTile(
  archiveId: string,
  z: number,
  x: number,
  y: number,
  onReady: () => void
): LocalMBTileEntry {
  const archive = archiveRegistry.get(archiveId);
  if (!archive) {
    return { status: 'missing', img: null };
  }

  const key = `${z}|${x}|${y}`;
  const existing = archive.tileCache.get(key);
  if (existing) {
    return existing;
  }

  // LRU eviction if cache is full
  if (archive.tileCache.size >= MAX_CACHED_TILES_PER_ARCHIVE) {
    const oldestKey = archive.tileCache.keys().next().value;
    if (oldestKey) archive.tileCache.delete(oldestKey);
  }

  const worldTiles = Math.pow(2, z);
  const dbRow = archive.info.scheme === 'tms' ? worldTiles - 1 - y : y;

  let tileBytes: Uint8Array | null = null;
  try {
    const stmt = archive.db.prepare(
      'SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ? LIMIT 1'
    );
    try {
      stmt.bind([z, x, dbRow]);
      if (stmt.step()) {
        const row = stmt.get();
        if (row[0] instanceof Uint8Array && row[0].byteLength > 0) {
          tileBytes = row[0];
        }
      }
    } finally {
      stmt.free();
    }
  } catch {
    tileBytes = null;
  }

  if (!tileBytes) {
    const missingEntry: LocalMBTileEntry = { status: 'missing', img: null };
    archive.tileCache.set(key, missingEntry);
    return missingEntry;
  }

  const entry: LocalMBTileEntry = { status: 'loading', img: null };
  archive.tileCache.set(key, entry);

  const mime = detectImageMime(tileBytes, archive.mimeType);
  const copy = new Uint8Array(tileBytes.byteLength);
  copy.set(tileBytes);
  const blobUrl = URL.createObjectURL(new Blob([copy], { type: mime }));

  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(blobUrl);
    entry.img = img;
    entry.status = 'loaded';
    onReady();
  };
  img.onerror = () => {
    URL.revokeObjectURL(blobUrl);
    entry.status = 'missing';
    onReady();
  };
  img.src = blobUrl;

  return entry;
}

/**
 * Strictly preload and await decoding of a single tile from an open local MBTiles archive.
 * Used during MBTiles export so composited local MBTiles layers never render blank frames.
 */
export function preloadLocalMBTile(
  archiveId: string,
  z: number,
  x: number,
  y: number
): Promise<'loaded' | 'missing'> {
  const existing = getLocalMBTileCached(archiveId, z, x, y);
  if (existing && existing.status !== 'loading') {
    return Promise.resolve(existing.status);
  }
  return new Promise((resolve) => {
    let settled = false;
    let pollTimer: number | null = null;
    const finish = (status: 'loaded' | 'missing') => {
      if (settled) return;
      settled = true;
      if (pollTimer !== null) window.clearInterval(pollTimer);
      resolve(status);
    };
    const check = () => {
      const cur = getLocalMBTileCached(archiveId, z, x, y);
      if (!cur || cur.status === 'missing') {
        finish('missing');
      } else if (cur.status === 'loaded') {
        finish('loaded');
      }
    };
    const entry = requestLocalMBTile(archiveId, z, x, y, check);
    if (entry.status !== 'loading') {
      finish(entry.status);
      return;
    }
    pollTimer = window.setInterval(check, 40);
  });
}

/** Close and free the SQLite database & cached tiles when an MBTiles layer is removed */
export function releaseLocalMBTilesArchive(archiveId: string): void {
  const archive = archiveRegistry.get(archiveId);
  if (!archive) return;
  archive.tileCache.clear();
  try {
    archive.db.close();
  } catch {
    // ignore already-closed
  }
  archiveRegistry.delete(archiveId);
}

/** Release all open MBTiles archives (e.g., on New Empty Project) */
export function releaseAllLocalMBTilesArchives(): void {
  for (const id of Array.from(archiveRegistry.keys())) {
    releaseLocalMBTilesArchive(id);
  }
}
