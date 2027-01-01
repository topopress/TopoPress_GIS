/**
 * 3D Terrain & Globe Texture Compositor + Vector Elevation Helpers
 * Composites live XYZ tiles (Google Imagery/Hybrid/Labels, USGS National Map, OSM),
 * OGC WMS layers (USGS 3DEP 1m WMS), or local DEM shader rasters onto a
 * WebGL-ready Canvas aligned pixel-for-pixel with the 3D terrain mesh bbox.
 */
import type { BBox, CropPolygonMask, GeoFeature, GISLayer, LonLat, RasterShaderConfig } from './types';
import { computeGridDerivatives, type ElevationGrid } from './elevation';

export const GOOGLE_IMAGERY_URL = 'https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}';
export const GOOGLE_HYBRID_URL = 'https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}';
export const GOOGLE_LABELS_URL = 'https://mt{s}.google.com/vt/lyrs=h&x={x}&y={y}&z={z}';

export type TerrainOverlaySelection = 'google-imagery' | 'google-hybrid' | 'dem-shader' | string;

export type VectorElevationMode = 'drape' | 'elevation';

const ORIGIN_SHIFT = 20037508.342789244;

// Small in-memory CORS-clean image cache dedicated to 3D texture compositing
const imageCache = new Map<string, HTMLImageElement>();
const MAX_IMG_CACHE = 260;

function loadCorsImage(url: string, signal?: AbortSignal): Promise<HTMLImageElement | null> {
  const cached = imageCache.get(url);
  if (cached) return Promise.resolve(cached);
  if (signal?.aborted) return Promise.resolve(null);

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;

    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    const onAbort = () => {
      img.src = '';
      finish(null);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    img.onload = () => {
      if (imageCache.size >= MAX_IMG_CACHE) {
        const oldest = imageCache.keys().next().value;
        if (oldest) imageCache.delete(oldest);
      }
      imageCache.set(url, img);
      finish(img);
    };
    img.onerror = () => finish(null);
    img.src = url;
  });
}

function lonToTileX(lon: number, z: number): number {
  const n = Math.pow(2, z);
  return Math.floor(((lon + 180) / 360) * n);
}

function latToTileY(lat: number, z: number): number {
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat));
  const rad = (clamped * Math.PI) / 180;
  const n = Math.pow(2, z);
  return Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
}

function tileXToLon(tx: number, z: number): number {
  return (tx / Math.pow(2, z)) * 360 - 180;
}

function tileYToLat(ty: number, z: number): number {
  const n = Math.PI - (2 * Math.PI * ty) / Math.pow(2, z);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

function buildWmsTileUrl(layer: GISLayer): string {
  const base = (layer.sourceUrl ?? '').split('?')[0];
  const wmsLayers = layer.wmsLayers || '3DEPElevation:Hillshade Multidirectional';
  return (
    `${base}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap` +
    `&LAYERS=${encodeURIComponent(wmsLayers)}` +
    `&STYLES=&CRS=EPSG:3857&BBOX={bbox3857}&WIDTH=256&HEIGHT=256` +
    `&FORMAT=image/png&TRANSPARENT=TRUE`
  );
}

function expandTileUrl(template: string, z: number, x: number, y: number): string {
  const shardIdx = Math.abs(x + y) & 3;
  let url = template
    .replace('{s}', String(shardIdx))
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));

  if (/^https?:\/\/mt[0-3]\.google\.com\//i.test(url)) {
    url = url.replace(/^(https?:\/\/mt)[0-3](\.google\.com\/)/i, `$1${shardIdx}$2`);
  }

  if (url.includes('{bbox3857}')) {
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
  return url;
}

async function compositeTiledUrlOntoCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  bbox: BBox,
  urlTemplate: string,
  maxNativeZoom: number,
  signal?: AbortSignal
): Promise<number> {
  const lonSpan = Math.max(1e-6, bbox.maxLon - bbox.minLon);
  const latSpan = Math.max(1e-6, bbox.maxLat - bbox.minLat);

  // Pick tile zoom so ~4 tiles span the 1024px canvas width, bounded by maxNativeZoom and max 49 tiles
  let tz = Math.max(1, Math.min(maxNativeZoom, Math.round(Math.log2((360 / lonSpan) * 3.8))));
  let minTx = 0;
  let maxTx = 0;
  let minTy = 0;
  let maxTy = 0;

  while (tz >= 1) {
    const maxIdx = Math.pow(2, tz) - 1;
    minTx = Math.max(0, Math.min(maxIdx, lonToTileX(bbox.minLon, tz)));
    maxTx = Math.max(0, Math.min(maxIdx, lonToTileX(bbox.maxLon, tz)));
    minTy = Math.max(0, Math.min(maxIdx, latToTileY(bbox.maxLat, tz)));
    maxTy = Math.max(0, Math.min(maxIdx, latToTileY(bbox.minLat, tz)));
    const count = (maxTx - minTx + 1) * (maxTy - minTy + 1);
    if (count <= 49 || tz === 1) break;
    tz--;
  }

  const jobs: Array<{ tx: number; ty: number; url: string }> = [];
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      jobs.push({ tx, ty, url: expandTileUrl(urlTemplate, tz, tx, ty) });
    }
  }

  const imgs = await Promise.all(jobs.map((j) => loadCorsImage(j.url, signal)));
  if (signal?.aborted) return 0;

  let loadedCount = 0;
  for (let i = 0; i < jobs.length; i++) {
    const img = imgs[i];
    if (!img) continue;
    loadedCount++;
    const { tx, ty } = jobs[i];
    const tMinLon = tileXToLon(tx, tz);
    const tMaxLon = tileXToLon(tx + 1, tz);
    const tMaxLat = tileYToLat(ty, tz);
    const tMinLat = tileYToLat(ty + 1, tz);

    const dx = ((tMinLon - bbox.minLon) / lonSpan) * width;
    const dw = ((tMaxLon - tMinLon) / lonSpan) * width;
    const tileLatSpan = tMaxLat - tMinLat;

    // For large regional tiles (>0.25 deg), draw in Mercator latitude strips to eliminate projection bow
    const strips = tileLatSpan > 0.25 ? 8 : 1;
    if (strips === 1) {
      const dy = ((bbox.maxLat - tMaxLat) / latSpan) * height;
      const dh = (tileLatSpan / latSpan) * height;
      ctx.drawImage(img, dx, dy, dw + 0.75, dh + 0.75);
    } else {
      const srcW = img.naturalWidth || 256;
      const srcH = img.naturalHeight || 256;
      for (let s = 0; s < strips; s++) {
        const f0 = s / strips;
        const f1 = (s + 1) / strips;
        const sLatTop = tileYToLat(ty + f0, tz);
        const sLatBot = tileYToLat(ty + f1, tz);
        const dy = ((bbox.maxLat - sLatTop) / latSpan) * height;
        const dh = ((sLatTop - sLatBot) / latSpan) * height;
        ctx.drawImage(
          img,
          0,
          f0 * srcH,
          srcW,
          (f1 - f0) * srcH,
          dx,
          dy,
          dw + 0.75,
          dh + 0.75
        );
      }
    }
  }

  return loadedCount;
}

function hypsometricRGB(elevM: number, minM: number, maxM: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, (elevM - minM) / Math.max(1, maxM - minM)));
  if (t < 0.35) {
    return [
      Math.round((0.22 + t * 0.5) * 255),
      Math.round((0.46 + t * 0.35) * 255),
      Math.round((0.3 + t * 0.1) * 255),
    ];
  }
  if (t < 0.7) {
    const u = t - 0.35;
    return [
      Math.round((0.45 + u * 0.6) * 255),
      Math.round((0.56 - u * 0.18) * 255),
      Math.round(0.34 * 255),
    ];
  }
  const u = t - 0.7;
  return [
    Math.min(255, Math.round((0.68 + u * 0.5) * 255)),
    Math.min(255, Math.round((0.58 + u * 0.55) * 255)),
    Math.min(255, Math.round((0.48 + u * 0.65) * 255)),
  ];
}

