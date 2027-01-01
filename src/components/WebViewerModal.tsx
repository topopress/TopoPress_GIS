import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Compass, Eye, EyeOff, Link2, Maximize2, X } from 'lucide-react';
import type { GeoFeature, GISLayer, LonLat, WebProjectManifest } from '../gis/types';
import {
  lonLatToScreen,
  renderMapScene,
  screenToLonLat,
  zoomViewportAroundScreenPoint,
  type MapViewportState,
} from '../gis/mapRenderer';
import { ONLINE_LAYER_CATALOG } from '../gis/onlineCatalog';

interface WebViewerModalProps {
  initialManifest: WebProjectManifest;
  onClose: () => void;
}

/** Normalize Dropbox share links (`dl=0` -> `raw=1` / `dl.dropboxusercontent.com`) */
export function normalizeDropboxUrl(rawUrl: string): {
  normalized: string;
  wasDropbox: boolean;
  notes: string[];
} {
  const notes: string[] = [];
  let url = rawUrl.trim();
  const wasDropbox = /dropbox\.com/i.test(url);

  if (wasDropbox) {
    if (url.includes('www.dropbox.com')) {
      url = url.replace('www.dropbox.com', 'dl.dropboxusercontent.com');
      notes.push('Rewrote host www.dropbox.com → dl.dropboxusercontent.com for direct CORS fetch');
    }
    if (/[?&]dl=0\b/.test(url)) {
      url = url.replace(/([?&])dl=0\b/, '$1raw=1');
      notes.push('Normalized ?dl=0 → ?raw=1 for raw JSON streaming');
    } else if (!/[?&](raw=1|dl=1)\b/.test(url)) {
      url += (url.includes('?') ? '&' : '?') + 'raw=1';
      notes.push('Appended raw=1 query parameter');
    }
  }
  return { normalized: url, wasDropbox, notes };
}

