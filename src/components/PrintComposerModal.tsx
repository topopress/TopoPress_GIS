import React, { useEffect, useRef, useState } from 'react';
import { jsPDF } from 'jspdf';
import { FileDown, Printer, X } from 'lucide-react';
import type { GISLayer, LonLat, PrintLayoutConfig, UnitsSystem } from '../gis/types';
import { renderMapScene } from '../gis/mapRenderer';
import { zoomToScaleDenominator } from '../gis/crs';

interface PrintComposerModalProps {
  projectName: string;
  layers: GISLayer[];
  center: LonLat;
  zoom: number;
  crs: string;
  units: UnitsSystem;
  offlineMode: boolean;
  onClose: () => void;
}

const PAPER_SIZES_MM: Record<PrintLayoutConfig['paperSize'], [number, number]> = {
  Letter: [215.9, 279.4],
  Legal: [215.9, 355.6],
  Tabloid: [279.4, 431.8],
  A4: [210, 297],
  A3: [297, 420],
  A2: [420, 594],
  A1: [594, 841],
  Custom: [250, 350],
};

const PRESET_SCALES = [6000, 12000, 24000, 50000, 100000];

export const PrintComposerModal: React.FC<PrintComposerModalProps> = ({
  projectName,
  layers,
  center,
  zoom,
  crs,
  units,
  offlineMode,
  onClose,
}) => {
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);

  const [config, setConfig] = useState<PrintLayoutConfig>({
    title: projectName,
    subtitle: 'Buchanan County, VA · USGS 3DEP Topographic Sheet',
    author: 'TopoPress GIS Cartography',
    paperSize: 'Letter',
    customWidthMm: 250,
    customHeightMm: 350,
    orientation: 'landscape',
    scaleDenominator: zoomToScaleDenominator(center[1], zoom),
    dpi: 300,
    showTitleBlock: true,
    showGraticule: true,
    showScaleBar: true,
    showNorthArrow: true,
    showLegend: true,
    visibleLayerIds: layers.filter((l) => l.visible).map((l) => l.id),
  });

  const [exporting, setExporting] = useState(false);

  const getPaperDimsMm = (): [number, number] => {
    const [w, h] =
      config.paperSize === 'Custom'
        ? [config.customWidthMm, config.customHeightMm]
        : PAPER_SIZES_MM[config.paperSize];
    return config.orientation === 'landscape' ? [Math.max(w, h), Math.min(w, h)] : [Math.min(w, h), Math.max(w, h)];
  };

  const layoutLayers = layers.map((l) => ({
    ...l,
    visible: config.visibleLayerIds.includes(l.id),
  }));

  const visibleLegendLayers = layoutLayers.filter((l) => l.visible);

  // Convert desired print scale denominator to effective render zoom
  const currentScale = zoomToScaleDenominator(center[1], zoom);
  const scaleZoomOffset = Math.log2(Math.max(0.1, currentScale / Math.max(500, config.scaleDenominator)));
  const effectiveZoom = Math.max(4, Math.min(18, zoom + scaleZoomOffset));

  // Render live composed print sheet preview onto canvas
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const [mmW, mmH] = getPaperDimsMm();
    const pxPerMm = 3.2;
    const cw = Math.round(mmW * pxPerMm);
    const ch = Math.round(mmH * pxPerMm);
    canvas.width = cw;
    canvas.height = ch;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Paper background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);

    const margin = 28;
    const headerH = config.showTitleBlock ? 54 : 0;
    const legendW = config.showLegend ? 185 : 0;

    const mapX = margin;
    const mapY = margin + headerH;
    const mapW = cw - margin * 2 - (config.showLegend ? legendW + 14 : 0);
    const mapH = ch - margin * 2 - headerH;

    // Title & Metadata block
    if (config.showTitleBlock) {
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 18px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(config.title, margin, margin + 18);
      ctx.fillStyle = '#475569';
      ctx.font = '400 11px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(config.subtitle, margin, margin + 36);

      ctx.textAlign = 'right';
      ctx.font = '600 10px "IBM Plex Mono", monospace';
      ctx.fillStyle = '#0f172a';
      ctx.fillText(
        `SCALE 1:${config.scaleDenominator.toLocaleString()} · ${crs}`,
        cw - margin,
        margin + 18
      );
      ctx.fillStyle = '#64748b';
      ctx.fillText(
        `${config.paperSize} (${config.orientation}) · ${new Date().toLocaleDateString()} · ${config.author}`,
        cw - margin,
        margin + 36
      );
      ctx.textAlign = 'left';

      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(margin, margin + 45);
      ctx.lineTo(cw - margin, margin + 45);
      ctx.stroke();
    }

    // Render clipped map frame
    ctx.save();
    ctx.beginPath();
    ctx.rect(mapX, mapY, mapW, mapH);
    ctx.clip();
    ctx.translate(mapX, mapY);

    renderMapScene(ctx, {
      layers: layoutLayers,
      vp: { center, zoom: effectiveZoom, width: mapW, height: mapH },
      crs,
      units,
      isDarkTheme: false,
      offlineMode,
      showGraticule: config.showGraticule,
      showScaleBar: config.showScaleBar,
      showNorthArrow: config.showNorthArrow,
      highRes: true,
    });
    ctx.restore();

    // Crisp neatline border around map frame
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(mapX, mapY, mapW, mapH);

    // Dynamic Legend Panel (reflects ONLY visible layout layers & their active symbology)
    if (config.showLegend) {
      const lx = mapX + mapW + 14;
      const ly = mapY;
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(lx, ly, legendW, mapH);
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1;
      ctx.strokeRect(lx, ly, legendW, mapH);

      ctx.fillStyle = '#0f172a';
      ctx.font = '700 12px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('LEGEND', lx + 12, ly + 22);

      ctx.strokeStyle = '#cbd5e1';
      ctx.beginPath();
      ctx.moveTo(lx + 12, ly + 30);
      ctx.lineTo(lx + legendW - 12, ly + 30);
      ctx.stroke();

      let curY = ly + 46;
      for (const layer of visibleLegendLayers) {
        if (curY > ly + mapH - 24) break;
        ctx.fillStyle = '#0f172a';
        ctx.font = '600 10.5px "Plus Jakarta Sans", sans-serif';
        ctx.fillText(layer.name.slice(0, 24), lx + 12, curY);
        curY += 14;

        if (layer.kind === 'vector' && layer.symbology) {
          if (layer.symbology.mode !== 'single' && layer.symbology.rules.length > 0) {
            for (const rule of layer.symbology.rules) {
              if (curY > ly + mapH - 14) break;
              drawLegendSwatch(ctx, lx + 14, curY - 6, layer.geometryType, rule.strokeColor, rule.fillColor, rule.strokeWidth);
              ctx.fillStyle = '#334155';
              ctx.font = '400 9.5px "Plus Jakarta Sans", sans-serif';
              ctx.fillText(rule.label.slice(0, 22), lx + 34, curY);
              curY += 14;
            }
          } else {
            drawLegendSwatch(
              ctx,
              lx + 14,
              curY - 6,
              layer.geometryType,
              layer.symbology.strokeColor,
              layer.symbology.fillColor,
              layer.symbology.strokeWidth
            );
            ctx.fillStyle = '#334155';
            ctx.font = '400 9.5px "Plus Jakarta Sans", sans-serif';
            ctx.fillText(`${layer.geometryType} (${layer.features?.length ?? 0})`, lx + 34, curY);
            curY += 15;
          }
        } else if (layer.kind === 'raster') {
          ctx.fillStyle = '#94a3b8';
          ctx.fillRect(lx + 14, curY - 9, 14, 9);
          ctx.fillStyle = '#334155';
          ctx.font = '400 9.5px "Plus Jakarta Sans", sans-serif';
          ctx.fillText(`Shader: ${layer.rasterShader?.mode ?? 'DEM'}`, lx + 34, curY);
          curY += 15;
        } else {
          ctx.fillStyle = '#cbd5e1';
          ctx.fillRect(lx + 14, curY - 9, 14, 9);
          ctx.fillStyle = '#334155';
          ctx.font = '400 9.5px "Plus Jakarta Sans", sans-serif';
          ctx.fillText(layer.format, lx + 34, curY);
          curY += 15;
        }
        curY += 6;
      }
    }
  }, [config, layers, center, effectiveZoom, crs, units, offlineMode]);

  const handleExportPDF = () => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    setExporting(true);
    try {
      const [mmW, mmH] = getPaperDimsMm();
      const pdf = new jsPDF({
        orientation: config.orientation,
        unit: 'mm',
        format: [mmW, mmH],
      });
      const imgData = canvas.toDataURL('image/png', 1.0);
      pdf.addImage(imgData, 'PNG', 0, 0, mmW, mmH);
      const safeName = config.title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      pdf.save(`${safeName}-${config.paperSize}-${config.orientation}.pdf`);
    } finally {
      setExporting(false);
    }
  };

  const toggleLayoutLayer = (id: string) => {
    setConfig((prev) => ({
      ...prev,
      visibleLayerIds: prev.visibleLayerIds.includes(id)
        ? prev.visibleLayerIds.filter((x) => x !== id)
        : [...prev.visibleLayerIds, id],
    }));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
      <div className="w-full max-w-6xl h-[88vh] flex flex-col rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-4 py-2.5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230] shrink-0">
          <div className="flex items-center gap-2">
            <Printer className="w-4 h-4 text-emerald-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Quick Map Layout & Print Composer
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={exporting}
              onClick={handleExportPDF}
              className="px-3.5 py-1.5 text-xs font-semibold rounded bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5"
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>{exporting ? 'Writing PDF...' : 'Export Print-Ready PDF'}</span>
            </button>
            <button type="button" onClick={onClose} className="p-1 text-slate-500 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body: Left Controls + Right Live Sheet Preview */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <div className="w-[310px] shrink-0 overflow-y-auto p-4 space-y-4 border-r border-slate-200 dark:border-slate-800 text-xs">
            {/* Page Setup */}
            <div className="space-y-2">
              <h3 className="font-semibold text-slate-800 dark:text-slate-100">Paper & Scale</h3>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-500">Paper Size</span>
                  <select
                    value={config.paperSize}
                    onChange={(e) =>
                      setConfig({ ...config, paperSize: e.target.value as PrintLayoutConfig['paperSize'] })
                    }
                    className="w-full px-2 py-1 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                  >
                    {Object.keys(PAPER_SIZES_MM).map((ps) => (
                      <option key={ps} value={ps}>
                        {ps}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-500">Orientation</span>
                  <select
                    value={config.orientation}
                    onChange={(e) =>
                      setConfig({ ...config, orientation: e.target.value as 'landscape' | 'portrait' })
                    }
                    className="w-full px-2 py-1 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                  >
                    <option value="landscape">Landscape</option>
                    <option value="portrait">Portrait</option>
                  </select>
                </label>
              </div>

              {config.paperSize === 'Custom' && (
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-500">Width (mm)</span>
                    <input
                      type="number"
                      value={config.customWidthMm}
                      onChange={(e) => setConfig({ ...config, customWidthMm: Number(e.target.value) })}
                      className="w-full px-2 py-1 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-500">Height (mm)</span>
                    <input
                      type="number"
                      value={config.customHeightMm}
                      onChange={(e) => setConfig({ ...config, customHeightMm: Number(e.target.value) })}
                      className="w-full px-2 py-1 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono"
                    />
                  </label>
                </div>
              )}

              <div className="space-y-1">
                <span className="text-[11px] text-slate-500">Map Scale (1 : N)</span>
                <div className="flex flex-wrap gap-1 mb-1">
                  {PRESET_SCALES.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setConfig({ ...config, scaleDenominator: s })}
                      className={`px-1.5 py-0.5 rounded text-[10.5px] font-mono border ${
                        config.scaleDenominator === s
                          ? 'bg-emerald-600 text-white border-emerald-500'
                          : 'border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      1:{(s / 1000).toFixed(0)}k
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  min={500}
                  step={500}
                  value={config.scaleDenominator}
                  onChange={(e) => setConfig({ ...config, scaleDenominator: Number(e.target.value) })}
                  className="w-full px-2 py-1 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono tabular-nums"
                />
              </div>
            </div>

            {/* Title Block Metadata */}
            <div className="space-y-2 pt-3 border-t border-slate-200 dark:border-slate-800">
              <h3 className="font-semibold text-slate-800 dark:text-slate-100">Title & Map Elements</h3>
              <input
                type="text"
                value={config.title}
                onChange={(e) => setConfig({ ...config, title: e.target.value })}
                placeholder="Map Title"
                className="w-full px-2 py-1 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
              />
              <input
                type="text"
                value={config.subtitle}
                onChange={(e) => setConfig({ ...config, subtitle: e.target.value })}
                placeholder="Subtitle / Quadrangle"
                className="w-full px-2 py-1 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
              />
              <div className="space-y-1.5 pt-1">
                {(
                  [
                    ['showTitleBlock', 'Title & Metadata Block'],
                    ['showGraticule', `CRS Graticule Border (${crs})`],
                    ['showScaleBar', 'Dynamic Scale Bar'],
                    ['showNorthArrow', 'North Arrow'],
                    ['showLegend', 'Dynamic Symbology Legend'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config[key]}
                      onChange={(e) => setConfig({ ...config, [key]: e.target.checked })}
                      className="accent-emerald-600"
                    />
                    <span className="text-slate-700 dark:text-slate-200">{label}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Layout-Specific Layer Checklist */}
            <div className="space-y-1.5 pt-3 border-t border-slate-200 dark:border-slate-800">
              <h3 className="font-semibold text-slate-800 dark:text-slate-100">
                Layout Layers ({config.visibleLayerIds.length}/{layers.length})
              </h3>
              <p className="text-[10.5px] text-slate-500">
                Dynamic legend automatically updates to match checked layers.
              </p>
              <div className="space-y-1 max-h-44 overflow-y-auto pr-1">
                {layers.map((l) => (
                  <label
                    key={l.id}
                    className="flex items-center gap-2 py-1 px-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800/50 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={config.visibleLayerIds.includes(l.id)}
                      onChange={() => toggleLayoutLayer(l.id)}
                      className="accent-emerald-600"
                    />
                    <span className="truncate text-slate-700 dark:text-slate-200">{l.name}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>

          {/* Live Sheet Preview Canvas */}
          <div className="flex-1 bg-slate-200 dark:bg-[#0b0f14] overflow-auto flex items-center justify-center p-6">
            <canvas
              ref={previewCanvasRef}
              className="max-w-full max-h-full shadow-2xl border border-slate-400 dark:border-slate-700 bg-white"
            />
          </div>
        </div>
      </div>
    </div>
  );
};

function drawLegendSwatch(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  geom: GISLayer['geometryType'],
  stroke: string,
  fill: string,
  width: number
) {
  ctx.save();
  if (geom === 'Point') {
    ctx.beginPath();
    ctx.arc(x + 7, y + 3, 4, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  } else if (geom === 'LineString') {
    ctx.beginPath();
    ctx.moveTo(x, y + 3);
    ctx.lineTo(x + 14, y + 3);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(1.5, width);
    ctx.stroke();
  } else {
    ctx.fillStyle = `${fill}44`;
    ctx.fillRect(x, y - 2, 14, 10);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(x, y - 2, 14, 10);
  }
  ctx.restore();
}
