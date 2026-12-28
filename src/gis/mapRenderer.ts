/**
 * Shared High-Resolution 2D GIS Cartography Renderer
 * Used by both the live interactive MapCanvas2D and the Print Composer / High-Res Exporter.
 * Renders:
 * - Online XYZ/WMS/WMTS tiles with automatic procedural topographic offline fallback
 * - Real-time Terrain Raster Shaders (Hillshade, Slope, Aspect, Hypsometric, Elevation Bands)
 * - Vector layers with Single, Categorized, and Graduated symbology + blend modes + labels
 * - Coordinate Graticule, North Arrow, and Dynamic Scale Bar
 */
import type { BBox, GeoFeature, GISLayer, LonLat, RasterShaderConfig, SymbologyRule } from './types';
import {
  formatGraticuleLabel,
  lonLatToTilePixel,
  metersPerPixel,
  tilePixelToLonLat,
} from './crs';
import { computeTerrainDerivatives, sampleSyntheticElevationM } from './elevation';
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

export function getViewportBBox(vp: MapViewportState): BBox {
  const [minLon, maxLat] = screenToLonLat(0, 0, vp);
  const [maxLon, minLat] = screenToLonLat(vp.width, vp.height, vp);
  return { minLon, minLat, maxLon, maxLat };
}

