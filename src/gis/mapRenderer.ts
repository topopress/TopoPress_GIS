/**
 * Shared High-Resolution 2D GIS Cartography Renderer
 * Used by both the live interactive MapCanvas2D and the Print Composer / High-Res Exporter.
 * Renders:
 * - Online XYZ/WMS/WMTS tiles with automatic procedural topographic offline fallback
 * - Real-time Terrain Raster Shaders (Hillshade, Slope, Aspect, Hypsometric, Elevation Bands)
 * - Vector layers with Single, Categorized, and Graduated symbology + blend modes + labels
 * - Coordinate Graticule, North Arrow, and Dynamic Scale Bar
 */
import type {
  BBox,
  CropPolygonMask,
  ElevationGridData,
  GeoFeature,
  GeoreferencedImageData,
  GISLayer,
  LonLat,
  MBTilesLayerInfo,
  RasterShaderConfig,
  SymbologyRule,
} from './types';
import {
  formatGraticuleLabel,
  lonLatToTilePixel,
  lonLatToUTM,
  lonLatToVAStatePlane,
  lonLatToWebMercator,
  metersPerPixel,
  tilePixelToLonLat,
} from './crs';
import { computeTerrainDerivatives, sampleSyntheticElevationM } from './elevation';
import { renderElevationGridToCanvas } from './demCompare';
import { getLocalMBTileCached, requestLocalMBTile } from './mbtilesStore';
import { tileCache } from './onlineCatalog';

export interface MapViewportState {
  center: LonLat;
  zoom: number;
  width: number;
  height: number;
}

export function lonLatToScreen(coord: LonLat, vp: MapViewportState): [number, number] {
  const cPx = lonLatToTilePixel(vp.center[0], vp.center[1], vp.zoom);
  const pPx = lonLatToTilePixel(coord[0], coord[1], vp.zoom);
  return [pPx.x - cPx.x + vp.width / 2, pPx.y - cPx.y + vp.height / 2];
}

export function screenToLonLat(sx: number, sy: number, vp: MapViewportState): LonLat {
  const cPx = lonLatToTilePixel(vp.center[0], vp.center[1], vp.zoom);
  return tilePixelToLonLat(cPx.x + (sx - vp.width / 2), cPx.y + (sy - vp.height / 2), vp.zoom);
}

/**
 * Compute the new map center so that the geographic point currently under screen
 * pixel (sx, sy) stays pinned at (sx, sy) after changing zoom to nextZoom.
 */
export function zoomViewportAroundScreenPoint(
  sx: number,
  sy: number,
  nextZoom: number,
  vp: MapViewportState
): LonLat {
  if (nextZoom === vp.zoom) return vp.center;
  const anchor = screenToLonLat(sx, sy, vp);
  const clampedAnchorLat = Math.max(-85.0511, Math.min(85.0511, anchor[1]));
  const anchorPx = lonLatToTilePixel(anchor[0], clampedAnchorLat, nextZoom);
  const nextCenterPxX = anchorPx.x - (sx - vp.width / 2);
  const nextCenterPxY = anchorPx.y - (sy - vp.height / 2);
  const [nextLon, nextLat] = tilePixelToLonLat(nextCenterPxX, nextCenterPxY, nextZoom);
  return [nextLon, Math.max(-85.0511, Math.min(85.0511, nextLat))];
}

export function getViewportBBox(vp: MapViewportState): BBox {
  const [minLon, maxLat] = screenToLonLat(0, 0, vp);
  const [maxLon, minLat] = screenToLonLat(vp.width, vp.height, vp);
  return { minLon, minLat, maxLon, maxLat };
}

interface ResolvedStyle {
  strokeColor: string;
  fillColor: string;
  strokeWidth: number;
  dash?: number[];
  fillOpacity: number;
}

interface CachedMercatorLine {
  coords: Float64Array;
  /** 4x decimated LOD for medium zoom panning */
  lod1: Float64Array | null;
  /** 16x decimated LOD for wide-area 1,500+ acre overview panning */
  lod2: Float64Array | null;
  /** Average segment length in normalized [0..1] Mercator units for automatic LOD selection */
  avgSegMerc: number;
  minMx: number;
  maxMx: number;
  minMy: number;
  maxMy: number;
  midMx: number;
  midMy: number;
}

interface CachedMercatorPolygon {
  rings: Float64Array[];
  minMx: number;
  maxMx: number;
  minMy: number;
  maxMy: number;
  centroidMx: number;
  centroidMy: number;
}

const mercatorLineCache = new WeakMap<LonLat[], CachedMercatorLine>();
const mercatorPolygonCache = new WeakMap<LonLat[][], CachedMercatorPolygon>();

function lonLatToNormMercatorY(lat: number): number {
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat));
  const rad = (clamped * Math.PI) / 180;
  return 0.5 - Math.log(Math.tan(Math.PI / 4 + rad / 2)) / (2 * Math.PI);
}

function buildLineLod(coords: Float64Array, stride: number): Float64Array {
  const vertCount = coords.length >> 1;
  const lastVert = vertCount - 1;
  let outVerts = Math.floor(lastVert / stride) + 1;
  if ((outVerts - 1) * stride < lastVert) outVerts++;
  const out = new Float64Array(outVerts * 2);
  let oi = 0;
  for (let v = 0; v < lastVert; v += stride) {
    out[oi++] = coords[v * 2];
    out[oi++] = coords[v * 2 + 1];
  }
  out[oi++] = coords[lastVert * 2];
  out[oi++] = coords[lastVert * 2 + 1];
  return out;
}

function getCachedMercatorLine(pts: LonLat[]): CachedMercatorLine {
  const existing = mercatorLineCache.get(pts);
  if (existing) return existing;

  const n = pts.length;
  const coords = new Float64Array(n * 2);
  let minMx = Infinity;
  let maxMx = -Infinity;
  let minMy = Infinity;
  let maxMy = -Infinity;
  let segSum = 0;
  let prevMx = 0;
  let prevMy = 0;

  for (let i = 0; i < n; i++) {
    const pt = pts[i];
    const mx = (pt[0] + 180) / 360;
    const my = lonLatToNormMercatorY(pt[1]);
    coords[i * 2] = mx;
    coords[i * 2 + 1] = my;
    if (i > 0) {
      segSum += Math.abs(mx - prevMx) + Math.abs(my - prevMy);
    }
    prevMx = mx;
    prevMy = my;
    if (mx < minMx) minMx = mx;
    if (mx > maxMx) maxMx = mx;
    if (my < minMy) minMy = my;
    if (my > maxMy) maxMy = my;
  }

  const lod1 = n >= 24 ? buildLineLod(coords, 4) : null;
  const lod2 = n >= 96 ? buildLineLod(coords, 16) : null;
  const avgSegMerc = n > 1 ? segSum / (n - 1) : 0;

  const midIdx = (n >> 1) * 2;
  const cached: CachedMercatorLine = {
    coords,
    lod1,
    lod2,
    avgSegMerc,
    minMx,
    maxMx,
    minMy,
    maxMy,
    midMx: coords[midIdx] ?? 0,
    midMy: coords[midIdx + 1] ?? 0,
  };
  mercatorLineCache.set(pts, cached);
  return cached;
}

function getCachedMercatorPolygon(rings: LonLat[][]): CachedMercatorPolygon {
  const existing = mercatorPolygonCache.get(rings);
  if (existing) return existing;

  const outRings: Float64Array[] = [];
  let minMx = Infinity;
  let maxMx = -Infinity;
  let minMy = Infinity;
  let maxMy = -Infinity;
  let sumX = 0;
  let sumY = 0;
  let outerCount = 0;

  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    const n = ring.length;
    const arr = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
      const pt = ring[i];
      const mx = (pt[0] + 180) / 360;
      const my = lonLatToNormMercatorY(pt[1]);
      arr[i * 2] = mx;
      arr[i * 2 + 1] = my;
      if (mx < minMx) minMx = mx;
      if (mx > maxMx) maxMx = mx;
      if (my < minMy) minMy = my;
      if (my > maxMy) maxMy = my;
      if (ri === 0) {
        sumX += mx;
        sumY += my;
        outerCount++;
      }
    }
    outRings.push(arr);
  }

  const cached: CachedMercatorPolygon = {
    rings: outRings,
    minMx,
    maxMx,
    minMy,
    maxMy,
    centroidMx: outerCount > 0 ? sumX / outerCount : 0,
    centroidMy: outerCount > 0 ? sumY / outerCount : 0,
  };
  mercatorPolygonCache.set(rings, cached);
  return cached;
}

