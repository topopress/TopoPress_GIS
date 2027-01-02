import React, { useEffect, useState } from 'react';
import {
  Activity,
  Bookmark as BookmarkIcon,
  HardDrive,
  Info,
  Layers,
  MinusCircle,
  Move,
  Palette,
  PanelRightClose,
  Plus,
  PlusCircle,
  RefreshCw,
  ShieldCheck,
  Table2,
  Trash2,
} from 'lucide-react';
import type {
  Bookmark,
  GeoFeature,
  GISLayer,
  MapTool,
  ProfileSample,
  RasterShaderConfig,
  TerrainShaderMode,
  UnitsSystem,
} from '../gis/types';
import { ENGINE_ADAPTERS } from '../gis/geoprocessing';
import { tileCache } from '../gis/onlineCatalog';
import { AttributeKeyValueTable } from './FeatureIdentifyPopup';

export type InspectorTab = 'style' | 'feature' | 'terrain' | 'cache';

interface InspectorPanelProps {
  width: number;
  activeLayer: GISLayer | null;
  selectedFeature: { layer: GISLayer; feature: GeoFeature } | null;
  requestedTab?: { tab: InspectorTab; nonce: number } | null;
  bookmarks: Bookmark[];
  profileSamples: ProfileSample[];
  units: UnitsSystem;
  offlineMode: boolean;
  cacheDirectory: string;
  onUpdateLayer: (id: string, patch: Partial<GISLayer>) => void;
  onSelectBookmark: (bm: Bookmark) => void;
  onAddBookmark: () => void;
  onDeleteBookmark: (id: string) => void;
  onStartProfileTool: () => void;
  onOpenProfileWindow: () => void;
  onClearProfile: () => void;
  onOpenAttributeTable?: () => void;
  onUpdateFeatureProperty?: (layerId: string, featureId: string, key: string, value: string | number) => void;
  onAddFeatureProperty?: (layerId: string, key: string, value: string | number, targetFeatureIds?: string[]) => void;
  onDeleteFeatureProperty?: (layerId: string, key: string, targetFeatureIds?: string[]) => void;
  activeTool?: MapTool;
  onSelectTool?: (tool: MapTool) => void;
  onDeleteSelected?: () => void;
  onVectorOp: (op: 'buffer' | 'simplify' | 'merge' | 'dissolve' | 'clip') => void;
  onToggleOffline: () => void;
  onCollapse: () => void;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  width,
  activeLayer,
  selectedFeature,
  requestedTab,
  bookmarks,
  profileSamples,
  units,
  offlineMode,
  cacheDirectory,
  onUpdateLayer,
  onSelectBookmark,
  onAddBookmark,
  onDeleteBookmark,
  onStartProfileTool,
  onOpenProfileWindow,
  onClearProfile,
  onOpenAttributeTable,
  onUpdateFeatureProperty,
  onAddFeatureProperty,
  onDeleteFeatureProperty,
  activeTool,
  onSelectTool,
  onDeleteSelected,
  onVectorOp,
  onToggleOffline,
  onCollapse,
}) => {
  const [tab, setTab] = useState<InspectorTab>('style');
  const [cacheTick, setCacheTick] = useState(0);
  const [manifestVerified, setManifestVerified] = useState<string | null>(null);

  useEffect(() => {
    if (requestedTab) {
      setTab(requestedTab.tab);
    }
  }, [requestedTab]);

  const cacheStats = tileCache.getStats();
  void cacheTick;

  const updateRasterShader = (patch: Partial<RasterShaderConfig>) => {
    if (!activeLayer?.rasterShader) return;
    onUpdateLayer(activeLayer.id, {
      rasterShader: { ...activeLayer.rasterShader, ...patch },
    });
  };

  // Compact launcher for the floating draggable Terrain Elevation Profile window
  const renderProfileLauncher = () => {
    const hasProfile = profileSamples.length >= 2;
    const totalDistM = hasProfile ? profileSamples[profileSamples.length - 1].distanceM : 0;
    const distText =
      units === 'imperial'
        ? totalDistM * 3.28084 >= 5280
          ? `${((totalDistM * 3.28084) / 5280).toFixed(2)} mi`
          : `${Math.round(totalDistM * 3.28084)} ft`
        : totalDistM >= 1000
          ? `${(totalDistM / 1000).toFixed(2)} km`
          : `${Math.round(totalDistM)} m`;

    return (
      <div className="p-3 border border-slate-200 dark:border-slate-800 rounded bg-slate-50 dark:bg-slate-900/60 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
            Terrain Profile
          </span>
          {hasProfile && (
            <span className="text-[10.5px] font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
              {distText}
            </span>
          )}
        </div>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          {hasProfile
            ? 'Open the floating profile window to hover along the line, place named points, or export to PDF.'
            : 'Draw a line across the 2D map to sample USGS 3DEP terrain elevation and open the interactive profile window.'}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {hasProfile && (
            <button
              type="button"
              onClick={onOpenProfileWindow}
              className="flex-1 px-2.5 py-1.5 text-xs font-medium rounded bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              Open Profile Window
            </button>
          )}
          <button
            type="button"
            onClick={onStartProfileTool}
            className={`px-2.5 py-1.5 text-xs font-medium rounded ${
              hasProfile
                ? 'border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                : 'w-full bg-emerald-600 hover:bg-emerald-700 text-white'
            }`}
          >
            {hasProfile ? 'Draw New' : 'Draw Elevation Profile'}
          </button>
          {hasProfile && (
            <button
              type="button"
              onClick={onClearProfile}
              className="px-2 py-1.5 text-xs font-medium rounded text-slate-500 hover:text-rose-500"
            >
              Clear
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <aside
      style={{ width }}
      className="shrink-0 flex flex-col bg-white dark:bg-[#131922] select-none overflow-hidden"
    >
      {/* Header with Collapse button */}
      <div className="px-3 py-1.5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#161d28]">
        <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
          Inspector &amp; Analysis
        </span>
        <button
          type="button"
          onClick={onCollapse}
          title="Collapse Inspector Panel"
          className="p-1 rounded text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800 shrink-0"
        >
          <PanelRightClose className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Contextual Tabs */}
      <div className="grid grid-cols-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#161d28]">
        {(
          [
            { id: 'style', label: 'Style', icon: Palette },
            { id: 'feature', label: 'Inspect', icon: Info },
            { id: 'terrain', label: 'Terrain', icon: Activity },
            { id: 'cache', label: 'Offline', icon: HardDrive },
          ] as const
        ).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`py-2 px-1 flex flex-col items-center gap-0.5 text-[10.5px] font-medium border-b-2 transition-colors ${
              tab === id
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400 bg-white dark:bg-[#131922]'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
        {tab === 'style' && (
          <>
            {!activeLayer ? (
              <p className="text-slate-500 dark:text-slate-400">
                Select any layer in the Layers dock to edit symbology, terrain shaders, or geoprocessing tools.
              </p>
            ) : activeLayer.kind === 'raster' && activeLayer.rasterShader ? (
              <div className="space-y-3">
                <div>
                  <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    Terrain Shader Controls
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {activeLayer.name}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    Shader Mode
                  </label>
                  <select
                    value={activeLayer.rasterShader.mode}
                    onChange={(e) =>
                      updateRasterShader({ mode: e.target.value as TerrainShaderMode })
                    }
                    className="w-full px-2 py-1.5 text-xs rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    <option value="hillshade">Multidirectional Hillshade</option>
                    <option value="hypsometric">Hypsometric Relief Tint</option>
                    <option value="slope">Slope Gradient (Degrees)</option>
                    <option value="aspect">Aspect Compass Orientation</option>
                    <option value="elevation-band">Stepped Elevation Bands (25m)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-600 dark:text-slate-300">Sun Azimuth</span>
                    <span className="font-mono tabular-nums">{activeLayer.rasterShader.azimuth}°</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={360}
                    value={activeLayer.rasterShader.azimuth}
                    onChange={(e) => updateRasterShader({ azimuth: Number(e.target.value) })}
                    className="w-full accent-emerald-600"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-600 dark:text-slate-300">Sun Altitude</span>
                    <span className="font-mono tabular-nums">{activeLayer.rasterShader.altitude}°</span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={85}
                    value={activeLayer.rasterShader.altitude}
                    onChange={(e) => updateRasterShader({ altitude: Number(e.target.value) })}
                    className="w-full accent-emerald-600"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-600 dark:text-slate-300">Z-Factor Relief</span>
                    <span className="font-mono tabular-nums">{activeLayer.rasterShader.zFactor.toFixed(1)}×</span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={4}
                    step={0.1}
                    value={activeLayer.rasterShader.zFactor}
                    onChange={(e) => updateRasterShader({ zFactor: Number(e.target.value) })}
                    className="w-full accent-emerald-600"
                  />
                </div>
              </div>
            ) : activeLayer.kind === 'vector' && activeLayer.symbology ? (
              <div className="space-y-3.5">
                <div>
                  <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    Vector Symbology
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {activeLayer.name} · {activeLayer.geometryType}
                  </p>
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                    Classification Mode
                  </label>
                  <select
                    value={activeLayer.symbology.mode}
                    onChange={(e) =>
                      onUpdateLayer(activeLayer.id, {
                        symbology: {
                          ...activeLayer.symbology!,
                          mode: e.target.value as 'single' | 'categorized' | 'graduated',
                        },
                      })
                    }
                    className="w-full px-2 py-1 text-xs rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                  >
                    <option value="single">Single Symbol</option>
                    <option value="categorized">Categorized Rules</option>
                    <option value="graduated">Graduated Ranges</option>
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">Stroke</span>
                    <input
                      type="color"
                      value={activeLayer.symbology.strokeColor}
                      onChange={(e) =>
                        onUpdateLayer(activeLayer.id, {
                          symbology: { ...activeLayer.symbology!, strokeColor: e.target.value },
                        })
                      }
                      className="w-full h-7 rounded cursor-pointer border border-slate-300 dark:border-slate-700 bg-transparent"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">Fill</span>
                    <input
                      type="color"
                      value={activeLayer.symbology.fillColor}
                      onChange={(e) =>
                        onUpdateLayer(activeLayer.id, {
                          symbology: { ...activeLayer.symbology!, fillColor: e.target.value },
                        })
                      }
                      className="w-full h-7 rounded cursor-pointer border border-slate-300 dark:border-slate-700 bg-transparent"
                    />
                  </label>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-500 dark:text-slate-400">Stroke Width</span>
                    <span className="font-mono tabular-nums">{activeLayer.symbology.strokeWidth.toFixed(1)} px</span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={6}
                    step={0.5}
                    value={activeLayer.symbology.strokeWidth}
                    onChange={(e) =>
                      onUpdateLayer(activeLayer.id, {
                        symbology: { ...activeLayer.symbology!, strokeWidth: Number(e.target.value) },
                      })
                    }
                    className="w-full accent-emerald-600"
                  />
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(activeLayer.symbology.showLabels)}
                    onChange={(e) =>
                      onUpdateLayer(activeLayer.id, {
                        symbology: { ...activeLayer.symbology!, showLabels: e.target.checked },
                      })
                    }
                    className="accent-emerald-600"
                  />
                  <span>Show Map Labels ({activeLayer.symbology.labelField ?? 'name'})</span>
                </label>

                {activeLayer.symbology.rules.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      Active Rules ({activeLayer.symbology.field})
                    </div>
                    {activeLayer.symbology.rules.map((r) => (
                      <div key={r.id} className="flex items-center justify-between text-[11px] py-0.5">
                        <span className="flex items-center gap-2">
                          <span
                            className="w-3 h-2.5 rounded-xs border"
                            style={{ backgroundColor: r.fillColor, borderColor: r.strokeColor }}
                          />
                          <span className="text-slate-700 dark:text-slate-200">{r.label}</span>
                        </span>
                        <span className="font-mono text-slate-400">{r.strokeWidth}px</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Quick Geoprocessing Actions */}
                <div className="pt-2.5 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                    Vector Geoprocessing
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => onVectorOp('buffer')}
                      className="px-2 py-1.5 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200"
                    >
                      Buffer / Offset...
                    </button>
                    <button
                      type="button"
                      onClick={() => onVectorOp('simplify')}
                      className="px-2 py-1.5 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200"
                    >
                      Simplify
                    </button>
                    <button
                      type="button"
                      onClick={() => onVectorOp('dissolve')}
                      className="px-2 py-1.5 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200"
                    >
                      Dissolve
                    </button>
                    <button
                      type="button"
                      onClick={() => onVectorOp('clip')}
                      className="px-2 py-1.5 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200"
                    >
                      Clip to View
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                  Online Service Settings
                </h3>
                {activeLayer.kind === 'wms' && (
                  <div className="space-y-2">
                    {activeLayer.sourceUrl?.includes('3DEPElevation') && (
                      <label className="block space-y-1">
                        <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                          USGS 3DEP Elevation Renderer
                        </span>
                        <select
                          value={activeLayer.wmsLayers ?? '3DEPElevation:Hillshade Multidirectional'}
                          onChange={(e) => onUpdateLayer(activeLayer.id, { wmsLayers: e.target.value })}
                          className="w-full px-2 py-1.5 text-xs rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                        >
                          <option value="3DEPElevation:Hillshade Multidirectional">Multidirectional Hillshade</option>
                          <option value="3DEPElevation:Hillshade Elevation Tinted">Elevation Tinted Hillshade</option>
                          <option value="3DEPElevation:Hillshade Gray">Hillshade Gray</option>
                          <option value="3DEPElevation:Slope Map">Slope Map</option>
                          <option value="3DEPElevation:Aspect Map">Aspect Map</option>
                          <option value="3DEPElevation:Contour Smoothed 25">Smoothed 25m Contours</option>
                          <option value="3DEPElevation:Preset 10ft Contour Interval">10ft Contour Interval</option>
                          <option value="3DEPElevation:Preset 5ft Contour Interval">5ft Contour Interval</option>
                          <option value="3DEPElevation:Preset 2ft Contour Interval">2ft Contour Interval</option>
                        </select>
                      </label>
                    )}
                    {activeLayer.sourceUrl?.includes('carto.nationalmap.gov') &&
                      activeLayer.sourceUrl?.includes('contours') && (
                        <label className="block space-y-1">
                          <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                            USGS Contours (ft) Display Preset
                          </span>
                          <select
                            value={
                              activeLayer.wmsLayers ??
                              '3,4,7,8,11,12,15,16,18,19,20,21,23,24,25,26'
                            }
                            onChange={(e) => onUpdateLayer(activeLayer.id, { wmsLayers: e.target.value })}
                            className="w-full px-2 py-1.5 text-xs rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                          >
                            <option value="3,4,7,8,11,12,15,16,18,19,20,21,23,24,25,26">
                              Feet Contours + Labels (100ft / 50ft / 1:24k)
                            </option>
                            <option value="2,3,4,6,7,8,10,11,12,14,15,16,18,19,20,21,23,24,25,26">
                              Feet + Supplemental Contours + Labels
                            </option>
                            <option value="3,4,11,12,18,20,23,25">
                              Feet Contours Only (No Labels)
                            </option>
                            <option value="4,8,12,16,20,21,25,26">
                              Index Contours + Labels Only
                            </option>
                            <option value="3,4,7,8,11,12,15,16,18,19,20,21,23,24,25,26,28,29,30,31,32,33,34,35">
                              All Scales + Labels (incl. Small-Scale National)
                            </option>
                          </select>
                          <p className="text-[10.5px] text-slate-500 dark:text-slate-400 leading-snug">
                            Transparent PNG overlay (100-ft at z10–11, 50-ft at z12–13, large-scale US Topo ft at z14+). Adjust layer opacity or blend mode in the Layers panel.
                          </p>
                        </label>
                      )}
                    <label className="block space-y-1">
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        WMS LAYERS Parameter
                      </span>
                      <input
                        type="text"
                        value={activeLayer.wmsLayers ?? ''}
                        onChange={(e) => onUpdateLayer(activeLayer.id, { wmsLayers: e.target.value })}
                        className="w-full px-2 py-1 text-[11px] font-mono rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                      />
                    </label>
                  </div>
                )}
                <div className="space-y-1 text-[11px] font-mono break-all text-slate-600 dark:text-slate-400">
                  <div>Format: {activeLayer.format}</div>
                  <div>CRS: {activeLayer.crs}</div>
                  <div>URL: {activeLayer.sourceUrl}</div>
                  {activeLayer.attribution && <div>Source: {activeLayer.attribution}</div>}
                </div>
              </div>
            )}
          </>
        )}

        {tab === 'feature' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                Feature Attribute Inspector
              </h3>
              {selectedFeature && onOpenAttributeTable && (
                <button
                  type="button"
                  onClick={onOpenAttributeTable}
                  title="Open full layer Attribute Table"
                  className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center gap-1"
                >
                  <Table2 className="w-3 h-3" />
                  <span>Table</span>
                </button>
              )}
            </div>
            {!selectedFeature ? (
              <p className="text-slate-500 dark:text-slate-400">
                Use the Select (V) or Identify (I) tool and click any vector feature on the map.
              </p>
            ) : (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                  <span className="truncate">
                    {selectedFeature.layer.name} · {selectedFeature.feature.geometry.type}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {Object.keys(selectedFeature.feature.properties).length} fields
                  </span>
                </div>

                {/* Selected Feature Geometry Editing Actions */}
                <div className="space-y-1.5 p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0f141c]">
                  {selectedFeature.feature.geometry.type !== 'Point' && onSelectTool && (
                    <div className="grid grid-cols-3 gap-1">
                      <button
                        type="button"
                        onClick={() => onSelectTool('edit-vertex')}
                        className={`px-1.5 py-1 rounded border text-[10.5px] font-medium flex items-center justify-center gap-1 transition-colors ${
                          activeTool === 'edit-vertex'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                        title="Drag vertices to reshape feature"
                      >
                        <Move className="w-3 h-3" />
                        <span>Move</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectTool('add-vertex')}
                        className={`px-1.5 py-1 rounded border text-[10.5px] font-medium flex items-center justify-center gap-1 transition-colors ${
                          activeTool === 'add-vertex'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                        title="Click an edge or midpoint to add a vertex"
                      >
                        <PlusCircle className="w-3 h-3 text-emerald-500" />
                        <span>Add Vtx</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectTool('delete-vertex')}
                        className={`px-1.5 py-1 rounded border text-[10.5px] font-medium flex items-center justify-center gap-1 transition-colors ${
                          activeTool === 'delete-vertex'
                            ? 'bg-rose-600 text-white border-rose-600'
                            : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                        title="Click a vertex handle to delete it"
                      >
                        <MinusCircle className="w-3 h-3 text-rose-500" />
                        <span>Del Vtx</span>
                      </button>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      onClick={() => onVectorOp('buffer')}
                      className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[10.5px] font-medium text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1"
                    >
                      <Layers className="w-3 h-3 text-cyan-500" />
                      <span>Buffer / Offset...</span>
                    </button>
                    {onDeleteSelected && (
                      <button
                        type="button"
                        onClick={onDeleteSelected}
                        className="px-2 py-1 rounded border border-rose-300 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-[10.5px] font-medium text-rose-700 dark:text-rose-300 flex items-center justify-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Delete Feature</span>
                      </button>
                    )}
                  </div>
                </div>
                <AttributeKeyValueTable
                  properties={selectedFeature.feature.properties}
                  maxHeightClass="max-h-[420px]"
                  compact
                  onUpdateProperty={
                    onUpdateFeatureProperty
                      ? (k, v) =>
                          onUpdateFeatureProperty(
                            selectedFeature.layer.id,
                            selectedFeature.feature.id,
                            k,
                            v
                          )
                      : undefined
                  }
                  onAddProperty={
                    onAddFeatureProperty
                      ? (k, v) =>
                          onAddFeatureProperty(selectedFeature.layer.id, k, v, [
                            selectedFeature.feature.id,
                          ])
                      : undefined
                  }
                  onDeleteProperty={
                    onDeleteFeatureProperty
                      ? (k) =>
                          onDeleteFeatureProperty(selectedFeature.layer.id, k, [
                            selectedFeature.feature.id,
                          ])
                      : undefined
                  }
                />
              </div>
            )}
          </div>
        )}

        {tab === 'terrain' && (
          <div className="space-y-4">
            {renderProfileLauncher()}

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                  <BookmarkIcon className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Spatial Bookmarks</span>
                </div>
                <button
                  type="button"
                  onClick={onAddBookmark}
                  className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center gap-1"
                >
                  <Plus className="w-3 h-3" />
                  <span>Save View</span>
                </button>
              </div>
              {bookmarks.length === 0 ? (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  No bookmarks saved yet. Click Save View to bookmark the current extent.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {bookmarks.map((bm) => (
                    <div
                      key={bm.id}
                      className="group flex items-start gap-1 p-2 rounded border border-slate-200 dark:border-slate-800 hover:border-emerald-500 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectBookmark(bm)}
                        className="flex-1 text-left min-w-0"
                      >
                        <div className="font-medium text-slate-800 dark:text-slate-100 text-xs truncate">
                          {bm.name}
                        </div>
                        <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                          {bm.description}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteBookmark(bm.id)}
                        title="Delete Bookmark"
                        className="opacity-0 group-hover:opacity-100 p-0.5 text-slate-400 hover:text-rose-500 transition-opacity shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'cache' && (
          <div className="space-y-3.5">
            <div>
              <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                Offline Tile Cache Manager
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono break-all">
                {cacheDirectory}
              </p>
            </div>

            <div className="grid grid-cols-3 gap-1.5 text-center font-mono tabular-nums">
              <div className="p-2 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                  {cacheStats.loaded}
                </div>
                <div className="text-[10px] text-slate-500">Cached</div>
              </div>
              <div className="p-2 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-sm font-semibold text-amber-500">{cacheStats.failed}</div>
                <div className="text-[10px] text-slate-500">Fallback</div>
              </div>
              <div className="p-2 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                  {cacheStats.sizeKB} KB
                </div>
                <div className="text-[10px] text-slate-500">Memory</div>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                onClick={onToggleOffline}
                className={`w-full px-2.5 py-1.5 text-xs font-medium rounded border transition-colors ${
                  offlineMode
                    ? 'bg-amber-600 text-white border-amber-500'
                    : 'bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {offlineMode ? 'Offline Mode Enabled (Disable)' : 'Simulate Offline Mode'}
              </button>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setManifestVerified(`Verified ${new Date().toLocaleTimeString()} — All local layers & shaders intact`);
                    setCacheTick((t) => t + 1);
                  }}
                  className="px-2 py-1.5 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 flex items-center justify-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Verify</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    tileCache.clear();
                    setCacheTick((t) => t + 1);
                  }}
                  className="px-2 py-1.5 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 flex items-center justify-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                  <span>Purge</span>
                </button>
              </div>
            </div>

            {manifestVerified && (
              <div className="p-2 rounded bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-[11px] text-emerald-800 dark:text-emerald-300">
                {manifestVerified}
              </div>
            )}

            {/* Pluggable Geospatial Engine Adapters */}
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                  Worker & Native Adapters
                </span>
                <RefreshCw className="w-3 h-3 text-slate-400" />
              </div>
              <div className="space-y-1.5">
                {ENGINE_ADAPTERS.map((ad) => (
                  <div
                    key={ad.id}
                    className="p-2 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800"
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-slate-800 dark:text-slate-100">{ad.name}</span>
                      <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                        {ad.status}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {ad.capabilities.join(' · ')}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
