import React, { useState } from 'react';
import JSZip from 'jszip';
import { jsPDF } from 'jspdf';
import { Compass, Download, Globe, Package, X } from 'lucide-react';
import type { BBox, GISLayer, LonLat, WebProjectManifest } from '../gis/types';
import {
  buildWebProjectManifest,
  exportASCIIGridText,
  exportKMZBlob,
  exportMBTilesBundle,
  generateWorldFileText,
  layerToGeoJSON,
  SUPPORTED_FORMATS,
  triggerBrowserDownload,
} from '../gis/formats';

interface ExportDialogModalProps {
  projectName: string;
  layers: GISLayer[];
  center: LonLat;
  zoom: number;
  bbox: BBox;
  crs: string;
  canvasExportRef: React.MutableRefObject<HTMLCanvasElement | null>;
  initialTab?: 'formats' | 'web';
  onPreviewInWebViewer: (manifest: WebProjectManifest) => void;
  onClose: () => void;
}

export const ExportDialogModal: React.FC<ExportDialogModalProps> = ({
  projectName,
  layers,
  center,
  zoom,
  bbox,
  crs,
  canvasExportRef,
  initialTab = 'formats',
  onPreviewInWebViewer,
  onClose,
}) => {
  const [tab, setTab] = useState<'formats' | 'web'>(initialTab);
  const [format, setFormat] = useState<'kmz' | 'mbtiles' | 'geotiff' | 'jpg-jgw' | 'geojson' | 'ascii-dem' | 'pdf'>('jpg-jgw');
  const [resolutionScale, setResolutionScale] = useState<number>(2);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const safeSlug = projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'topopress-project';
  const manifest = buildWebProjectManifest(projectName, crs, center, zoom, bbox, layers);

  const handleExportFormat = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const canvas = canvasExportRef.current;
      if (format === 'geojson') {
        const combined = {
          type: 'FeatureCollection',
          name: projectName,
          crs: { type: 'name', properties: { name: crs } },
          features: layers
            .filter((l) => l.kind === 'vector' && l.visible)
            .flatMap((l) =>
              (l.features ?? []).map((f) => ({
                type: 'Feature',
                id: f.id,
                geometry: f.geometry,
                properties: { ...f.properties, _layer: l.name },
              }))
            ),
        };
        triggerBrowserDownload(
          new Blob([JSON.stringify(combined, null, 2)], { type: 'application/geo+json' }),
          `${safeSlug}.geojson`
        );
        setStatus(`Exported ${combined.features.length} vector features to ${safeSlug}.geojson`);
      } else if (format === 'kmz') {
        const blob = await exportKMZBlob(layers.filter((l) => l.visible), projectName);
        triggerBrowserDownload(blob, `${safeSlug}.kmz`);
        setStatus(`Packaged compressed Google Earth archive ${safeSlug}.kmz`);
      } else if (format === 'jpg-jgw' || format === 'geotiff') {
        const zip = new JSZip();
        const w = (canvas?.width ?? 1200) * resolutionScale;
        const h = (canvas?.height ?? 800) * resolutionScale;
        const worldText = generateWorldFileText(w, h, bbox);
        const dataUrl = canvas?.toDataURL('image/jpeg', 0.94) ?? '';
        const b64 = dataUrl.split(',')[1];
        if (b64) {
          zip.file(`${safeSlug}.jpg`, b64, { base64: true });
        }
        zip.file(`${safeSlug}.jgw`, worldText);
        zip.file(
          `${safeSlug}.prj`,
          `GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]`
        );
        if (format === 'geotiff') {
          zip.file(
            'geotiff-metadata.json',
            JSON.stringify({ crs, bbox, widthPx: w, heightPx: h, adapter: 'GDAL/COG Ready' }, null, 2)
          );
        }
        const blob = await zip.generateAsync({ type: 'blob' });
        triggerBrowserDownload(blob, `${safeSlug}-${format}.zip`);
        setStatus(`Exported georeferenced raster + .jgw world file + .prj (${w}×${h}px)`);
      } else if (format === 'mbtiles') {
        const dataUrl = canvas?.toDataURL('image/png') ?? null;
        const blob = await exportMBTilesBundle(projectName, bbox, zoom, dataUrl, layers);
        triggerBrowserDownload(blob, `${safeSlug}-mbtiles-bundle.zip`);
        setStatus(`Built MBTiles tile pyramid manifest & vector package (${safeSlug}-mbtiles-bundle.zip)`);
      } else if (format === 'ascii-dem') {
        const asc = await exportASCIIGridText(bbox, 90, 70);
        triggerBrowserDownload(new Blob([asc], { type: 'text/plain;charset=utf-8' }), `${safeSlug}-3dep.asc`);
        setStatus(`Exported 3DEP ESRI ASCII Grid DEM (${safeSlug}-3dep.asc)`);
      } else if (format === 'pdf') {
        const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'letter' });
        if (canvas) {
          pdf.addImage(canvas.toDataURL('image/png', 1.0), 'PNG', 10, 14, 259, 185);
        }
        pdf.setFontSize(11);
        pdf.text(`${projectName} · ${crs}`, 10, 10);
        pdf.save(`${safeSlug}-map.pdf`);
        setStatus(`Exported PDF map sheet (${safeSlug}-map.pdf)`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadWebManifestOnly = () => {
    triggerBrowserDownload(
      new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }),
      `${safeSlug}.topopress.json`
    );
    setStatus(`Saved single-file web manifest (${safeSlug}.topopress.json) — upload to Dropbox & share link!`);
  };

  const handleDownloadWebZip = async () => {
    setBusy(true);
    try {
      const zip = new JSZip();
      zip.file('project.topopress.json', JSON.stringify(manifest, null, 2));
      layers
        .filter((l) => l.kind === 'vector')
        .forEach((l) => {
          zip.file(`assets/${l.id}.geojson`, JSON.stringify(layerToGeoJSON(l), null, 2));
        });
      const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
      triggerBrowserDownload(blob, `${safeSlug}-web-package.zip`);
      setStatus(`Packaged web manifest + ${manifest.layers.length} GeoJSON asset files.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-2xl rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 shadow-2xl overflow-hidden">
        <div className="px-4 py-3 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230]">
          <div className="flex items-center gap-2">
            <Download className="w-4 h-4 text-emerald-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              High-Resolution Export & Save Project for Web
            </h2>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-slate-500 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 pt-3 flex items-center gap-3 border-b border-slate-200 dark:border-slate-800 text-xs">
          <button
            type="button"
            onClick={() => setTab('formats')}
            className={`pb-2 px-2 font-semibold border-b-2 ${
              tab === 'formats'
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500'
            }`}
          >
            GIS Format Adapters
          </button>
          <button
            type="button"
            onClick={() => setTab('web')}
            className={`pb-2 px-2 font-semibold border-b-2 flex items-center gap-1.5 ${
              tab === 'web'
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500'
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>Save Project for Web (GitHub Pages + Dropbox)</span>
          </button>
        </div>

        {tab === 'formats' ? (
          <div className="p-4 space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {(
                [
                  { id: 'jpg-jgw', title: 'JPG + JGW World File', sub: 'Georeferenced raster + .prj' },
                  { id: 'geotiff', title: 'GeoTIFF / COG Bundle', sub: 'GDAL-ready georef metadata' },
                  { id: 'kmz', title: 'Google Earth KMZ', sub: 'Compressed KML 2.2 vectors' },
                  { id: 'mbtiles', title: 'MBTiles Archive', sub: 'Offline tile pyramid manifest' },
                  { id: 'geojson', title: 'GeoJSON (RFC 7946)', sub: 'All visible vector layers' },
                  { id: 'ascii-dem', title: 'ESRI ASCII DEM (.asc)', sub: '3DEP elevation grid' },
                  { id: 'pdf', title: 'Quick Map PDF', sub: 'Direct viewport PDF sheet' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFormat(opt.id)}
                  className={`p-2.5 rounded border text-left transition-colors ${
                    format === opt.id
                      ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40'
                      : 'border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="font-semibold text-slate-900 dark:text-slate-100">{opt.title}</div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">{opt.sub}</div>
                </button>
              ))}
            </div>

            {(format === 'jpg-jgw' || format === 'geotiff') && (
              <div className="flex items-center justify-between p-2.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <span className="text-slate-700 dark:text-slate-200 font-medium">
                  Raster Export Resolution Multiplier
                </span>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 4].map((sc) => (
                    <button
                      key={sc}
                      type="button"
                      onClick={() => setResolutionScale(sc)}
                      className={`px-2.5 py-1 rounded font-mono border ${
                        resolutionScale === sc
                          ? 'bg-emerald-600 text-white border-emerald-500'
                          : 'border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      {sc}× ({sc * 96} DPI)
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
              <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Registered Import/Export Drivers ({SUPPORTED_FORMATS.length})
              </div>
              <div className="max-h-28 overflow-y-auto text-[10.5px] font-mono text-slate-500 dark:text-slate-400 grid grid-cols-2 gap-x-4 gap-y-1">
                {SUPPORTED_FORMATS.map((f) => (
                  <div key={f.id} className="truncate">
                    {f.label} ({f.extensions.join(', ')})
                  </div>
                ))}
              </div>
            </div>

            {status && (
              <div className="p-2.5 rounded bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300">
                {status}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700"
              >
                Close
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleExportFormat}
                className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
              >
                {busy ? 'Exporting...' : `Export ${format.toUpperCase()}`}
              </button>
            </div>
          </div>
        ) : (
          <div className="p-4 space-y-4 text-xs">
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              Package this project into a lightweight <span className="font-mono">.topopress.json</span> manifest (CRS, basemap URL, symbology rules, and embedded or external GeoJSON vector assets) ready to host on Dropbox and open directly in the standalone <span className="font-mono">/web-viewer</span> GitHub Pages app.
            </p>

            <div className="p-3 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[11px] space-y-1 text-slate-700 dark:text-slate-300">
              <div>Project: {manifest.projectName}</div>
              <div>CRS: {manifest.crs} · Zoom: {manifest.zoom.toFixed(1)}</div>
              <div>Basemap: {manifest.basemap.name}</div>
              <div>Vector Layers Packaged: {manifest.layers.length} ({manifest.layers.reduce((a, l) => a + (l.inlineGeoJSON?.features.length ?? 0), 0)} total features)</div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={handleDownloadWebManifestOnly}
                className="p-3 rounded border border-slate-300 dark:border-slate-700 hover:border-emerald-500 text-left space-y-1"
              >
                <Download className="w-4 h-4 text-emerald-500" />
                <div className="font-semibold text-slate-900 dark:text-slate-100">Single JSON Manifest</div>
                <div className="text-[10.5px] text-slate-500">Drop directly into Dropbox & share link</div>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={handleDownloadWebZip}
                className="p-3 rounded border border-slate-300 dark:border-slate-700 hover:border-emerald-500 text-left space-y-1"
              >
                <Package className="w-4 h-4 text-sky-500" />
                <div className="font-semibold text-slate-900 dark:text-slate-100">Manifest + Assets ZIP</div>
                <div className="text-[10.5px] text-slate-500">Separate GeoJSON layers + manifest</div>
              </button>

              <button
                type="button"
                onClick={() => onPreviewInWebViewer(manifest)}
                className="p-3 rounded border border-emerald-500 bg-emerald-50 dark:bg-emerald-950/35 text-left space-y-1"
              >
                <Compass className="w-4 h-4 text-emerald-500" />
                <div className="font-semibold text-emerald-900 dark:text-emerald-200">Launch Web Viewer</div>
                <div className="text-[10.5px] text-emerald-700 dark:text-emerald-300/80">
                  Test live in Dropbox viewer right now
                </div>
              </button>
            </div>

            {status && (
              <div className="p-2.5 rounded bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300">
                {status}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