export function resolveFeatureStyle(
  layer: GISLayer,
  feature: GeoFeature
): ResolvedStyle {
  const sym = layer.symbology;
  if (!sym) {
    return { strokeColor: '#10b981', fillColor: '#10b981', strokeWidth: 1.5, fillOpacity: 0.2 };
  }
  let strokeColor = sym.strokeColor;
  let fillColor = sym.fillColor;
  let strokeWidth = sym.strokeWidth;
  let dash = sym.lineDash;

  if (sym.mode === 'categorized' && sym.field && sym.rules.length > 0) {
    const val = String(feature.properties[sym.field] ?? '');
    const match: SymbologyRule | undefined = sym.rules.find((r) => r.value === val);
    if (match) {
      strokeColor = match.strokeColor;
      fillColor = match.fillColor;
      strokeWidth = match.strokeWidth;
      dash = match.dash;
    }
  } else if (sym.mode === 'graduated' && sym.field && sym.rules.length > 0) {
    const num = Number(feature.properties[sym.field]);
    if (Number.isFinite(num)) {
      const match = sym.rules.find(
        (r) => (r.min === undefined || num >= r.min) && (r.max === undefined || num <= r.max)
      );
      if (match) {
        strokeColor = match.strokeColor;
        fillColor = match.fillColor;
        strokeWidth = match.strokeWidth;
        dash = match.dash;
      }
    }
  }

  return { strokeColor, fillColor, strokeWidth, dash, fillOpacity: sym.fillOpacity };
}

/** Hypsometric elevation tint ramp (classic USGS / Swiss topographic palette) */
function hypsometricRGB(elevM: number, minM: number, maxM: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, (elevM - minM) / Math.max(1, maxM - minM)));
  const stops: Array<[number, [number, number, number]]> = [
    [0.0, [74, 128, 96]],   // Valley floor green
    [0.25, [132, 169, 114]], // Lower slope
    [0.5, [196, 189, 134]],  // Mid ridge ochre
    [0.75, [176, 136, 98]],  // Upper ridge sandstone
    [1.0, [224, 218, 208]],  // Crest pale stone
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
  return [224, 218, 208];
}

// Reusable offscreen buffer for fast procedural terrain raster rendering
let rasterCanvasCache: HTMLCanvasElement | null = null;

// Per-DEM shaded canvas cache so imported & compared DEM grids pan/zoom at 60 FPS
const elevationGridCanvasCache = new WeakMap<
  ElevationGridData,
  { key: string; canvas: HTMLCanvasElement }
>();

function renderElevationGridLayer(
  ctx: CanvasRenderingContext2D,
  vp: MapViewportState,
  grid: ElevationGridData,
  shader: RasterShaderConfig,
  divergingDiff = false
): void {
  const [x1, y1] = lonLatToScreen([grid.bbox.minLon, grid.bbox.maxLat], vp);
  const [x2, y2] = lonLatToScreen([grid.bbox.maxLon, grid.bbox.minLat], vp);
  const drawW = x2 - x1;
  const drawH = y2 - y1;
  if (drawW <= 0.5 || drawH <= 0.5) return;
  if (x2 < 0 || y2 < 0 || x1 > vp.width || y1 > vp.height) return;

  const cacheKey = `${shader.mode}|${shader.azimuth}|${shader.altitude}|${shader.zFactor}|${shader.minElevationM}|${shader.maxElevationM}|${divergingDiff ? 'diff' : 'std'}`;
  let cached = elevationGridCanvasCache.get(grid);
  if (!cached || cached.key !== cacheKey) {
    const shadedCanvas = renderElevationGridToCanvas(grid, shader, { divergingDiff });
    cached = { key: cacheKey, canvas: shadedCanvas };
    elevationGridCanvasCache.set(grid, cached);
  }

  ctx.imageSmoothingEnabled = drawW > grid.cols * 2;
  ctx.drawImage(cached.canvas, x1, y1, drawW, drawH);
}

/**
 * Render a local georeferenced JPG/PNG + World File (.jgw/.pgw/.wld) raster layer,
 * supporting both north-up and rotated/skewed affine world files.
 */
function renderGeoreferencedImageLayer(
  ctx: CanvasRenderingContext2D,
  vp: MapViewportState,
  imgData: GeoreferencedImageData
): void {
  const { image, width, height, bbox, corners, hasRotation } = imgData;
  if (!image.complete || width < 1 || height < 1) return;

  const [bx1, by1] = lonLatToScreen([bbox.minLon, bbox.maxLat], vp);
  const [bx2, by2] = lonLatToScreen([bbox.maxLon, bbox.minLat], vp);
  if (bx2 < 0 || by2 < 0 || bx1 > vp.width || by1 > vp.height) return;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (!hasRotation) {
    const drawW = bx2 - bx1;
    const drawH = by2 - by1;
    if (drawW <= 0.5 || drawH <= 0.5) return;
    ctx.drawImage(image, bx1, by1, drawW, drawH);
    return;
  }

  // Full affine draw for rotated/skewed world files using Top-Left, Top-Right, and Bottom-Left corners
  const [x0, y0] = lonLatToScreen(corners[0], vp); // top-left
  const [x1, y1] = lonLatToScreen(corners[1], vp); // top-right
  const [x3, y3] = lonLatToScreen(corners[3], vp); // bottom-left

  ctx.save();
  ctx.transform(
    (x1 - x0) / width,
    (y1 - y0) / width,
    (x3 - x0) / height,
    (y3 - y0) / height,
    x0,
    y0
  );
  ctx.drawImage(image, 0, 0, width, height);
  ctx.restore();
}

/**
 * Render tiles directly from an imported local `.mbtiles` SQLite archive.
 * Automatically picks the optimal available zoom level, clips queries to the archive's
 * geographic bounds, and draws cached ancestor tiles smoothly while decoding.
 */