export function resolveFeatureStyle(
  layer: GISLayer,
  feature: GeoFeature
): { strokeColor: string; fillColor: string; strokeWidth: number; dash?: number[]; fillOpacity: number } {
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
  onTileLoaded?: () => void;
  highRes?: boolean;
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

    if (layer.kind === 'xyz' || layer.kind === 'wms' || layer.kind === 'wmts') {
      const fallbackStyle = layer.metadata?.fallbackStyle ?? 'topo';
      // Always paint clean terrain fallback underneath so tiles load seamlessly & offline works
      renderProceduralOfflineBasemap(ctx, vp, fallbackStyle, isDarkTheme);

      if (layer.kind === 'xyz' && layer.sourceUrl) {
        const z = Math.max(2, Math.min(18, Math.round(vp.zoom)));
        const scaleDiff = Math.pow(2, vp.zoom - z);
        const tileSizeScreen = 256 * scaleDiff;
        const centerPxZ = lonLatToTilePixel(vp.center[0], vp.center[1], z);
        const worldTiles = Math.pow(2, z);

        const halfW = vp.width / 2 / scaleDiff;
        const halfH = vp.height / 2 / scaleDiff;
        const minTx = Math.floor((centerPxZ.x - halfW) / 256);
        const maxTx = Math.floor((centerPxZ.x + halfW) / 256);
        const minTy = Math.max(0, Math.floor((centerPxZ.y - halfH) / 256));
        const maxTy = Math.min(worldTiles - 1, Math.floor((centerPxZ.y + halfH) / 256));

        for (let ty = minTy; ty <= maxTy; ty++) {
          for (let tx = minTx; tx <= maxTx; tx++) {
            const wrappedX = ((tx % worldTiles) + worldTiles) % worldTiles;
            tilesAttempted++;
            const entry = tileCache.requestTile(
              layer.sourceUrl,
              z,
              wrappedX,
              ty,
              offlineMode,
              () => onTileLoaded?.()
            );
            const sx = (tx * 256 - centerPxZ.x) * scaleDiff + vp.width / 2;
            const sy = (ty * 256 - centerPxZ.y) * scaleDiff + vp.height / 2;
            if (entry.status === 'loaded' && entry.img) {
              try {
                ctx.drawImage(entry.img, sx, sy, tileSizeScreen + 0.6, tileSizeScreen + 0.6);
              } catch {
                tilesFailed++;
              }
            } else if (entry.status === 'error') {
              tilesFailed++;
            }
          }
        }
      }
    } else if (layer.kind === 'raster' && layer.rasterShader) {
      renderTerrainRasterLayer(ctx, vp, layer.rasterShader, opts.highRes ? 2 : 4);
    } else if (layer.kind === 'vector' && layer.features) {
      const sym = layer.symbology;
      for (const feature of layer.features) {
        const isSelected = opts.selectedFeatureIds?.has(feature.id) ?? false;
        const style = resolveFeatureStyle(layer, feature);

        ctx.save();
        if (style.dash && style.dash.length > 0) {
          ctx.setLineDash(style.dash);
        }

        if (feature.geometry.type === 'Polygon') {
          const rings = feature.geometry.coordinates as LonLat[][];
          ctx.beginPath();
          rings.forEach((ring) => {
            ring.forEach((pt, idx) => {
              const [sx, sy] = lonLatToScreen(pt, vp);
              if (idx === 0) ctx.moveTo(sx, sy);
              else ctx.lineTo(sx, sy);
            });
            ctx.closePath();
          });

          if (style.fillOpacity > 0) {
            ctx.save();
            ctx.globalAlpha = layer.opacity * style.fillOpacity;
            ctx.fillStyle = isSelected ? '#facc15' : style.fillColor;
            ctx.fill();
            ctx.restore();
          }

          ctx.strokeStyle = isSelected ? '#facc15' : style.strokeColor;
          ctx.lineWidth = isSelected ? style.strokeWidth + 1.8 : style.strokeWidth;
          ctx.stroke();

          if (sym?.showLabels && sym.labelField && rings[0]?.length > 2) {
            const label = feature.properties[sym.labelField];
            if (label !== undefined && label !== null) {
              let cx = 0;
              let cy = 0;
              rings[0].forEach((pt) => {
                const [sx, sy] = lonLatToScreen(pt, vp);
                cx += sx;
                cy += sy;
              });
              cx /= rings[0].length;
              cy /= rings[0].length;
              drawCartoLabel(ctx, String(label), cx, cy, isDarkTheme);
            }
          }
        } else if (feature.geometry.type === 'LineString') {
          const pts = feature.geometry.coordinates as LonLat[];
          if (pts.length >= 2) {
            ctx.beginPath();
            pts.forEach((pt, idx) => {
              const [sx, sy] = lonLatToScreen(pt, vp);
              if (idx === 0) ctx.moveTo(sx, sy);
              else ctx.lineTo(sx, sy);
            });
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.strokeStyle = isSelected ? '#facc15' : style.strokeColor;
            ctx.lineWidth = isSelected ? style.strokeWidth + 2 : style.strokeWidth;
            ctx.stroke();

            if (sym?.showLabels && sym.labelField) {
              const label = feature.properties[sym.labelField];
              const isIndexContour = feature.properties.contour_type === 'Index';
              if (label && (!feature.properties.contour_type || isIndexContour)) {
                const mid = pts[Math.floor(pts.length / 2)];
                const [mx, my] = lonLatToScreen(mid, vp);
                drawCartoLabel(ctx, String(label), mx, my, isDarkTheme);
              }
            }
          }
        } else if (feature.geometry.type === 'Point') {
          const [sx, sy] = lonLatToScreen(feature.geometry.coordinates as LonLat, vp);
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
              drawCartoLabel(ctx, String(label), sx + r + 5, sy - 4, isDarkTheme, 'left');
            }
          }
        }

        // Draw vertex handles when vertex editing mode is active on the selected layer
        if (opts.editVertexMode && opts.activeLayerId === layer.id) {
          const verts: LonLat[] =
            feature.geometry.type === 'Point'
              ? [feature.geometry.coordinates as LonLat]
              : feature.geometry.type === 'LineString'
                ? (feature.geometry.coordinates as LonLat[])
                : (feature.geometry.coordinates as LonLat[][])[0] ?? [];
          ctx.setLineDash([]);
          verts.forEach((v) => {
            const [vx, vy] = lonLatToScreen(v, vp);
            ctx.fillStyle = '#ffffff';
            ctx.strokeStyle = '#ef4444';
            ctx.lineWidth = 1.5;
            ctx.fillRect(vx - 3.5, vy - 3.5, 7, 7);
            ctx.strokeRect(vx - 3.5, vy - 3.5, 7, 7);
          });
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
  const lonSpan = bbox.maxLon - bbox.minLon;
  const rawStep = lonSpan / 5;
  const steps = [0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5];
  const step = steps.find((s) => s >= rawStep) ?? 0.02;

  ctx.save();
  ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.18)' : 'rgba(15, 23, 42, 0.14)';
  ctx.lineWidth = 1;
  ctx.font = '500 9.5px "IBM Plex Mono", monospace';
  ctx.fillStyle = isDark ? 'rgba(203, 213, 225, 0.78)' : 'rgba(30, 41, 59, 0.8)';

  const firstLon = Math.ceil(bbox.minLon / step) * step;
  for (let lon = firstLon; lon <= bbox.maxLon; lon += step) {
    const [sx] = lonLatToScreen([lon, vp.center[1]], vp);
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, vp.height);
    ctx.stroke();

    const lbl = formatGraticuleLabel(lon, 'lon', crs);
    ctx.textAlign = 'center';
    ctx.fillText(lbl, sx, 13);
  }

  const firstLat = Math.ceil(bbox.minLat / step) * step;
  for (let lat = firstLat; lat <= bbox.maxLat; lat += step) {
    const [, sy] = lonLatToScreen([vp.center[0], lat], vp);
    ctx.beginPath();
    ctx.moveTo(0, sy);
    ctx.lineTo(vp.width, sy);
    ctx.stroke();

    const lbl = formatGraticuleLabel(lat, 'lat', crs);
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