function renderLocalRasterShaderCanvas(
  demGrid: ElevationGrid,
  shader: RasterShaderConfig
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = demGrid.cols;
  canvas.height = demGrid.rows;
  const ctx = canvas.getContext('2d')!;
  const imgData = ctx.createImageData(demGrid.cols, demGrid.rows);
  const data = imgData.data;

  for (let r = 0; r < demGrid.rows; r++) {
    for (let c = 0; c < demGrid.cols; c++) {
      const d = computeGridDerivatives(
        demGrid,
        c,
        r,
        shader.azimuth,
        shader.altitude,
        shader.zFactor
      );
      let R = 128;
      let G = 128;
      let B = 128;

      if (shader.mode === 'hillshade') {
        R = d.hillshade;
        G = d.hillshade;
        B = Math.min(255, Math.round(d.hillshade * 1.03));
      } else if (shader.mode === 'slope') {
        const s = Math.min(1, d.slopeDeg / 40);
        if (s < 0.5) {
          const f = s * 2;
          R = Math.round(34 + f * 211);
          G = Math.round(166 - f * 8);
          B = Math.round(92 - f * 70);
        } else {
          const f = (s - 0.5) * 2;
          R = Math.round(245 - f * 25);
          G = Math.round(158 - f * 120);
          B = Math.round(22 + f * 16);
        }
      } else if (shader.mode === 'aspect') {
        const h = d.aspectDeg / 60;
        const ch = 175;
        const x = ch * (1 - Math.abs((h % 2) - 1));
        const m = 55;
        let rr = 0;
        let gg = 0;
        let bb = 0;
        if (h < 1) { rr = ch; gg = x; }
        else if (h < 2) { rr = x; gg = ch; }
        else if (h < 3) { gg = ch; bb = x; }
        else if (h < 4) { gg = x; bb = ch; }
        else if (h < 5) { rr = x; bb = ch; }
        else { rr = ch; bb = x; }
        R = Math.round(rr + m);
        G = Math.round(gg + m);
        B = Math.round(bb + m);
      } else {
        const elev =
          shader.mode === 'elevation-band' ? Math.floor(d.elevationM / 25) * 25 : d.elevationM;
        const [hr, hg, hb] = hypsometricRGB(elev, demGrid.minM, demGrid.maxM);
        const shade = 0.62 + (d.hillshade / 255) * 0.45;
        R = Math.min(255, Math.round(hr * shade));
        G = Math.min(255, Math.round(hg * shade));
        B = Math.min(255, Math.round(hb * shade));
      }

      const idx = (r * demGrid.cols + c) * 4;
      data[idx] = R;
      data[idx + 1] = G;
      data[idx + 2] = B;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/**
 * Render a 1024x1024 WebGL-ready Canvas for the selected 3D Terrain raster/imagery overlay.
 * Returns null if 'dem-shader' is selected or if offline / no tiles could be fetched.
 */
function applyTerrainCropMaskClip(
  ctx: CanvasRenderingContext2D,
  size: number,
  bbox: BBox,
  mask: CropPolygonMask,
  invert: boolean
): void {
  const lonSpan = Math.max(1e-9, bbox.maxLon - bbox.minLon);
  const latSpan = Math.max(1e-9, bbox.maxLat - bbox.minLat);

  ctx.beginPath();
  if (invert) {
    ctx.rect(0, 0, size, size);
  }
  for (const poly of mask.polygons) {
    for (const ring of poly) {
      if (ring.length < 3) continue;
      for (let i = 0; i < ring.length; i++) {
        const px = ((ring[i][0] - bbox.minLon) / lonSpan) * size;
        const py = ((bbox.maxLat - ring[i][1]) / latSpan) * size;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    }
  }
  ctx.clip('evenodd');
}

export async function renderTerrainOverlayCanvas(
  demGrid: ElevationGrid,
  overlaySelection: TerrainOverlaySelection,
  layers: GISLayer[],
  offlineMode: boolean,
  signal?: AbortSignal
): Promise<{ canvas: HTMLCanvasElement; label: string } | null> {
  if (overlaySelection === 'dem-shader') {
    return null;
  }

  // Local procedural raster shader layer works fully offline
  const selectedLayer = layers.find((l) => l.id === overlaySelection);
  if (selectedLayer && selectedLayer.kind === 'raster' && selectedLayer.rasterShader) {
    const rawCanvas = renderLocalRasterShaderCanvas(demGrid, selectedLayer.rasterShader);
    if (selectedLayer.cropMask && selectedLayer.cropMask.polygons.length > 0) {
      const size = rawCanvas.width;
      const masked = document.createElement('canvas');
      masked.width = size;
      masked.height = rawCanvas.height;
      const mctx = masked.getContext('2d');
      if (mctx) {
        mctx.fillStyle = '#243038';
        mctx.fillRect(0, 0, size, rawCanvas.height);
        mctx.save();
        applyTerrainCropMaskClip(
          mctx,
          size,
          demGrid.bbox,
          selectedLayer.cropMask,
          Boolean(selectedLayer.cropInvert)
        );
        mctx.drawImage(rawCanvas, 0, 0);
        mctx.restore();
        return { canvas: masked, label: selectedLayer.name };
      }
    }
    return {
      canvas: rawCanvas,
      label: selectedLayer.name,
    };
  }

  // Local georeferenced RGB GeoTIFF / JPG+JGW imagery layer works fully offline
  if (selectedLayer && selectedLayer.kind === 'raster' && selectedLayer.georeferencedImage) {
    const gi = selectedLayer.georeferencedImage;
    const size = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx && gi.image && gi.width > 0 && gi.height > 0) {
      ctx.fillStyle = '#243038';
      ctx.fillRect(0, 0, size, size);

      const lonSpan = Math.max(1e-9, demGrid.bbox.maxLon - demGrid.bbox.minLon);
      const latSpan = Math.max(1e-9, demGrid.bbox.maxLat - demGrid.bbox.minLat);
      const toPx = (pt: LonLat): [number, number] => [
        ((pt[0] - demGrid.bbox.minLon) / lonSpan) * size,
        ((demGrid.bbox.maxLat - pt[1]) / latSpan) * size,
      ];

      const [tl, tr, , bl] = gi.corners;
      const [tlX, tlY] = toPx(tl);
      const [trX, trY] = toPx(tr);
      const [blX, blY] = toPx(bl);

      ctx.save();
      if (selectedLayer.cropMask && selectedLayer.cropMask.polygons.length > 0) {
        applyTerrainCropMaskClip(
          ctx,
          size,
          demGrid.bbox,
          selectedLayer.cropMask,
          Boolean(selectedLayer.cropInvert)
        );
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const a = (trX - tlX) / gi.width;
      const b = (trY - tlY) / gi.width;
      const c = (blX - tlX) / gi.height;
      const d = (blY - tlY) / gi.height;
      ctx.setTransform(a, b, c, d, tlX, tlY);
      ctx.drawImage(gi.image, 0, 0, gi.width, gi.height);
      ctx.restore();

      return { canvas, label: selectedLayer.name };
    }
  }

  if (offlineMode) return null;

  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Neutral terrain-toned base underneath any partially transparent overlays
  ctx.fillStyle = '#243038';
  ctx.fillRect(0, 0, size, size);

  if (overlaySelection === 'google-imagery') {
    const n = await compositeTiledUrlOntoCanvas(
      ctx,
      size,
      size,
      demGrid.bbox,
      GOOGLE_IMAGERY_URL,
      20,
      signal
    );
    return n > 0 ? { canvas, label: 'Google Imagery' } : null;
  }

  if (overlaySelection === 'google-hybrid') {
    const n = await compositeTiledUrlOntoCanvas(
      ctx,
      size,
      size,
      demGrid.bbox,
      GOOGLE_HYBRID_URL,
      20,
      signal
    );
    return n > 0 ? { canvas, label: 'Google Hybrid Imagery' } : null;
  }

  if (selectedLayer && selectedLayer.sourceUrl) {
    const maxNativeZoom = Number(selectedLayer.metadata?.maxNativeZoom ?? 18);
    const hasCropMask = Boolean(
      selectedLayer.cropMask && selectedLayer.cropMask.polygons.length > 0
    );
    if (hasCropMask && selectedLayer.cropMask) {
      ctx.save();
      applyTerrainCropMaskClip(
        ctx,
        size,
        demGrid.bbox,
        selectedLayer.cropMask,
        Boolean(selectedLayer.cropInvert)
      );
    }

    if (selectedLayer.kind === 'wms') {
      const wmsTemplate = buildWmsTileUrl(selectedLayer);
      const n = await compositeTiledUrlOntoCanvas(
        ctx,
        size,
        size,
        demGrid.bbox,
        wmsTemplate,
        Number.isFinite(maxNativeZoom) ? maxNativeZoom : 18,
        signal
      );
      if (hasCropMask) ctx.restore();
      return n > 0 ? { canvas, label: selectedLayer.name } : null;
    }

    if (selectedLayer.kind === 'xyz' || selectedLayer.kind === 'wmts') {
      const n = await compositeTiledUrlOntoCanvas(
        ctx,
        size,
        size,
        demGrid.bbox,
        selectedLayer.sourceUrl,
        Number.isFinite(maxNativeZoom) ? maxNativeZoom : 18,
        signal
      );

      // Composite transparent overlay layers (e.g., USGS Imagery Topo Hybrid hydro/roads/labels)
      if (n > 0 && selectedLayer.metadata?.overlayUrls && !signal?.aborted) {
        try {
          const overlays = JSON.parse(selectedLayer.metadata.overlayUrls) as string[];
          for (const ovUrl of overlays) {
            if (signal?.aborted) break;
            await compositeTiledUrlOntoCanvas(
              ctx,
              size,
              size,
              demGrid.bbox,
              ovUrl,
              Number.isFinite(maxNativeZoom) ? maxNativeZoom : 16,
              signal
            );
          }
        } catch {
          // Ignore malformed metadata
        }
      }
      if (hasCropMask) ctx.restore();
      return n > 0 ? { canvas, label: selectedLayer.name } : null;
    }
    if (hasCropMask) ctx.restore();
  }

  return null;
}

/**
 * Render a 1024x512 global equirectangular Canvas for the 3D Orbital Globe sphere
 * using Google Imagery or the selected XYZ basemap layer.
 */
export async function renderGlobeOverlayCanvas(
  overlaySelection: TerrainOverlaySelection,
  layers: GISLayer[],
  offlineMode: boolean,
  signal?: AbortSignal
): Promise<HTMLCanvasElement | null> {
  if (offlineMode || overlaySelection === 'dem-shader') return null;

  let urlTemplate: string | null = null;
  if (overlaySelection === 'google-imagery') {
    urlTemplate = GOOGLE_IMAGERY_URL;
  } else if (overlaySelection === 'google-hybrid') {
    urlTemplate = GOOGLE_HYBRID_URL;
  } else {
    const layer = layers.find((l) => l.id === overlaySelection);
    if (layer && (layer.kind === 'xyz' || layer.kind === 'wmts') && layer.sourceUrl) {
      urlTemplate = layer.sourceUrl;
    }
  }
  if (!urlTemplate) return null;

  const w = 1024;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Polar ice / ocean base for latitudes beyond Web Mercator ±85.05°
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#dbeafe');
  grad.addColorStop(0.08, '#102944');
  grad.addColorStop(0.92, '#102944');
  grad.addColorStop(1, '#e2e8f0');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Zoom 2 = 4x4 = 16 tiles covering the whole globe crisply
  const z = 2;
  const n = 4;
  const jobs: Array<{ tx: number; ty: number; url: string }> = [];
  for (let ty = 0; ty < n; ty++) {
    for (let tx = 0; tx < n; tx++) {
      jobs.push({ tx, ty, url: expandTileUrl(urlTemplate, z, tx, ty) });
    }
  }

  const imgs = await Promise.all(jobs.map((j) => loadCorsImage(j.url, signal)));
  if (signal?.aborted) return null;

  let loaded = 0;
  for (let i = 0; i < jobs.length; i++) {
    const img = imgs[i];
    if (!img) continue;
    loaded++;
    const { tx, ty } = jobs[i];
    const tMinLon = tileXToLon(tx, z);
    const tMaxLon = tileXToLon(tx + 1, z);
    const tMaxLat = tileYToLat(ty, z);
    const tMinLat = tileYToLat(ty + 1, z);

    const dx = ((tMinLon + 180) / 360) * w;
    const dw = ((tMaxLon - tMinLon) / 360) * w;
    const dy = ((90 - tMaxLat) / 180) * h;
    const dh = ((tMaxLat - tMinLat) / 180) * h;
    ctx.drawImage(img, dx, dy, dw + 0.75, dh + 0.75);
  }

  return loaded > 0 ? canvas : null;
}

/** Parse a numeric elevation in meters from a coordinate tuple [lon, lat, z?] and/or feature properties */
export function extractFeatureElevationM(
  feature: GeoFeature,
  coord?: LonLat | number[]
): number | null {
  // 1. Check 3D coordinate Z element (GeoJSON Z, KML Z, GPX <ele>)
  if (coord && coord.length >= 3) {
    const z = Number((coord as number[])[2]);
    if (Number.isFinite(z) && z > -500 && z < 15000) {
      // Only treat Z=0 as authoritative if no explicit non-zero elevation attribute exists
      if (z !== 0) return z;
    }
  }

  const props = feature.properties ?? {};
  const entries = Object.entries(props);

  // 2. Explicit metric attributes first
  const metricKeys = [
    'elevation_m',
    'elev_m',
    'alt_m',
    'altitude_m',
    'height_m',
    'z_m',
    'ele',
    'elevation',
    'elev',
    'altitude',
    'alt',
    'z',
    'height',
  ];
  for (const key of metricKeys) {
    const found = entries.find(([k]) => k.toLowerCase() === key);
    if (!found) continue;
    const raw = found[1];
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw.trim() !== '') {
      const lower = raw.trim().toLowerCase();
      const num = parseFloat(lower.replace(/,/g, ''));
      if (Number.isFinite(num)) {
        if (lower.includes('ft') || lower.includes('feet') || lower.includes("'")) {
          return num * 0.3048;
        }
        return num;
      }
    }
  }

  // 3. Explicit imperial attributes (convert feet -> meters)
  const imperialKeys = ['elevation_ft', 'elev_ft', 'alt_ft', 'altitude_ft', 'height_ft', 'z_ft'];
  for (const key of imperialKeys) {
    const found = entries.find(([k]) => k.toLowerCase() === key);
    if (!found) continue;
    const raw = found[1];
    const num = typeof raw === 'number' ? raw : parseFloat(String(raw ?? '').replace(/,/g, ''));
    if (Number.isFinite(num)) return num * 0.3048;
  }

  // 4. Fallback to coordinate Z=0 if explicitly present as a 3D coordinate
  if (coord && coord.length >= 3 && Number.isFinite(Number((coord as number[])[2]))) {
    return Number((coord as number[])[2]);
  }

  return null;
}

/** Check whether any feature in a vector layer carries elevation attributes or 3D Z coordinates */
export function layerHasElevationData(layer: GISLayer): boolean {
  const feats = layer.features ?? [];
  const sampleCount = Math.min(feats.length, 25);
  for (let i = 0; i < sampleCount; i++) {
    const f = feats[i];
    let firstCoord: number[] | undefined;
    if (f.geometry.type === 'Point') {
      firstCoord = f.geometry.coordinates as number[];
    } else if (f.geometry.type === 'LineString') {
      firstCoord = (f.geometry.coordinates as number[][])[0];
    } else if (f.geometry.type === 'Polygon') {
      firstCoord = (f.geometry.coordinates as number[][][])[0]?.[0];
    }
    if (extractFeatureElevationM(f, firstCoord) !== null) return true;
  }
  return false;
}

/** Resolve feature stroke color honoring Single, Categorized, and Graduated symbology rules */
export function resolveFeatureStrokeColor(layer: GISLayer, feature: GeoFeature): string {
  const sym = layer.symbology;
  if (!sym) return '#10b981';

  if (sym.mode === 'categorized' && sym.field && sym.rules.length > 0) {
    const val = String(feature.properties?.[sym.field] ?? '');
    const rule = sym.rules.find((r) => r.value === val);
    if (rule) return rule.strokeColor;
  } else if (sym.mode === 'graduated' && sym.field && sym.rules.length > 0) {
    const num = Number(feature.properties?.[sym.field]);
    if (Number.isFinite(num)) {
      const rule = sym.rules.find(
        (r) =>
          (r.min === undefined || num >= r.min) &&
          (r.max === undefined || num <= r.max)
      );
      if (rule) return rule.strokeColor;
    }
  }
  return sym.strokeColor || '#10b981';
}

/** Return all loaded raster / imagery / WMS / WMTS layers eligible for 3D terrain overlay */
export function getOverlayCapableLayers(layers: GISLayer[]): GISLayer[] {
  return layers.filter(
    (l) => l.kind === 'xyz' || l.kind === 'wms' || l.kind === 'wmts' || l.kind === 'raster'
  );
}