function renderLocalMBTilesLayer(
  ctx: CanvasRenderingContext2D,
  vp: MapViewportState,
  mb: MBTilesLayerInfo,
  onTileLoaded?: () => void
): void {
  const { archiveId, availableZooms, bounds } = mb;
  if (availableZooms.length === 0) return;

  // Quick viewport-vs-archive bounds cull
  const [bx1, by1] = lonLatToScreen([bounds.minLon, bounds.maxLat], vp);
  const [bx2, by2] = lonLatToScreen([bounds.maxLon, bounds.minLat], vp);
  if (bx2 < 0 || by2 < 0 || bx1 > vp.width || by1 > vp.height) return;

  // Choose highest available zoom <= round(vp.zoom), or lowest available zoom if zoomed far out
  const targetZ = Math.round(vp.zoom);
  let z = availableZooms[0];
  for (const az of availableZooms) {
    if (az <= targetZ) z = az;
    else break;
  }

  const worldTiles = Math.pow(2, z);
  const scaleDiff = Math.pow(2, vp.zoom - z);
  const tileSizeScreen = 256 * scaleDiff;
  const centerPxZ = lonLatToTilePixel(vp.center[0], vp.center[1], z);

  const halfW = vp.width / 2 / scaleDiff;
  const halfH = vp.height / 2 / scaleDiff;

  // Viewport tile range
  const vpMinTx = Math.max(0, Math.floor((centerPxZ.x - halfW) / 256));
  const vpMaxTx = Math.min(worldTiles - 1, Math.floor((centerPxZ.x + halfW) / 256));
  const vpMinTy = Math.max(0, Math.floor((centerPxZ.y - halfH) / 256));
  const vpMaxTy = Math.min(worldTiles - 1, Math.floor((centerPxZ.y + halfH) / 256));

  // Archive bounds tile range (pad by 1 tile to prevent edge clipping)
  const clampedMinLat = Math.max(-85.05, Math.min(85.05, bounds.minLat));
  const clampedMaxLat = Math.max(-85.05, Math.min(85.05, bounds.maxLat));
  const nwPx = lonLatToTilePixel(bounds.minLon, clampedMaxLat, z);
  const sePx = lonLatToTilePixel(bounds.maxLon, clampedMinLat, z);
  const archMinTx = Math.max(0, Math.floor(nwPx.x / 256) - 1);
  const archMaxTx = Math.min(worldTiles - 1, Math.floor(sePx.x / 256) + 1);
  const archMinTy = Math.max(0, Math.floor(nwPx.y / 256) - 1);
  const archMaxTy = Math.min(worldTiles - 1, Math.floor(sePx.y / 256) + 1);

  const minTx = Math.max(vpMinTx, archMinTx);
  const maxTx = Math.min(vpMaxTx, archMaxTx);
  const minTy = Math.max(vpMinTy, archMinTy);
  const maxTy = Math.min(vpMaxTy, archMaxTy);

  if (maxTx < minTx || maxTy < minTy) return;

  // Safety cap if user zooms far out on a high-zoom-only archive (> 400 tiles would be tiny dots)
  const tileTotal = (maxTx - minTx + 1) * (maxTy - minTy + 1);
  if (tileTotal > 400) {
    // Draw subtle footprint indicator so user knows where the high-zoom MBTiles archive sits
    ctx.save();
    ctx.fillStyle = 'rgba(16, 185, 129, 0.16)';
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.fillRect(bx1, by1, Math.max(4, bx2 - bx1), Math.max(4, by2 - by1));
    ctx.strokeRect(bx1, by1, Math.max(4, bx2 - bx1), Math.max(4, by2 - by1));
    ctx.restore();
    return;
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const drawAncestor = (
    childZ: number,
    childX: number,
    childY: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number
  ): boolean => {
    for (let i = availableZooms.length - 1; i >= 0; i--) {
      const az = availableZooms[i];
      if (az >= childZ) continue;
      if (childZ - az > 6) break;
      const factor = Math.pow(2, childZ - az);
      const ax = Math.floor(childX / factor);
      const ay = Math.floor(childY / factor);
      const anc = getLocalMBTileCached(archiveId, az, ax, ay);
      if (anc?.status === 'loaded' && anc.img) {
        const imgW = anc.img.naturalWidth || 256;
        const imgH = anc.img.naturalHeight || 256;
        const subX = ((childX % factor) / factor) * imgW;
        const subY = ((childY % factor) / factor) * imgH;
        try {
          ctx.drawImage(anc.img, subX, subY, imgW / factor, imgH / factor, dx, dy, dw, dh);
          return true;
        } catch {
          return false;
        }
      }
    }
    return false;
  };

  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      const entry = requestLocalMBTile(archiveId, z, tx, ty, () => onTileLoaded?.());
      const sx = (tx * 256 - centerPxZ.x) * scaleDiff + vp.width / 2;
      const sy = (ty * 256 - centerPxZ.y) * scaleDiff + vp.height / 2;
      const drawSize = tileSizeScreen + 0.6;
      if (entry.status === 'loaded' && entry.img) {
        try {
          ctx.drawImage(entry.img, sx, sy, drawSize, drawSize);
        } catch {
          // ignore decode error
        }
      } else {
        drawAncestor(z, tx, ty, sx, sy, drawSize, drawSize);
      }
    }
  }
}