export const WebViewerModal: React.FC<WebViewerModalProps> = ({ initialManifest, onClose }) => {
  const [manifest, setManifest] = useState<WebProjectManifest>(initialManifest);
  const [dropboxUrl, setDropboxUrl] = useState('');
  const [diag, setDiag] = useState<{
    kind: 'info' | 'ok' | 'error';
    message: string;
    normalizedUrl?: string;
  }>({
    kind: 'ok',
    message: `Loaded current project manifest "${initialManifest.projectName}" (${initialManifest.layers.length} vector layers).`,
  });

  const [basemapId, setBasemapId] = useState<string>('usgs-us-topo');
  const [layerVis, setLayerVis] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(initialManifest.layers.map((l) => [l.id, l.visible]))
  );
  const [center, setCenter] = useState<LonLat>(initialManifest.center);
  const [zoom, setZoom] = useState<number>(initialManifest.zoom);
  const [inspected, setInspected] = useState<{ layerName: string; feature: GeoFeature } | null>(null);
  const [tileTick, setTileTick] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const panRef = useRef<{ x: number; y: number; startCenter: LonLat } | null>(null);

  const selectedBasemap =
    ONLINE_LAYER_CATALOG.find((b) => b.id === basemapId) ?? ONLINE_LAYER_CATALOG[0];

  // Build renderable GISLayers from the loaded WebProjectManifest
  const viewerLayers: GISLayer[] = [
    ...manifest.layers.map((ml) => ({
      id: ml.id,
      name: ml.name,
      kind: 'vector' as const,
      group: 'Manifest',
      visible: layerVis[ml.id] ?? ml.visible,
      opacity: ml.opacity,
      blendMode: 'source-over' as const,
      crs: manifest.crs,
      format: 'Web Manifest GeoJSON',
      geometryType: ml.geometryType,
      symbology: ml.symbology,
      features: (ml.inlineGeoJSON?.features ?? []).map((f) => ({
        id: f.id,
        geometry: f.geometry,
        properties: f.properties,
      })),
    })),
    {
      id: 'viewer-basemap',
      name: selectedBasemap.name,
      kind: 'xyz',
      group: 'Basemap',
      visible: true,
      opacity: 1,
      blendMode: 'source-over',
      crs: 'EPSG:3857',
      format: 'XYZ',
      sourceUrl: selectedBasemap.url,
      attribution: selectedBasemap.attribution,
      metadata: {
        fallbackStyle: selectedBasemap.fallbackStyle,
        maxNativeZoom: String(selectedBasemap.maxNativeZoom),
        ...(selectedBasemap.overlayUrls && selectedBasemap.overlayUrls.length > 0
          ? { overlayUrls: JSON.stringify(selectedBasemap.overlayUrls) }
          : {}),
      },
    },
  ];

  const handleLoadUrl = async () => {
    const { normalized, wasDropbox, notes } = normalizeDropboxUrl(dropboxUrl);
    if (!normalized) return;

    setDiag({ kind: 'info', normalizedUrl: normalized, message: 'Fetching remote manifest JSON...' });
    try {
      const resp = await fetch(normalized);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
      }
      const parsed = (await resp.json()) as WebProjectManifest;
      if (!parsed.layers || !Array.isArray(parsed.layers)) {
        throw new Error('JSON does not match TopoPress WebProjectManifest schema v1.0.');
      }
      setManifest(parsed);
      setCenter(parsed.center ?? initialManifest.center);
      setZoom(parsed.zoom ?? 13);
      setLayerVis(Object.fromEntries(parsed.layers.map((l) => [l.id, l.visible])));
      setDiag({
        kind: 'ok',
        normalizedUrl: normalized,
        message: `Loaded "${parsed.projectName}" (${parsed.layers.length} layers)${wasDropbox ? ` · ${notes.join('; ')}` : ''}`,
      });
    } catch (err) {
      setDiag({
        kind: 'error',
        normalizedUrl: normalized,
        message: `Fetch/CORS Diagnostic: ${err instanceof Error ? err.message : 'Network error'}. Ensure Dropbox link has "Anyone with link can view" and uses raw=1 / dl.dropboxusercontent.com.`,
      });
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = 740;
    const h = 480;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    renderMapScene(ctx, {
      layers: viewerLayers,
      vp: { center, zoom, width: w, height: h },
      crs: manifest.crs,
      units: 'imperial',
      isDarkTheme: false,
      offlineMode: false,
      showGraticule: true,
      showScaleBar: true,
      showNorthArrow: true,
      selectedFeatureIds: inspected ? new Set([inspected.feature.id]) : undefined,
      onTileLoaded: () => setTileTick((t) => t + 1),
    });
  }, [viewerLayers, center, zoom, manifest.crs, inspected, tileTick]);

  const vp: MapViewportState = { center, zoom, width: 740, height: 480 };

  const handleCanvasClick = (e: React.MouseEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / rect.width) * 740;
    const sy = ((e.clientY - rect.top) / rect.height) * 480;

    for (const l of viewerLayers) {
      if (!l.visible || l.kind !== 'vector' || !l.features) continue;
      for (const f of l.features) {
        if (f.geometry.type === 'Point') {
          const [px, py] = lonLatToScreen(f.geometry.coordinates as LonLat, vp);
          if (Math.hypot(px - sx, py - sy) < 14) {
            setInspected({ layerName: l.name, feature: f });
            return;
          }
        } else if (f.geometry.type === 'Polygon') {
          const ring = (f.geometry.coordinates as LonLat[][])[0] ?? [];
          const pts = ring.map((p) => lonLatToScreen(p, vp));
          let inside = false;
          for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            const [xi, yi] = pts[i];
            const [xj, yj] = pts[j];
            if (yi > sy !== yj > sy && sx < ((xj - xi) * (sy - yi)) / (yj - yi + 1e-9) + xi) {
              inside = !inside;
            }
          }
          if (inside) {
            setInspected({ layerName: l.name, feature: f });
            return;
          }
        }
      }
    }
    setInspected(null);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-5xl h-[86vh] flex flex-col rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 shadow-2xl overflow-hidden">
        <div className="px-4 py-2.5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230]">
          <div className="flex items-center gap-2">
            <Compass className="w-4 h-4 text-emerald-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Companion GitHub Pages Web Viewer (/web-viewer) — Dropbox Manifest Preview
            </h2>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-slate-500 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Dropbox URL bar & CORS normalization diagnostics */}
        <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 space-y-1.5">
          <div className="flex items-center gap-2">
            <Link2 className="w-4 h-4 text-slate-400 shrink-0" />
            <input
              type="text"
              value={dropboxUrl}
              onChange={(e) => setDropboxUrl(e.target.value)}
              placeholder="Paste Dropbox share link (?dl=0) or raw manifest URL..."
              className="flex-1 px-2.5 py-1.5 text-xs font-mono rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
            />
            <button
              type="button"
              onClick={handleLoadUrl}
              className="px-3.5 py-1.5 text-xs font-semibold rounded bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap"
            >
              Normalize & Load
            </button>
          </div>

          <div
            className={`text-[11px] flex items-center gap-1.5 ${
              diag.kind === 'error'
                ? 'text-rose-500'
                : diag.kind === 'ok'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-500'
            }`}
          >
            {diag.kind === 'error' ? (
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="truncate">{diag.message}</span>
          </div>
        </div>

        {/* Main Viewer Body */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <div className="w-[260px] shrink-0 border-r border-slate-200 dark:border-slate-800 p-3 overflow-y-auto space-y-4 text-xs">
            <div className="space-y-1.5">
              <label className="font-semibold text-slate-800 dark:text-slate-100 block">
                Basemap Switcher
              </label>
              <select
                value={basemapId}
                onChange={(e) => setBasemapId(e.target.value)}
                className="w-full px-2 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
              >
                {ONLINE_LAYER_CATALOG.filter(
                  (b) => b.kind === 'xyz' && b.fallbackStyle !== 'labels-overlay'
                ).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-800 dark:text-slate-100">
                  Vector Layers ({manifest.layers.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCenter(manifest.center);
                    setZoom(manifest.zoom);
                  }}
                  className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center gap-0.5 hover:underline"
                >
                  <Maximize2 className="w-3 h-3" />
                  <span>Zoom Extent</span>
                </button>
              </div>
              <div className="space-y-1">
                {manifest.layers.map((l) => {
                  const vis = layerVis[l.id] ?? l.visible;
                  return (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => setLayerVis((p) => ({ ...p, [l.id]: !vis }))}
                      className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-800 flex items-center justify-between hover:bg-slate-50 dark:hover:bg-slate-800/40"
                    >
                      <span className="truncate">{l.name}</span>
                      {vis ? (
                        <Eye className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <EyeOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
              <div className="font-semibold text-slate-800 dark:text-slate-100">
                Attribute Inspector
              </div>
              {!inspected ? (
                <p className="text-[11px] text-slate-500">
                  Click any parcel or benchmark on the preview map to inspect attributes.
                </p>
              ) : (
                <div className="border border-slate-200 dark:border-slate-800 rounded divide-y divide-slate-200 dark:divide-slate-800 text-[11px]">
                  <div className="px-2 py-1 bg-slate-100 dark:bg-slate-900 font-semibold">
                    {inspected.layerName}
                  </div>
                  {Object.entries(inspected.feature.properties).map(([k, v]) => (
                    <div key={k} className="px-2 py-1 flex justify-between gap-2">
                      <span className="font-mono text-slate-500">{k}</span>
                      <span className="font-medium truncate">{String(v ?? '')}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Interactive Viewer Map */}
          <div className="flex-1 bg-slate-200 dark:bg-[#0b0f14] flex items-center justify-center p-4 overflow-hidden">
            <canvas
              ref={canvasRef}
              onClick={handleCanvasClick}
              onMouseDown={(e) => {
                panRef.current = { x: e.clientX, y: e.clientY, startCenter: center };
              }}
              onMouseMove={(e) => {
                if (!panRef.current) return;
                const dx = e.clientX - panRef.current.x;
                const dy = e.clientY - panRef.current.y;
                setCenter(
                  screenToLonLat(370 - dx, 240 - dy, {
                    center: panRef.current.startCenter,
                    zoom,
                    width: 740,
                    height: 480,
                  })
                );
              }}
              onMouseUp={() => {
                panRef.current = null;
              }}
              onWheel={(e) => {
                e.preventDefault();
                const delta = e.deltaY < 0 ? 0.4 : -0.4;
                const nextZoom = Math.max(2, Math.min(22, Number((zoom + delta).toFixed(2))));
                if (nextZoom === zoom) return;
                const rect = canvasRef.current?.getBoundingClientRect();
                if (rect && rect.width > 0 && rect.height > 0) {
                  const sx = ((e.clientX - rect.left) / rect.width) * 740;
                  const sy = ((e.clientY - rect.top) / rect.height) * 480;
                  setCenter(zoomViewportAroundScreenPoint(sx, sy, nextZoom, vp));
                }
                setZoom(nextZoom);
              }}
              className="w-full h-full object-contain rounded border border-slate-400 dark:border-slate-700 cursor-grab active:cursor-grabbing bg-white"
            />
          </div>
        </div>
      </div>
    </div>
  );
};
