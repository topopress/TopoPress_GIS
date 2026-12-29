import React, { useState } from 'react';
import { Globe, Layers, Mountain, Sliders, Table2, X } from 'lucide-react';
import type { BlendMode, GISLayer, RasterShaderConfig, TerrainShaderMode, VectorSymbology } from '../gis/types';
import { BUILTIN_CRS_LIST } from '../gis/crs';

interface LayerPropertiesModalProps {
  layer: GISLayer;
  onSave: (id: string, patch: Partial<GISLayer>) => void;
  onOpenAttributeTable?: (id: string) => void;
  onClose: () => void;
}

const BLEND_MODES: Array<{ value: BlendMode; label: string }> = [
  { value: 'source-over', label: 'Normal' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'screen', label: 'Screen' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'darken', label: 'Darken' },
  { value: 'lighten', label: 'Lighten' },
];

const SHADER_MODES: Array<{ value: TerrainShaderMode; label: string }> = [
  { value: 'hypsometric', label: 'Hypsometric Tint' },
  { value: 'hillshade', label: 'Hillshade Relief' },
  { value: 'slope', label: 'Slope Analysis' },
  { value: 'aspect', label: 'Aspect Direction' },
  { value: 'elevation-band', label: 'Elevation Bands' },
];

export const LayerPropertiesModal: React.FC<LayerPropertiesModalProps> = ({
  layer,
  onSave,
  onOpenAttributeTable,
  onClose,
}) => {
  const [name, setName] = useState(layer.name);
  const [group, setGroup] = useState(layer.group);
  const [crs, setCrs] = useState(layer.crs);
  const [visible, setVisible] = useState(layer.visible);
  const [opacity, setOpacity] = useState(layer.opacity);
  const [blendMode, setBlendMode] = useState<BlendMode>(layer.blendMode);
  const [sourceUrl, setSourceUrl] = useState(layer.sourceUrl ?? '');
  const [wmsLayers, setWmsLayers] = useState(layer.wmsLayers ?? '');
  const [attribution, setAttribution] = useState(layer.attribution ?? '');

  const [symbology, setSymbology] = useState<VectorSymbology | undefined>(
    layer.symbology ? { ...layer.symbology } : undefined
  );
  const [rasterShader, setRasterShader] = useState<RasterShaderConfig | undefined>(
    layer.rasterShader ? { ...layer.rasterShader } : undefined
  );

  const propertyKeys = Array.from(
    new Set((layer.features ?? []).flatMap((f) => Object.keys(f.properties ?? {})))
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const patch: Partial<GISLayer> = {
      name: name.trim() || layer.name,
      group: group.trim() || 'Default',
      crs: crs.trim() || layer.crs,
      visible,
      opacity,
      blendMode,
    };
    if (layer.kind === 'xyz' || layer.kind === 'wms' || layer.kind === 'wmts') {
      patch.sourceUrl = sourceUrl.trim() || layer.sourceUrl;
      patch.attribution = attribution.trim();
      if (layer.kind === 'wms') {
        patch.wmsLayers = wmsLayers.trim();
      }
    }
    if (layer.kind === 'vector' && symbology) {
      patch.symbology = symbology;
    }
    if (layer.kind === 'raster' && rasterShader) {
      patch.rasterShader = rasterShader;
    }
    onSave(layer.id, patch);
    onClose();
  };

  const isOnline = layer.kind === 'xyz' || layer.kind === 'wms' || layer.kind === 'wmts';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
      >
        {/* Header */}
        <div className="px-4 py-3 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230]">
          <div className="flex items-center gap-2 min-w-0">
            {isOnline ? (
              <Globe className="w-4 h-4 text-sky-500 shrink-0" />
            ) : layer.kind === 'raster' ? (
              <Mountain className="w-4 h-4 text-amber-500 shrink-0" />
            ) : (
              <Sliders className="w-4 h-4 text-emerald-500 shrink-0" />
            )}
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              Layer Properties — {layer.name}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-4 overflow-y-auto text-xs">
          {/* General Metadata */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                General &amp; Coordinate System
              </h3>
              <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                {layer.kind.toUpperCase()} · {layer.format}
                {layer.kind === 'vector' ? ` · ${layer.features?.length ?? 0} features` : ''}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="block space-y-1 col-span-2">
                <span className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
                  Layer Name
                </span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
                  Group
                </span>
                <input
                  type="text"
                  value={group}
                  onChange={(e) => setGroup(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
                  Layer CRS
                </span>
                <select
                  value={crs}
                  onChange={(e) => setCrs(e.target.value)}
                  className="w-full px-2 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono"
                >
                  {!BUILTIN_CRS_LIST.some((c) => c.code === crs) && (
                    <option value={crs}>{crs}</option>
                  )}
                  {BUILTIN_CRS_LIST.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} — {c.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {/* Rendering / Compositing */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Rendering &amp; Compositing
            </h3>
            <div className="grid grid-cols-2 gap-3 items-center">
              <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={visible}
                  onChange={(e) => setVisible(e.target.checked)}
                  className="accent-emerald-600"
                />
                <span>Layer Visible</span>
              </label>

              <label className="flex items-center gap-2">
                <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0">Blend</span>
                <select
                  value={blendMode}
                  onChange={(e) => setBlendMode(e.target.value as BlendMode)}
                  className="flex-1 px-2 py-1 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  {BLEND_MODES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-slate-600 dark:text-slate-300">Opacity</span>
                <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {Math.round(opacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={opacity}
                onChange={(e) => setOpacity(Number(e.target.value))}
                className="w-full accent-emerald-600 h-1.5"
              />
            </div>
          </div>

          {/* Vector Symbology */}
          {layer.kind === 'vector' && symbology && (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Vector Symbology &amp; Labels
                </h3>
                {onOpenAttributeTable && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenAttributeTable(layer.id);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400 hover:underline"
                  >
                    <Table2 className="w-3.5 h-3.5" />
                    <span>Open Attribute Table</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="flex items-center justify-between p-2 rounded bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <span className="text-[11px] text-slate-600 dark:text-slate-300">Stroke Color</span>
                  <input
                    type="color"
                    value={symbology.strokeColor}
                    onChange={(e) => setSymbology({ ...symbology, strokeColor: e.target.value })}
                    className="w-6 h-5 bg-transparent cursor-pointer"
                  />
                </label>

                <label className="flex items-center justify-between p-2 rounded bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <span className="text-[11px] text-slate-600 dark:text-slate-300">Fill Color</span>
                  <input
                    type="color"
                    value={symbology.fillColor}
                    onChange={(e) => setSymbology({ ...symbology, fillColor: e.target.value })}
                    className="w-6 h-5 bg-transparent cursor-pointer"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-300">
                    Stroke Width ({symbology.strokeWidth} px)
                  </span>
                  <input
                    type="range"
                    min={0.5}
                    max={8}
                    step={0.5}
                    value={symbology.strokeWidth}
                    onChange={(e) =>
                      setSymbology({ ...symbology, strokeWidth: Number(e.target.value) })
                    }
                    className="w-full accent-emerald-600 h-1.5"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-300">
                    Fill Opacity ({Math.round(symbology.fillOpacity * 100)}%)
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={symbology.fillOpacity}
                    onChange={(e) =>
                      setSymbology({ ...symbology, fillOpacity: Number(e.target.value) })
                    }
                    className="w-full accent-emerald-600 h-1.5"
                  />
                </label>
              </div>

              <div className="flex items-center justify-between gap-3 pt-1">
                <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={Boolean(symbology.showLabels)}
                    onChange={(e) => setSymbology({ ...symbology, showLabels: e.target.checked })}
                    className="accent-emerald-600"
                  />
                  <span>Show Feature Labels</span>
                </label>
                {propertyKeys.length > 0 && (
                  <select
                    value={symbology.labelField ?? propertyKeys[0]}
                    onChange={(e) => setSymbology({ ...symbology, labelField: e.target.value })}
                    className="px-2 py-1 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 font-mono text-[11px]"
                  >
                    {propertyKeys.map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
          )}

          {/* Online Source Settings */}
          {isOnline && (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Online Service Endpoint
              </h3>
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
                  Service URL Template
                </span>
                <input
                  type="text"
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-[11px]"
                />
              </label>
              {layer.kind === 'wms' && (
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
                    WMS Layer Names
                  </span>
                  <input
                    type="text"
                    value={wmsLayers}
                    onChange={(e) => setWmsLayers(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-mono text-[11px]"
                  />
                </label>
              )}
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
                  Attribution
                </span>
                <input
                  type="text"
                  value={attribution}
                  onChange={(e) => setAttribution(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                />
              </label>
            </div>
          )}

          {/* Raster Shader Settings */}
          {layer.kind === 'raster' && rasterShader && (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Terrain Shader Settings
              </h3>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="block space-y-1 col-span-2">
                  <span className="text-[11px] text-slate-600 dark:text-slate-300">Shader Mode</span>
                  <select
                    value={rasterShader.mode}
                    onChange={(e) =>
                      setRasterShader({ ...rasterShader, mode: e.target.value as TerrainShaderMode })
                    }
                    className="w-full px-2 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    {SHADER_MODES.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-300">
                    Sun Azimuth ({rasterShader.azimuth}°)
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={360}
                    value={rasterShader.azimuth}
                    onChange={(e) =>
                      setRasterShader({ ...rasterShader, azimuth: Number(e.target.value) })
                    }
                    className="w-full accent-emerald-600 h-1.5"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-300">
                    Sun Altitude ({rasterShader.altitude}°)
                  </span>
                  <input
                    type="range"
                    min={5}
                    max={85}
                    value={rasterShader.altitude}
                    onChange={(e) =>
                      setRasterShader({ ...rasterShader, altitude: Number(e.target.value) })
                    }
                    className="w-full accent-emerald-600 h-1.5"
                  />
                </label>
              </div>
            </div>
          )}

          {/* Spatial Bounds Summary */}
          {layer.bounds && (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                <Layers className="w-3.5 h-3.5" />
                <span>Layer Extent (WGS84)</span>
              </div>
              <div className="p-2 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[10.5px] tabular-nums text-slate-600 dark:text-slate-300">
                W {layer.bounds.minLon.toFixed(5)}°, S {layer.bounds.minLat.toFixed(5)}° · E{' '}
                {layer.bounds.maxLon.toFixed(5)}°, N {layer.bounds.maxLat.toFixed(5)}°
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230] flex items-center justify-end gap-2 text-xs">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
          >
            Apply Properties
          </button>
        </div>
      </form>
    </div>
  );
};