function renderTerrainRasterLayer(
  ctx: CanvasRenderingContext2D,
  vp: MapViewportState,
  shader: RasterShaderConfig,
  pixelStep = 4
): void {
  const rw = Math.max(16, Math.ceil(vp.width / pixelStep));
  const rh = Math.max(16, Math.ceil(vp.height / pixelStep));

  if (!rasterCanvasCache) {
    rasterCanvasCache = document.createElement('canvas');
  }
  if (rasterCanvasCache.width !== rw || rasterCanvasCache.height !== rh) {
    rasterCanvasCache.width = rw;
    rasterCanvasCache.height = rh;
  }
  const rctx = rasterCanvasCache.getContext('2d');
  if (!rctx) return;

  const imgData = rctx.createImageData(rw, rh);
  const data = imgData.data;

  for (let py = 0; py < rh; py++) {
    const sy = py * pixelStep + pixelStep * 0.5;
    for (let px = 0; px < rw; px++) {
      const sx = px * pixelStep + pixelStep * 0.5;
      const [lon, lat] = screenToLonLat(sx, sy, vp);
      const d = computeTerrainDerivatives(lon, lat, shader.azimuth, shader.altitude, shader.zFactor);

      let r = 128;
      let g = 128;
      let b = 128;

      if (shader.mode === 'hillshade') {
        const s = d.hillshade;
        r = s;
        g = s;
        b = Math.min(255, Math.round(s * 1.03));
      } else if (shader.mode === 'hypsometric') {
        const [hr, hg, hb] = hypsometricRGB(d.elevationM, shader.minElevationM, shader.maxElevationM);
        const shadeFactor = 0.58 + (d.hillshade / 255) * 0.55;
        r = Math.min(255, Math.round(hr * shadeFactor));
        g = Math.min(255, Math.round(hg * shadeFactor));
        b = Math.min(255, Math.round(hb * shadeFactor));
      } else if (shader.mode === 'slope') {
        // Green (flat) -> Amber (moderate) -> Crimson (steep >35°)
        const s = Math.min(1, d.slopeDeg / 40);
        if (s < 0.5) {
          const f = s * 2;
          r = Math.round(34 + f * 211);
          g = Math.round(166 - f * 8);
          b = Math.round(92 - f * 70);
        } else {
          const f = (s - 0.5) * 2;
          r = Math.round(245 - f * 25);
          g = Math.round(158 - f * 120);
          b = Math.round(22 + f * 16);
        }
      } else if (shader.mode === 'aspect') {
        // Directional compass hue wheel
        const h = d.aspectDeg / 60;
        const c = 175;
        const x = c * (1 - Math.abs((h % 2) - 1));
        const m = 55;
        let rr = 0, gg = 0, bb = 0;
        if (h < 1) { rr = c; gg = x; }
        else if (h < 2) { rr = x; gg = c; }
        else if (h < 3) { gg = c; bb = x; }
        else if (h < 4) { gg = x; bb = c; }
        else if (h < 5) { rr = x; bb = c; }
        else { rr = c; bb = x; }
        r = Math.round(rr + m);
        g = Math.round(gg + m);
        b = Math.round(bb + m);
      } else {
        // Elevation bands (25m stepped isolines)
        const band = Math.floor(d.elevationM / 25) * 25;
        const [hr, hg, hb] = hypsometricRGB(band, shader.minElevationM, shader.maxElevationM);
        const shadeFactor = 0.72 + (d.hillshade / 255) * 0.35;
        r = Math.min(255, Math.round(hr * shadeFactor));
        g = Math.min(255, Math.round(hg * shadeFactor));
        b = Math.min(255, Math.round(hb * shadeFactor));
      }

      const idx = (py * rw + px) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }

  rctx.putImageData(imgData, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(rasterCanvasCache, 0, 0, vp.width, vp.height);
}

/** Procedural fallback basemap when offline or network tiles fail to load */
function renderProceduralOfflineBasemap(
  ctx: CanvasRenderingContext2D,
  vp: MapViewportState,
  style: string,
  isDarkTheme: boolean
): void {
  if (style === 'dark-street' || (isDarkTheme && style !== 'topo' && style !== 'light-street')) {
    ctx.fillStyle = '#111822';
    ctx.fillRect(0, 0, vp.width, vp.height);
  } else if (style === 'satellite') {
    ctx.fillStyle = '#1f2d22';
    ctx.fillRect(0, 0, vp.width, vp.height);
  } else {
    // Classic USGS Topo parchment tone
    ctx.fillStyle = isDarkTheme ? '#182026' : '#f2efe4';
    ctx.fillRect(0, 0, vp.width, vp.height);
  }

  // Subtle shaded terrain under-layer so offline view always looks like a rich cartographic sheet
  renderTerrainRasterLayer(
    ctx,
    vp,
    {
      mode: style === 'hillshade' ? 'hillshade' : 'hypsometric',
      azimuth: 315,
      altitude: 45,
      zFactor: 1.5,
      minElevationM: 290,
      maxElevationM: 760,
      contourOverlay: false,
    },
    6
  );
  ctx.fillStyle = isDarkTheme ? 'rgba(12, 18, 26, 0.45)' : 'rgba(248, 245, 236, 0.32)';
  ctx.fillRect(0, 0, vp.width, vp.height);
}

export interface RenderMapOptions {
  layers: GISLayer[];
  vp: MapViewportState;
  crs: string;
  units: 'metric' | 'imperial';
  isDarkTheme: boolean;
  offlineMode: boolean;
  showGraticule: boolean;
  showScaleBar: boolean;
  showNorthArrow: boolean;
  selectedFeatureIds?: Set<string>;
  activeLayerId?: string | null;
  editVertexMode?: boolean;
  vertexToolMode?: 'move' | 'add' | 'delete' | null;
  onTileLoaded?: () => void;
  highRes?: boolean;
}

function applyLayerCropMaskClip(
  ctx: CanvasRenderingContext2D,
  vp: MapViewportState,
  mask: CropPolygonMask,
  invert: boolean
): void {
  ctx.beginPath();
  if (invert) {
    ctx.rect(0, 0, vp.width, vp.height);
  }
  for (const poly of mask.polygons) {
    for (const ring of poly) {
      if (ring.length < 3) continue;
      for (let i = 0; i < ring.length; i++) {
        const [sx, sy] = lonLatToScreen(ring[i], vp);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.closePath();
    }
  }
  ctx.clip('evenodd');
}

/** Render the entire ordered GIS layer stack onto a Canvas 2D context */
export function renderMapScene(
  ctx: CanvasRenderingContext2D,
  opts: RenderMapOptions
): { tilesAttempted: number; tilesFailed: number } {
  const { vp, layers, isDarkTheme, offlineMode, onTileLoaded } = opts;

  ctx.save();
  ctx.fillStyle = isDarkTheme ? '#0e141b' : '#eef1f5';
  ctx.fillRect(0, 0, vp.width, vp.height);

  let tilesAttempted = 0;
  let tilesFailed = 0;

  // Render layers bottom-to-top (bottom of layer panel draws first)
  const ordered = [...layers].reverse();

  for (const layer of ordered) {
    if (!layer.visible || layer.opacity <= 0) continue;

    ctx.save();
    ctx.globalAlpha = layer.opacity;
    ctx.globalCompositeOperation = layer.blendMode;

    if (layer.cropMask && layer.cropMask.polygons.length > 0) {
      // Quick viewport cull for non-inverted polygon crops
      if (!layer.cropInvert) {
        const cb = layer.cropMask.bbox;
        const [cx1, cy1] = lonLatToScreen([cb.minLon, cb.maxLat], vp);
        const [cx2, cy2] = lonLatToScreen([cb.maxLon, cb.minLat], vp);
        if (cx2 < 0 || cy2 < 0 || cx1 > vp.width || cy1 > vp.height) {
          ctx.restore();
          continue;
        }
      }
      applyLayerCropMaskClip(ctx, vp, layer.cropMask, Boolean(layer.cropInvert));
    }

    if (layer.kind === 'xyz' || layer.kind === 'wms' || layer.kind === 'wmts') {
      const fallbackStyle = layer.metadata?.fallbackStyle ?? 'topo';
      const isTransparentOverlay =
        fallbackStyle === 'labels-overlay' || fallbackStyle === 'contours-overlay';
      if (offlineMode && !isTransparentOverlay) {
        renderProceduralOfflineBasemap(ctx, vp, fallbackStyle, isDarkTheme);
      }

      const renderTiledUrl = (urlTemplate: string, maxNativeZ: number, isOverlay = false) => {
        const z = Math.max(0, Math.min(maxNativeZ, Math.round(vp.zoom)));
        const scaleDiff = Math.pow(2, vp.zoom - z);
        const tileSizeScreen = 256 * scaleDiff;
        const centerPxZ = lonLatToTilePixel(vp.center[0], vp.center[1], z);
        const worldTiles = Math.pow(2, z);

        const halfW = vp.width / 2 / scaleDiff;
        const halfH = vp.height / 2 / scaleDiff;
        const epsPx = 1e-4;
        let minTx = Math.floor((centerPxZ.x - halfW + epsPx) / 256);
        let maxTx = Math.floor((centerPxZ.x + halfW - epsPx) / 256);
        let minTy = Math.max(0, Math.floor((centerPxZ.y - halfH + epsPx) / 256));
        let maxTy = Math.min(worldTiles - 1, Math.floor((centerPxZ.y + halfH - epsPx) / 256));

        // Restrict tile requests strictly to the crop polygon's tile bounds when cropped
        if (layer.cropMask && !layer.cropInvert) {
          const cb = layer.cropMask.bbox;
          const cMinLat = Math.max(-85.05, Math.min(85.05, cb.minLat));
          const cMaxLat = Math.max(-85.05, Math.min(85.05, cb.maxLat));
          const nw = lonLatToTilePixel(cb.minLon, cMaxLat, z);
          const se = lonLatToTilePixel(cb.maxLon, cMinLat, z);
          minTx = Math.max(minTx, Math.floor(nw.x / 256));
          maxTx = Math.min(maxTx, Math.floor(se.x / 256));
          minTy = Math.max(minTy, Math.floor(nw.y / 256));
          maxTy = Math.min(maxTy, Math.floor(se.y / 256));
          if (maxTx < minTx || maxTy < minTy) return;
        }

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        const tileReadyCb = onTileLoaded ?? (() => {});

        const drawBestAncestorTile = (
          childZ: number,
          childX: number,
          childY: number,
          dx: number,
          dy: number,
          dw: number,
          dh: number,
          requestMissingParent: boolean
        ): number | null => {
          let requestedParent = false;
          for (let az = childZ - 1; az >= Math.max(0, childZ - 6); az--) {
            const factor = Math.pow(2, childZ - az);
            const ax = Math.floor(childX / factor);
            const ay = Math.floor(childY / factor);
            const anc = tileCache.getTile(urlTemplate, az, ax, ay);
            if (anc?.status === 'loaded' && anc.img) {
              const imgW = anc.img.naturalWidth || 256;
              const imgH = anc.img.naturalHeight || 256;
              const subX = ((childX % factor) / factor) * imgW;
              const subY = ((childY % factor) / factor) * imgH;
              const subW = imgW / factor;
              const subH = imgH / factor;
              try {
                ctx.drawImage(anc.img, subX, subY, subW, subH, dx, dy, dw, dh);
                return childZ - az;
              } catch {
                return null;
              }
            }
            if (requestMissingParent && !requestedParent && (!anc || anc.status === 'loading')) {
              if (!anc) {
                tileCache.requestTile(urlTemplate, az, ax, ay, offlineMode, tileReadyCb);
              }
              requestedParent = true;
            }
          }
          return null;
        };

        /** Composite already-cached sharp child tiles (z+1 or z+2) when zooming out or while native tile reloads */
        const drawLoadedChildTiles = (
          parentZ: number,
          parentX: number,
          parentY: number,
          dx: number,
          dy: number,
          dw: number,
          dh: number
        ): boolean => {
          let drewAny = false;
          for (let dz = 1; dz <= 2; dz++) {
            const cz = parentZ + dz;
            if (cz > maxNativeZ) break;
            const factor = 1 << dz;
            const subW = dw / factor;
            const subH = dh / factor;
            let countAtLevel = 0;
            for (let oy = 0; oy < factor; oy++) {
              for (let ox = 0; ox < factor; ox++) {
                const child = tileCache.getTile(urlTemplate, cz, parentX * factor + ox, parentY * factor + oy);
                if (child?.status === 'loaded' && child.img) {
                  try {
                    ctx.drawImage(child.img, dx + ox * subW, dy + oy * subH, subW + 0.4, subH + 0.4);
                    countAtLevel++;
                    drewAny = true;
                  } catch {
                    // ignore broken image
                  }
                }
              }
            }
            if (countAtLevel === factor * factor) return true;
          }
          return drewAny;
        };

        for (let ty = minTy; ty <= maxTy; ty++) {
          for (let tx = minTx; tx <= maxTx; tx++) {
            const wrappedX = ((tx % worldTiles) + worldTiles) % worldTiles;
            if (!isOverlay) tilesAttempted++;
            const entry = tileCache.requestTile(
              urlTemplate,
              z,
              wrappedX,
              ty,
              offlineMode,
              tileReadyCb
            );
            const sx = (tx * 256 - centerPxZ.x) * scaleDiff + vp.width / 2;
            const sy = (ty * 256 - centerPxZ.y) * scaleDiff + vp.height / 2;
            const drawSize = tileSizeScreen + 0.6;
            if (entry.status === 'loaded' && entry.img) {
              try {
                ctx.drawImage(entry.img, sx, sy, drawSize, drawSize);
                if (entry.lowResFallbackAt) {
                  drawLoadedChildTiles(z, wrappedX, ty, sx, sy, drawSize, drawSize);
                }
              } catch {
                if (!isOverlay) tilesFailed++;
              }
            } else if (entry.status === 'loading') {
              const ancDz = drawBestAncestorTile(z, wrappedX, ty, sx, sy, drawSize, drawSize, false);
              if (entry.degradedImg && (ancDz === null || ancDz >= 4)) {
                try {
                  ctx.drawImage(entry.degradedImg, sx, sy, drawSize, drawSize);
                } catch {
                  // ignore
                }
              }
              drawLoadedChildTiles(z, wrappedX, ty, sx, sy, drawSize, drawSize);
            } else if (entry.status === 'error') {
              const ancDz = drawBestAncestorTile(
                z,
                wrappedX,
                ty,
                sx,
                sy,
                drawSize,
                drawSize,
                !offlineMode
              );
              let drewDegraded = false;
              if (entry.degradedImg && (ancDz === null || ancDz >= 4)) {
                try {
                  ctx.drawImage(entry.degradedImg, sx, sy, drawSize, drawSize);
                  drewDegraded = true;
                } catch {
                  // ignore
                }
              }
              const drewChildren = drawLoadedChildTiles(z, wrappedX, ty, sx, sy, drawSize, drawSize);
              if (ancDz === null && !drewDegraded && !drewChildren && !isOverlay) {
                tilesFailed++;
              }
            }
          }
        }
      };

      if (layer.sourceUrl) {
        const parsedMaxZ = Number(layer.metadata?.maxNativeZoom);
        const layerMaxNativeZoom =
          Number.isFinite(parsedMaxZ) && parsedMaxZ > 0
            ? parsedMaxZ
            : /basemap\.nationalmap\.gov/i.test(layer.sourceUrl)
              ? 16
              : 19;

        if (layer.kind === 'wms') {
          const wmsLayers = layer.wmsLayers?.trim() || '0';
          const sep = layer.sourceUrl.includes('?') ? '&' : '?';
          const wmsTemplate = `${layer.sourceUrl}${sep}SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${encodeURIComponent(
            wmsLayers
          )}&STYLES=&FORMAT=image/png&TRANSPARENT=TRUE&CRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox3857}`;
          renderTiledUrl(wmsTemplate, layerMaxNativeZoom, isTransparentOverlay);
        } else {
          renderTiledUrl(layer.sourceUrl, layerMaxNativeZoom, isTransparentOverlay);

          // Composite optional transparent overlays (e.g., USGS Imagery Topo Hybrid)
          if (layer.metadata?.overlayUrls) {
            try {
              const overlays = JSON.parse(layer.metadata.overlayUrls) as string[];
              if (Array.isArray(overlays)) {
                for (const ovUrl of overlays) {
                  const ovMaxZ = /basemap\.nationalmap\.gov/i.test(ovUrl) ? 16 : 19;
                  renderTiledUrl(ovUrl, ovMaxZ, true);
                }
              }
            } catch {
              // Ignore malformed overlayUrls metadata
            }
          }
        }
      }
    } else if (layer.kind === 'raster') {
      if (layer.mbtiles) {
        renderLocalMBTilesLayer(ctx, vp, layer.mbtiles, onTileLoaded);
      } else if (layer.georeferencedImage) {
        renderGeoreferencedImageLayer(ctx, vp, layer.georeferencedImage);
      } else if (layer.rasterShader) {
        if (layer.elevationGrid) {
          const isDiff = Boolean(layer.metadata?.['Comparison Operation']?.includes('Difference'));
          renderElevationGridLayer(ctx, vp, layer.elevationGrid, layer.rasterShader, isDiff);
        } else {
          renderTerrainRasterLayer(ctx, vp, layer.rasterShader, opts.highRes ? 2 : 4);
        }
      }
    } else if (layer.kind === 'vector' && layer.features) {
      const sym = layer.symbology;
      const feats = layer.features;
      const vertexMode = opts.vertexToolMode ?? (opts.editVertexMode ? 'move' : null);
      const hasSelection = (opts.selectedFeatureIds?.size ?? 0) > 0;

      // Fast linear Mercator -> Screen transform (zero trig / zero heap allocations per vertex)
      const worldPx = 256 * Math.pow(2, vp.zoom);
      const centerMx = (vp.center[0] + 180) / 360;
      const clampedCenterLat = Math.max(-85.0511, Math.min(85.0511, vp.center[1]));
      const centerRad = (clampedCenterLat * Math.PI) / 180;
      const centerMy = 0.5 - Math.log(Math.tan(Math.PI / 4 + centerRad / 2)) / (2 * Math.PI);
      const originX = vp.width * 0.5 - centerMx * worldPx;
      const originY = vp.height * 0.5 - centerMy * worldPx;

      // Viewport frustum bounds in normalized [0,1] Mercator space (with 24px safety pad)
      const padM = 24 / worldPx;
      const vpMinMx = (0 - originX) / worldPx - padM;
      const vpMaxMx = (vp.width - originX) / worldPx + padM;
      const vpMinMy = (0 - originY) / worldPx - padM;
      const vpMaxMy = (vp.height - originY) / worldPx + padM;

      // Quick layer-level bounds cull if layer declares bounds
      if (layer.bounds) {
        const b = layer.bounds;
        const lMinMx = (b.minLon + 180) / 360;
        const lMaxMx = (b.maxLon + 180) / 360;
        const lMaxLat = Math.max(-85.0511, Math.min(85.0511, b.maxLat));
        const lMinLat = Math.max(-85.0511, Math.min(85.0511, b.minLat));
        const lMinMy =
          0.5 - Math.log(Math.tan(Math.PI / 4 + ((lMaxLat * Math.PI) / 180) / 2)) / (2 * Math.PI);
        const lMaxMy =
          0.5 - Math.log(Math.tan(Math.PI / 4 + ((lMinLat * Math.PI) / 180) / 2)) / (2 * Math.PI);
        if (lMaxMx < vpMinMx || lMinMx > vpMaxMx || lMaxMy < vpMinMy || lMinMy > vpMaxMy) {
          ctx.restore();
          continue;
        }
      }

      // Batch unselected LineStrings by (strokeColor, strokeWidth, dash) to cut thousands of ctx.stroke() calls down to ~2
      interface LineBatch {
        strokeColor: string;
        lineWidth: number;
        dash?: number[];
        geoms: CachedMercatorLine[];
      }
      const lineBatches = new Map<string, LineBatch>();
      const selectedLines: Array<{
        feature: GeoFeature;
        geom: CachedMercatorLine;
        style: ResolvedStyle;
      }> = [];
      const vertexHandleTargets: GeoFeature[] = [];
      const pendingLabels: Array<{
        text: string;
        x: number;
        y: number;
        align: CanvasTextAlign;
        isContour: boolean;
      }> = [];

      const isLargeContourLayer =
        feats.length > 80 && feats[0]?.properties?.contour_type !== undefined;

      for (let fi = 0; fi < feats.length; fi++) {
        const feature = feats[fi];
        const isSelected = opts.selectedFeatureIds?.has(feature.id) ?? false;
        const showVertexHandles =
          vertexMode !== null &&
          (hasSelection ? isSelected : opts.activeLayerId === layer.id);

        if (feature.geometry.type === 'LineString') {
          const pts = feature.geometry.coordinates as LonLat[];
          if (pts.length < 2) continue;
          const cached = getCachedMercatorLine(pts);
          // O(1) viewport frustum cull
          if (
            cached.maxMx < vpMinMx ||
            cached.minMx > vpMaxMx ||
            cached.maxMy < vpMinMy ||
            cached.minMy > vpMaxMy
          ) {
            continue;
          }

          const style = resolveFeatureStyle(layer, feature);
          if (isSelected) {
            selectedLines.push({ feature, geom: cached, style });
          } else {
            const dashKey = style.dash && style.dash.length > 0 ? style.dash.join(',') : '';
            const batchKey = `${style.strokeColor}|${style.strokeWidth}|${dashKey}`;
            let batch = lineBatches.get(batchKey);
            if (!batch) {
              batch = {
                strokeColor: style.strokeColor,
                lineWidth: style.strokeWidth,
                dash: style.dash,
                geoms: [],
              };
              lineBatches.set(batchKey, batch);
            }
            batch.geoms.push(cached);
          }

          if (sym?.showLabels && sym.labelField) {
            const label = feature.properties[sym.labelField];
            const isContour = feature.properties.contour_type !== undefined;
            const isIndexContour = feature.properties.contour_type === 'Index';
            if (label && (!isContour || isIndexContour)) {
              const spanPx =
                (cached.maxMx - cached.minMx) * worldPx +
                (cached.maxMy - cached.minMy) * worldPx;
              if (!isContour || spanPx >= 48) {
                const mx = cached.midMx * worldPx + originX;
                const my = cached.midMy * worldPx + originY;
                if (mx >= 10 && mx <= vp.width - 10 && my >= 10 && my <= vp.height - 10) {
                  pendingLabels.push({
                    text: String(label),
                    x: mx,
                    y: my,
                    align: 'center',
                    isContour,
                  });
                }
              }
            }
          }

          if (showVertexHandles && (!isLargeContourLayer || isSelected)) {
            vertexHandleTargets.push(feature);
          }
          continue;
        }

        const style = resolveFeatureStyle(layer, feature);
        ctx.save();
        if (style.dash && style.dash.length > 0) {
          ctx.setLineDash(style.dash);
        }

        if (feature.geometry.type === 'Polygon') {
          const rings = feature.geometry.coordinates as LonLat[][];
          const cachedPoly = getCachedMercatorPolygon(rings);
          if (
            cachedPoly.maxMx < vpMinMx ||
            cachedPoly.minMx > vpMaxMx ||
            cachedPoly.maxMy < vpMinMy ||
            cachedPoly.minMy > vpMaxMy
          ) {
            ctx.restore();
            continue;
          }

          ctx.beginPath();
          for (let ri = 0; ri < cachedPoly.rings.length; ri++) {
            const ringArr = cachedPoly.rings[ri];
            const len = ringArr.length;
            if (len < 4) continue;
            let lastX = ringArr[0] * worldPx + originX;
            let lastY = ringArr[1] * worldPx + originY;
            ctx.moveTo(lastX, lastY);
            for (let k = 2; k < len; k += 2) {
              const sx = ringArr[k] * worldPx + originX;
              const sy = ringArr[k + 1] * worldPx + originY;
              if (k >= len - 2 || Math.abs(sx - lastX) + Math.abs(sy - lastY) >= 1.2) {
                ctx.lineTo(sx, sy);
                lastX = sx;
                lastY = sy;
              }
            }
            ctx.closePath();
          }

          if (style.fillOpacity > 0) {
            ctx.save();
            ctx.globalAlpha = layer.opacity * style.fillOpacity;
            ctx.fillStyle = isSelected ? '#facc15' : style.fillColor;
            ctx.fill('evenodd');
            ctx.restore();
          }

          ctx.strokeStyle = isSelected ? '#facc15' : style.strokeColor;
          ctx.lineWidth = isSelected ? style.strokeWidth + 1.8 : style.strokeWidth;
          ctx.stroke();

          if (sym?.showLabels && sym.labelField && cachedPoly.rings[0]?.length >= 6) {
            const label = feature.properties[sym.labelField];
            if (label !== undefined && label !== null) {
              const cx = cachedPoly.centroidMx * worldPx + originX;
              const cy = cachedPoly.centroidMy * worldPx + originY;
              if (cx >= -40 && cx <= vp.width + 40 && cy >= -20 && cy <= vp.height + 20) {
                pendingLabels.push({
                  text: String(label),
                  x: cx,
                  y: cy,
                  align: 'center',
                  isContour: false,
                });
              }
            }
          }
        } else if (feature.geometry.type === 'Point') {
          const pt = feature.geometry.coordinates as LonLat;
          const pmx = (pt[0] + 180) / 360;
          const pLat = Math.max(-85.0511, Math.min(85.0511, pt[1]));
          const pmy =
            0.5 - Math.log(Math.tan(Math.PI / 4 + ((pLat * Math.PI) / 180) / 2)) / (2 * Math.PI);
          if (pmx < vpMinMx || pmx > vpMaxMx || pmy < vpMinMy || pmy > vpMaxMy) {
            ctx.restore();
            continue;
          }
          const sx = pmx * worldPx + originX;
          const sy = pmy * worldPx + originY;
          const r = sym?.pointRadius ?? 5;
          ctx.beginPath();
          ctx.arc(sx, sy, isSelected ? r + 2.5 : r, 0, Math.PI * 2);
          ctx.fillStyle = isSelected ? '#facc15' : style.fillColor;
          ctx.fill();
          ctx.lineWidth = isSelected ? 2.5 : style.strokeWidth;
          ctx.strokeStyle = isSelected ? '#0f172a' : style.strokeColor;
          ctx.stroke();

          if (sym?.showLabels && sym.labelField) {
            const label = feature.properties[sym.labelField];
            if (label) {
              pendingLabels.push({
                text: String(label),
                x: sx + r + 5,
                y: sy - 4,
                align: 'left',
                isContour: false,
              });
            }
          }
        }

        if (showVertexHandles) {
          vertexHandleTargets.push(feature);
        }

        ctx.restore();
      }

      // Stroke all batched LineStrings using Multi-LOD pyramids + chunked path flushing
      // so 1,500+ acre 1ft contour layers pan & zoom smoothly at 60 FPS
      if (lineBatches.size > 0) {
        ctx.save();
        for (const batch of lineBatches.values()) {
          const useFastJoin = isLargeContourLayer && batch.lineWidth <= 1.6;
          ctx.lineCap = useFastJoin ? 'butt' : 'round';
          ctx.lineJoin = useFastJoin ? 'bevel' : 'round';
          ctx.setLineDash(batch.dash && batch.dash.length > 0 ? batch.dash : []);
          ctx.strokeStyle = batch.strokeColor;
          ctx.lineWidth = batch.lineWidth;
          ctx.beginPath();

          const geoms = batch.geoms;
          let segsInPath = 0;
          const FLUSH_THRESHOLD = 4000;

          for (let gi = 0; gi < geoms.length; gi++) {
            const g = geoms[gi];
            // Skip tiny sub-2.2px micro-contours when zoomed far out over large contour layers
            if (
              isLargeContourLayer &&
              ((g.maxMx - g.minMx) + (g.maxMy - g.minMy)) * worldPx < 2.2
            ) {
              continue;
            }

            // Pick precomputed LOD array (16x or 4x fewer loop iterations when zoomed out!)
            const pxPerSeg = g.avgSegMerc * worldPx;
            const arr =
              pxPerSeg < 0.4 && g.lod2
                ? g.lod2
                : pxPerSeg < 1.2 && g.lod1
                  ? g.lod1
                  : g.coords;

            const len = arr.length;
            if (len < 4) continue;
            let lastX = arr[0] * worldPx + originX;
            let lastY = arr[1] * worldPx + originY;
            ctx.moveTo(lastX, lastY);
            const lastPair = len - 2;
            for (let k = 2; k < len; k += 2) {
              const sx = arr[k] * worldPx + originX;
              const sy = arr[k + 1] * worldPx + originY;
              if (k === lastPair || Math.abs(sx - lastX) + Math.abs(sy - lastY) >= 1.35) {
                ctx.lineTo(sx, sy);
                lastX = sx;
                lastY = sy;
                segsInPath++;
              }
            }
            if (segsInPath >= FLUSH_THRESHOLD) {
              ctx.stroke();
              ctx.beginPath();
              segsInPath = 0;
            }
          }
          if (segsInPath > 0) {
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      // Draw selected LineStrings on top
      if (selectedLines.length > 0) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const item of selectedLines) {
          const arr = item.geom.coords;
          const len = arr.length;
          if (len < 4) continue;
          ctx.setLineDash(item.style.dash && item.style.dash.length > 0 ? item.style.dash : []);
          ctx.strokeStyle = '#facc15';
          ctx.lineWidth = item.style.strokeWidth + 2;
          ctx.beginPath();
          ctx.moveTo(arr[0] * worldPx + originX, arr[1] * worldPx + originY);
          for (let k = 2; k < len; k += 2) {
            ctx.lineTo(arr[k] * worldPx + originX, arr[k + 1] * worldPx + originY);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      // Batched label rendering with fast screen-grid collision throttling for contour labels
      if (pendingLabels.length > 0) {
        ctx.save();
        ctx.font = '600 10.5px "IBM Plex Mono", monospace';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 3;
        ctx.strokeStyle = isDarkTheme ? 'rgba(12, 16, 21, 0.9)' : 'rgba(255, 255, 255, 0.92)';
        ctx.fillStyle = isDarkTheme ? '#f1f5f9' : '#0f172a';

        const occupiedCells = isLargeContourLayer ? new Set<number>() : null;
        let lastAlign: CanvasTextAlign | null = null;
        for (let li = 0; li < pendingLabels.length; li++) {
          const lbl = pendingLabels[li];
          if (occupiedCells && lbl.isContour) {
            const gx = Math.floor(lbl.x / 96);
            const gy = Math.floor(lbl.y / 30);
            const cellKey = gy * 10000 + gx;
            if (occupiedCells.has(cellKey)) continue;
            occupiedCells.add(cellKey);
          }
          if (lastAlign !== lbl.align) {
            ctx.textAlign = lbl.align;
            lastAlign = lbl.align;
          }
          ctx.strokeText(lbl.text, lbl.x, lbl.y);
          ctx.fillText(lbl.text, lbl.x, lbl.y);
        }
        ctx.restore();
      }

      // Draw vertex handles when a vertex editing tool (Move / Add / Delete) is active
      if (vertexHandleTargets.length > 0 && vertexMode !== null) {
        ctx.save();
        ctx.setLineDash([]);
        for (const feature of vertexHandleTargets) {
          const rawVerts: LonLat[] =
            feature.geometry.type === 'Point'
              ? [feature.geometry.coordinates as LonLat]
              : feature.geometry.type === 'LineString'
                ? (feature.geometry.coordinates as LonLat[])
                : (feature.geometry.coordinates as LonLat[][])[0] ?? [];
          const isClosedPoly =
            feature.geometry.type === 'Polygon' &&
            rawVerts.length > 1 &&
            rawVerts[0][0] === rawVerts[rawVerts.length - 1][0] &&
            rawVerts[0][1] === rawVerts[rawVerts.length - 1][1];
          const uniqueVerts = isClosedPoly ? rawVerts.slice(0, -1) : rawVerts;

          if (vertexMode === 'add' && feature.geometry.type !== 'Point' && rawVerts.length >= 2) {
            const segCount =
              feature.geometry.type === 'Polygon' ? uniqueVerts.length : rawVerts.length - 1;
            for (let s = 0; s < segCount; s++) {
              const a = uniqueVerts[s];
              const b =
                feature.geometry.type === 'Polygon'
                  ? uniqueVerts[(s + 1) % uniqueVerts.length]
                  : rawVerts[s + 1];
              const [ax, ay] = lonLatToScreen(a, vp);
              const [bx, by] = lonLatToScreen(b, vp);
              if (Math.hypot(bx - ax, by - ay) < 18) continue;
              const mx = (ax + bx) * 0.5;
              const my = (ay + by) * 0.5;
              ctx.fillStyle = '#10b981';
              ctx.strokeStyle = '#ffffff';
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.arc(mx, my, 5.5, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();

              ctx.strokeStyle = '#ffffff';
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.moveTo(mx - 2.8, my);
              ctx.lineTo(mx + 2.8, my);
              ctx.moveTo(mx, my - 2.8);
              ctx.lineTo(mx, my + 2.8);
              ctx.stroke();
            }

            uniqueVerts.forEach((v) => {
              const [vx, vy] = lonLatToScreen(v, vp);
              ctx.fillStyle = '#ffffff';
              ctx.strokeStyle = '#059669';
              ctx.lineWidth = 1.5;
              ctx.fillRect(vx - 3.5, vy - 3.5, 7, 7);
              ctx.strokeRect(vx - 3.5, vy - 3.5, 7, 7);
            });
          } else if (vertexMode === 'delete') {
            uniqueVerts.forEach((v) => {
              const [vx, vy] = lonLatToScreen(v, vp);
              ctx.fillStyle = '#fff1f2';
              ctx.strokeStyle = '#e11d48';
              ctx.lineWidth = 1.75;
              ctx.beginPath();
              ctx.arc(vx, vy, 5.5, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();

              ctx.strokeStyle = '#e11d48';
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              ctx.moveTo(vx - 2.3, vy - 2.3);
              ctx.lineTo(vx + 2.3, vy + 2.3);
              ctx.moveTo(vx + 2.3, vy - 2.3);
              ctx.lineTo(vx - 2.3, vy + 2.3);
              ctx.stroke();
            });
          } else {
            uniqueVerts.forEach((v) => {
              const [vx, vy] = lonLatToScreen(v, vp);
              ctx.fillStyle = '#ffffff';
              ctx.strokeStyle = '#ef4444';
              ctx.lineWidth = 1.6;
              ctx.fillRect(vx - 4, vy - 4, 8, 8);
              ctx.strokeRect(vx - 4, vy - 4, 8, 8);
            });
          }
        }
        ctx.restore();
      }
    }

    ctx.restore();
  }

  // Coordinate Graticule overlay
  if (opts.showGraticule) {
    drawGraticule(ctx, vp, opts.crs, isDarkTheme);
  }

  // Crisp North Arrow (top-right corner)
  if (opts.showNorthArrow) {
    drawNorthArrow(ctx, vp.width - 36, 44, isDarkTheme);
  }

  // Dynamic Scale Bar (bottom-left corner)
  if (opts.showScaleBar) {
    drawScaleBar(ctx, 20, vp.height - 26, vp.center[1], vp.zoom, opts.units, isDarkTheme);
  }

  ctx.restore();
  return { tilesAttempted, tilesFailed };
}

function drawCartoLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  isDark: boolean,
  align: CanvasTextAlign = 'center'
): void {
  ctx.save();
  ctx.font = '600 10.5px "IBM Plex Mono", monospace';
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3;
  ctx.strokeStyle = isDark ? 'rgba(12, 16, 21, 0.9)' : 'rgba(255, 255, 255, 0.92)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = isDark ? '#f1f5f9' : '#0f172a';
  ctx.fillText(text, x, y);
  ctx.restore();
}

function drawGraticule(
  ctx: CanvasRenderingContext2D,
  vp: MapViewportState,
  crs: string,
  isDark: boolean
): void {
  const bbox = getViewportBBox(vp);
  const lonSpan = Math.max(1e-6, bbox.maxLon - bbox.minLon);
  const latSpan = Math.max(1e-6, bbox.maxLat - bbox.minLat);

  // Target crisp square grid cells (~135px) across every zoom level (z=2 world to z=22 overzoom)
  const targetCellPx = Math.max(115, Math.min(170, Math.round(Math.min(vp.width, vp.height) / 4.5)));

  ctx.save();
  ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.18)' : 'rgba(15, 23, 42, 0.14)';
  ctx.lineWidth = 1;
  ctx.font = '500 9.5px "IBM Plex Mono", monospace';
  ctx.fillStyle = isDark ? 'rgba(203, 213, 225, 0.82)' : 'rgba(30, 41, 59, 0.84)';

  const isProjected =
    crs === 'EPSG:3857' ||
    crs === 'EPSG:26917' ||
    crs === 'EPSG:32617' ||
    crs === 'EPSG:26918' ||
    crs === 'EPSG:2284';

  if (isProjected) {
    const project = (c: LonLat): [number, number] => {
      if (crs === 'EPSG:26917' || crs === 'EPSG:32617') return lonLatToUTM(c, 17);
      if (crs === 'EPSG:26918') return lonLatToUTM(c, 18);
      if (crs === 'EPSG:2284') return lonLatToVAStatePlane(c);
      return lonLatToWebMercator(c);
    };
    const unit = crs === 'EPSG:2284' ? 'ft' : 'm';
    const [xMin] = project([bbox.minLon, vp.center[1]]);
    const [xMax] = project([bbox.maxLon, vp.center[1]]);
    const [, yMin] = project([vp.center[0], Math.max(-85, bbox.minLat)]);
    const [, yMax] = project([vp.center[0], Math.min(85, bbox.maxLat)]);
    const xSpan = Math.max(1, Math.abs(xMax - xMin));
    const ySpan = Math.max(1, Math.abs(yMax - yMin));

    // Strictly even numbers divisible by 10 (meters or feet)
    const projSteps = [
      10, 20, 50, 100, 200, 500,
      1000, 2000, 5000, 10000, 20000, 50000,
      100000, 200000, 500000, 1000000, 2000000, 5000000,
    ];
    const rawStep = Math.max(
      (xSpan / Math.max(1, vp.width)) * targetCellPx,
      (ySpan / Math.max(1, vp.height)) * targetCellPx
    );
    const step = projSteps.find((s) => s >= rawStep) ?? projSteps[projSteps.length - 1];

    const firstX = Math.ceil(Math.min(xMin, xMax) / step) * step;
    const endX = Math.max(xMin, xMax);
    let xCount = 0;
    for (let x = firstX; x <= endX + 1e-6 && xCount < 40; x += step, xCount++) {
      const t = (x - xMin) / (xMax - xMin || 1);
      const sx = t * vp.width;
      if (sx < 0 || sx > vp.width) continue;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, vp.height);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillText(`${Math.round(x).toLocaleString()}${unit}`, sx, 13);
    }

    const firstY = Math.ceil(Math.min(yMin, yMax) / step) * step;
    const endY = Math.max(yMin, yMax);
    let yCount = 0;
    for (let y = firstY; y <= endY + 1e-6 && yCount < 40; y += step, yCount++) {
      const t = (y - yMin) / (yMax - yMin || 1);
      const sy = (1 - t) * vp.height;
      if (sy < 0 || sy > vp.height) continue;
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(vp.width, sy);
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.fillText(`${Math.round(y).toLocaleString()}${unit}`, 6, sy - 4);
    }

    ctx.restore();
    return;
  }

  // Geographic CRS: clean even / divisible-by-10 degree, minute, and second intervals
  const geoSteps = [
    0.1 / 3600, 0.2 / 3600, 1 / 3600, 2 / 3600,
    10 / 3600, 20 / 3600, 30 / 3600,
    2 / 60, 10 / 60, 20 / 60, 30 / 60,
    2, 10, 20, 30, 40, 60,
  ];
  const pickStep = (raw: number) => geoSteps.find((s) => s >= raw) ?? geoSteps[geoSteps.length - 1];

  const lonStep = pickStep((lonSpan / Math.max(1, vp.width)) * targetCellPx);
  const latStep = pickStep((latSpan / Math.max(1, vp.height)) * targetCellPx);

  const minLonClamped = Math.max(-180, bbox.minLon);
  const maxLonClamped = Math.min(180, bbox.maxLon);
  const firstLon = Math.ceil(minLonClamped / lonStep) * lonStep;
  let lonCount = 0;
  for (let lon = firstLon; lon <= maxLonClamped + 1e-9 && lonCount < 40; lon += lonStep, lonCount++) {
    const [sx] = lonLatToScreen([lon, vp.center[1]], vp);
    if (sx < 0 || sx > vp.width) continue;
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, vp.height);
    ctx.stroke();

    const lbl = formatGraticuleLabel(lon, 'lon', crs, lonStep, vp.center);
    ctx.textAlign = 'center';
    ctx.fillText(lbl, sx, 13);
  }

  const minLatClamped = Math.max(-85, bbox.minLat);
  const maxLatClamped = Math.min(85, bbox.maxLat);
  const firstLat = Math.ceil(minLatClamped / latStep) * latStep;
  let latCount = 0;
  for (let lat = firstLat; lat <= maxLatClamped + 1e-9 && latCount < 40; lat += latStep, latCount++) {
    const [, sy] = lonLatToScreen([vp.center[0], lat], vp);
    if (sy < 0 || sy > vp.height) continue;
    ctx.beginPath();
    ctx.moveTo(0, sy);
    ctx.lineTo(vp.width, sy);
    ctx.stroke();

    const lbl = formatGraticuleLabel(lat, 'lat', crs, latStep, vp.center);
    ctx.textAlign = 'left';
    ctx.fillText(lbl, 6, sy - 4);
  }
  ctx.restore();
}

function drawNorthArrow(ctx: CanvasRenderingContext2D, x: number, y: number, isDark: boolean): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = isDark ? 'rgba(15, 23, 42, 0.75)' : 'rgba(255, 255, 255, 0.84)';
  ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.35)' : 'rgba(15, 23, 42, 0.25)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 0, 18, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // North needle
  ctx.beginPath();
  ctx.moveTo(0, -12);
  ctx.lineTo(5, 8);
  ctx.lineTo(0, 4);
  ctx.closePath();
  ctx.fillStyle = '#10b981';
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(0, -12);
  ctx.lineTo(-5, 8);
  ctx.lineTo(0, 4);
  ctx.closePath();
  ctx.fillStyle = isDark ? '#e2e8f0' : '#0f172a';
  ctx.fill();

  ctx.font = '700 8px "IBM Plex Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
  ctx.fillText('N', 0, -13.5);
  ctx.restore();
}

function drawScaleBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  lat: number,
  zoom: number,
  units: 'metric' | 'imperial',
  isDark: boolean
): void {
  const mpp = metersPerPixel(lat, zoom);
  const targetPx = 110;
  const rawMeters = mpp * targetPx;

  let displayVal: number;
  let unitLabel: string;
  let barPx: number;

  if (units === 'imperial') {
    const rawFeet = rawMeters * 3.28084;
    const niceFeet = [100, 200, 500, 1000, 2000, 2640, 5280, 10560, 26400, 52800];
    const picked = niceFeet.find((n) => n >= rawFeet * 0.65) ?? 5280;
    barPx = (picked / 3.28084) / mpp;
    if (picked >= 5280) {
      displayVal = Number((picked / 5280).toFixed(1));
      unitLabel = 'mi';
    } else {
      displayVal = picked;
      unitLabel = 'ft';
    }
  } else {
    const niceM = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 25000];
    const picked = niceM.find((n) => n >= rawMeters * 0.65) ?? 1000;
    barPx = picked / mpp;
    if (picked >= 1000) {
      displayVal = picked / 1000;
      unitLabel = 'km';
    } else {
      displayVal = picked;
      unitLabel = 'm';
    }
  }

  ctx.save();
  ctx.fillStyle = isDark ? 'rgba(15, 23, 42, 0.78)' : 'rgba(255, 255, 255, 0.88)';
  ctx.fillRect(x - 6, y - 16, barPx + 24, 24);

  const half = barPx / 2;
  ctx.fillStyle = isDark ? '#e2e8f0' : '#0f172a';
  ctx.fillRect(x, y, half, 4);
  ctx.fillStyle = '#10b981';
  ctx.fillRect(x + half, y, half, 4);
  ctx.strokeStyle = isDark ? '#94a3b8' : '#334155';
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, barPx, 4);

  ctx.font = '600 9.5px "IBM Plex Mono", monospace';
  ctx.fillStyle = isDark ? '#f1f5f9' : '#0f172a';
  ctx.textAlign = 'left';
  ctx.fillText('0', x, y - 4);
  ctx.textAlign = 'right';
  ctx.fillText(`${displayVal} ${unitLabel}`, x + barPx + 6, y - 4);
  ctx.restore();
}
