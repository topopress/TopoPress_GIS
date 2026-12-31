import React, { useEffect, useMemo, useState } from 'react';
import { Globe, Layers, Mountain, Pentagon, SquareDashed, X } from 'lucide-react';
import type { BBox, ContourRequest, CropPolygonMask, GISLayer } from '../gis/types';
import { generateContours3DEP } from '../gis/elevation';
import { extractCropMaskOptions } from '../gis/polygonCrop';

interface ContourModalProps {
  layers: GISLayer[];
  selectedFeatureIds: Set<string>;
  currentViewBBox: BBox;
  drawnBBox: BBox | null;
  offlineMode: boolean;
  defaultUnit?: 'm' | 'ft';
  initialCropMaskId?: string | null;
  /** Optional pre-selected elevation grid layer id (from DEM context menu, Raster menu, or crop-draw bounce) */
  initialSourceLayerId?: string | null;
  /** Notify parent whenever user changes source DEM so Draw Box / Draw Crop Polygon preserves selection */
  onChangeSourceLayerId?: (layerId: string | null) => void;
  onRequestDrawBBox: () => void;
  onRequestDrawCropPolygon: () => void;
  onAddContourLayer: (layer: GISLayer, summary: string) => void;
  onClose: () => void;
}

const METRIC_PRESETS: number[] = [0.5, 1, 2, 5, 10, 20, 50];
const IMPERIAL_PRESETS: number[] = [1, 2, 5, 10, 20, 40, 100];

const FT_PER_M = 3.280839895;

function formatGridElevRange(minM: number, maxM: number, unit: 'm' | 'ft'): string {
  if (!Number.isFinite(minM) || !Number.isFinite(maxM)) return 'N/A';
  if (unit === 'ft') {
    return `${Math.round(minM * FT_PER_M).toLocaleString()}–${Math.round(maxM * FT_PER_M).toLocaleString()} ft`;
  }
  return `${minM.toFixed(1)}–${maxM.toFixed(1)} m`;
}

export const ContourModal: React.FC<ContourModalProps> = ({
  layers,
  selectedFeatureIds,
  currentViewBBox,
  drawnBBox,
  offlineMode,
  defaultUnit = 'm',
  initialCropMaskId,
  initialSourceLayerId = null,
  onChangeSourceLayerId,
  onRequestDrawBBox,
  onRequestDrawCropPolygon,
  onAddContourLayer,
  onClose,
}) => {
  // All loaded elevation grids: imported DEMs, Terrain Comparison outputs, Raster Calculator outputs
  const elevationGridLayers = useMemo(
    () => layers.filter((l) => l.kind === 'raster' && Boolean(l.elevationGrid)),
    [layers]
  );

  const initialHasMatchingGrid = Boolean(
    initialSourceLayerId && elevationGridLayers.some((l) => l.id === initialSourceLayerId)
  );

  const [sourceMode, setSourceMode] = useState<'grid' | 'usgs-3dep'>(() =>
    initialHasMatchingGrid ? 'grid' : 'usgs-3dep'
  );

  const [selectedGridLayerId, setSelectedGridLayerId] = useState<string>(() => {
    if (initialHasMatchingGrid && initialSourceLayerId) return initialSourceLayerId;
    return elevationGridLayers[0]?.id ?? '';
  });

  const selectedGridLayer = useMemo(
    () =>
      sourceMode === 'grid'
        ? elevationGridLayers.find((l) => l.id === selectedGridLayerId) ?? null
        : null,
    [sourceMode, elevationGridLayers, selectedGridLayerId]
  );

  useEffect(() => {
    onChangeSourceLayerId?.(sourceMode === 'grid' ? selectedGridLayer?.id ?? null : null);
  }, [sourceMode, selectedGridLayer?.id, onChangeSourceLayerId]);

  const cropMaskOptions = useMemo<CropPolygonMask[]>(
    () => extractCropMaskOptions(layers, selectedFeatureIds),
    [layers, selectedFeatureIds]
  );

  const [selectedCropId, setSelectedCropId] = useState<string>(() => {
    if (initialCropMaskId && cropMaskOptions.some((o) => o.id === initialCropMaskId)) {
      return initialCropMaskId;
    }
    if (cropMaskOptions.some((o) => o.id === 'selected-polygons')) {
      return 'selected-polygons';
    }
    return cropMaskOptions[0]?.id ?? '';
  });

  const [extentMode, setExtentMode] = useState<'dem' | 'view' | 'drawn' | 'polygon'>(() => {
    if (initialCropMaskId && cropMaskOptions.some((o) => o.id === initialCropMaskId)) {
      return 'polygon';
    }
    if (drawnBBox) return 'drawn';
    if (initialHasMatchingGrid) return 'dem';
    if (cropMaskOptions.some((o) => o.id === 'selected-polygons')) return 'polygon';
    return 'view';
  });

  useEffect(() => {
    if (initialCropMaskId && cropMaskOptions.some((o) => o.id === initialCropMaskId)) {
      setSelectedCropId(initialCropMaskId);
      setExtentMode('polygon');
    }
  }, [initialCropMaskId, cropMaskOptions]);

  // If user switches away from grid mode while extentMode === 'dem', fall back cleanly to 'view'
  useEffect(() => {
    if (sourceMode !== 'grid' && extentMode === 'dem') {
      setExtentMode('view');
    }
  }, [sourceMode, extentMode]);

  const activeCropMask = useMemo<CropPolygonMask | null>(
    () =>
      extentMode === 'polygon'
        ? cropMaskOptions.find((o) => o.id === selectedCropId) ?? null
        : null,
    [extentMode, cropMaskOptions, selectedCropId]
  );

  const [intervalUnit, setIntervalUnit] = useState<'m' | 'ft'>(defaultUnit);
  const [intervalValue, setIntervalValue] = useState<number>(defaultUnit === 'ft' ? 20 : 10);
  const [indexEvery, setIndexEvery] = useState<number>(5);
  const [smooth, setSmooth] = useState<boolean>(true);
  const [useLive3DEP, setUseLive3DEP] = useState<boolean>(!offlineMode);
  const [minorColor, setMinorColor] = useState<string>('#c27849');
  const [indexColor, setIndexColor] = useState<string>('#f59e0b');
  const [customNameEdited, setCustomNameEdited] = useState<boolean>(false);

  const buildDefaultLayerName = (
    mode: 'grid' | 'usgs-3dep',
    gridName: string | undefined,
    val: number,
    unit: 'm' | 'ft'
  ) =>
    mode === 'grid' && gridName
      ? `${gridName} Contours (${val}${unit})`
      : `USGS 3DEP Contours (${val}${unit})`;

  const [layerName, setLayerName] = useState<string>(() =>
    buildDefaultLayerName(
      initialHasMatchingGrid ? 'grid' : 'usgs-3dep',
      elevationGridLayers.find((l) => l.id === initialSourceLayerId)?.name,
      defaultUnit === 'ft' ? 20 : 10,
      defaultUnit
    )
  );

  useEffect(() => {
    if (!customNameEdited) {
      setLayerName(
        buildDefaultLayerName(sourceMode, selectedGridLayer?.name, intervalValue, intervalUnit)
      );
    }
  }, [customNameEdited, sourceMode, selectedGridLayer?.name, intervalValue, intervalUnit]);

  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const activeBBox: BBox =
    extentMode === 'polygon' && activeCropMask
      ? activeCropMask.bbox
      : extentMode === 'drawn' && drawnBBox
        ? drawnBBox
        : extentMode === 'dem' && selectedGridLayer?.elevationGrid
          ? selectedGridLayer.elevationGrid.bbox
          : currentViewBBox;

  const activePresets = intervalUnit === 'ft' ? IMPERIAL_PRESETS : METRIC_PRESETS;

  const applyPreset = (value: number, unit: 'm' | 'ft') => {
    setIntervalValue(value);
    setIntervalUnit(unit);
  };

  const handleUnitChange = (nextUnit: 'm' | 'ft') => {
    if (nextUnit === intervalUnit) return;
    const nextPresets = nextUnit === 'ft' ? IMPERIAL_PRESETS : METRIC_PRESETS;
    const prevPresets = intervalUnit === 'ft' ? IMPERIAL_PRESETS : METRIC_PRESETS;
    const prevIdx = prevPresets.indexOf(intervalValue);
    const nextVal = prevIdx >= 0 ? nextPresets[prevIdx] : intervalValue;
    setIntervalUnit(nextUnit);
    setIntervalValue(nextVal);
  };

  const handleSwitchSourceMode = (mode: 'grid' | 'usgs-3dep') => {
    setSourceMode(mode);
    setStatusMsg(null);
    if (mode === 'grid') {
      if (!selectedGridLayerId && elevationGridLayers[0]) {
        setSelectedGridLayerId(elevationGridLayers[0].id);
      }
      if (extentMode === 'view') {
        setExtentMode('dem');
      }
    }
  };

  const handleGenerate = async () => {
    setRunning(true);
    setStatusMsg(
      sourceMode === 'grid' && selectedGridLayer
        ? `Extracting contours from "${selectedGridLayer.name}"...`
        : 'Querying USGS 1m 3DEP elevation grid & running Marching Squares...'
    );
    try {
      if (sourceMode === 'grid' && !selectedGridLayer?.elevationGrid) {
        setStatusMsg('Select a loaded Elevation Grid layer first, or switch to USGS 3DEP 1m.');
        setRunning(false);
        return;
      }
      if (extentMode === 'polygon' && !activeCropMask) {
        setStatusMsg('Select a crop polygon or click "Draw Crop Polygon on Map" first.');
        setRunning(false);
        return;
      }
      const req: ContourRequest = {
        bbox: activeBBox,
        intervalValue: Math.max(0.1, Number(intervalValue) || 1),
        intervalUnit,
        indexEvery: Math.max(1, Math.round(indexEvery) || 5),
        smooth,
        useLive3DEP: useLive3DEP && !offlineMode,
        layerName,
        minorColor,
        indexColor,
        cropPolygon: activeCropMask,
        sourceGrid: sourceMode === 'grid' ? selectedGridLayer?.elevationGrid ?? null : null,
        sourceLabel: sourceMode === 'grid' ? selectedGridLayer?.name : undefined,
      };
      const res = await generateContours3DEP(req);
      if (res.features.length === 0) {
        setStatusMsg(
          'No contour lines matched the chosen interval in this area. Try a smaller contour interval.'
        );
        setRunning(false);
        return;
      }

      const newLayer: GISLayer = {
        id: `contours-${Date.now()}`,
        name:
          layerName.trim() ||
          buildDefaultLayerName(sourceMode, selectedGridLayer?.name, intervalValue, intervalUnit),
        kind: 'vector',
        group: 'Terrain & Elevation',
        visible: true,
        opacity: 0.92,
        blendMode: 'source-over',
        crs: 'EPSG:4326',
        format: sourceMode === 'grid' ? 'DEM Contour Vector' : 'USGS 3DEP Vector',
        geometryType: 'LineString',
        features: res.features,
        bounds: res.bounds,
        symbology: {
          mode: 'categorized',
          field: 'contour_type',
          strokeColor: minorColor,
          fillColor: minorColor,
          fillOpacity: 0,
          strokeWidth: 1.1,
          pointRadius: 3,
          labelField: 'label',
          showLabels: true,
          rules: [
            {
              id: 'idx',
              label: `Index Contour (every ${indexEvery})`,
              value: 'Index',
              strokeColor: indexColor,
              fillColor: indexColor,
              strokeWidth: 2.1,
            },
            {
              id: 'int',
              label: `Intermediate (${intervalValue}${intervalUnit})`,
              value: 'Intermediate',
              strokeColor: minorColor,
              fillColor: minorColor,
              strokeWidth: 1.0,
            },
          ],
        },
        metadata: {
          elevationSource: res.source,
          elevationRange:
            intervalUnit === 'ft'
              ? `${Math.round(res.minM * FT_PER_M)}ft – ${Math.round(res.maxM * FT_PER_M)}ft`
              : `${res.minM.toFixed(1)}m – ${res.maxM.toFixed(1)}m`,
          gridResolution: res.gridSize,
          ...(activeCropMask ? { cropBoundary: activeCropMask.label } : {}),
        },
      };
      const rangeSummary =
        intervalUnit === 'ft'
          ? `${Math.round(res.minM * FT_PER_M)}ft–${Math.round(res.maxM * FT_PER_M)}ft`
          : `${res.minM.toFixed(1)}m–${res.maxM.toFixed(1)}m`;
      onAddContourLayer(
        newLayer,
        `Generated ${res.features.length} contour lines${activeCropMask ? ` cropped to "${activeCropMask.label}"` : ''} (${res.source}, ${rangeSummary})`
      );
      onClose();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to generate contours.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-lg max-h-[92vh] rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 shadow-2xl overflow-hidden flex flex-col">
        <div className="px-4 py-3 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230] shrink-0">
          <div className="flex items-center gap-2">
            <Mountain className="w-4 h-4 text-emerald-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Contour Generator (Elevation Grids &amp; USGS 3DEP)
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

        <div className="p-4 space-y-4 text-xs overflow-y-auto">
          {/* Elevation Source Selector */}
          <div className="space-y-2">
            <label className="block font-medium text-slate-700 dark:text-slate-200">
              Elevation Source
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleSwitchSourceMode('grid')}
                className={`p-2 rounded border text-left transition-colors flex items-start justify-between gap-1.5 ${
                  sourceMode === 'grid'
                    ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                    : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                }`}
              >
                <div>
                  <div className="font-semibold">Elevation Grid Layer</div>
                  <div className="text-[10px] opacity-75">
                    {elevationGridLayers.length > 0
                      ? `${elevationGridLayers.length} DEM / Calc / Compare ${elevationGridLayers.length === 1 ? 'grid' : 'grids'}`
                      : 'Import or compute a DEM'}
                  </div>
                </div>
                <Layers className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              </button>

              <button
                type="button"
                onClick={() => handleSwitchSourceMode('usgs-3dep')}
                className={`p-2 rounded border text-left transition-colors flex items-start justify-between gap-1.5 ${
                  sourceMode === 'usgs-3dep'
                    ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                    : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                }`}
              >
                <div>
                  <div className="font-semibold">USGS 3DEP 1m DEM</div>
                  <div className="text-[10px] opacity-75">Live bare-earth service</div>
                </div>
                <Globe className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              </button>
            </div>

            {sourceMode === 'grid' && (
              <div className="p-2.5 rounded bg-slate-100 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 space-y-1.5">
                {elevationGridLayers.length === 0 ? (
                  <div className="text-[11px] text-amber-700 dark:text-amber-300">
                    No elevation grids loaded yet. Import a GeoTIFF/ASCII/XYZ DEM, or run Terrain Comparison or the Raster Calculator first.
                  </div>
                ) : (
                  <>
                    <select
                      value={selectedGridLayerId}
                      onChange={(e) => setSelectedGridLayerId(e.target.value)}
                      className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100"
                    >
                      {elevationGridLayers.map((l) => {
                        const g = l.elevationGrid!;
                        return (
                          <option key={l.id} value={l.id}>
                            {l.name} ({g.cols}×{g.rows} · {formatGridElevRange(g.minM, g.maxM, intervalUnit)})
                          </option>
                        );
                      })}
                    </select>
                    {selectedGridLayer?.elevationGrid && (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-mono text-slate-600 dark:text-slate-400">
                        <span>
                          Grid: {selectedGridLayer.elevationGrid.cols}×{selectedGridLayer.elevationGrid.rows} cells
                        </span>
                        <span>
                          Range: {formatGridElevRange(selectedGridLayer.elevationGrid.minM, selectedGridLayer.elevationGrid.maxM, intervalUnit)}
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          {/* Bounding Box / Crop Polygon Selection */}
          <div className="space-y-2">
            <label className="block font-medium text-slate-700 dark:text-slate-200">
              Extraction Extent / Crop Boundary
            </label>
            <div className={`grid gap-2 ${sourceMode === 'grid' ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
              {sourceMode === 'grid' && (
                <button
                  type="button"
                  onClick={() => setExtentMode('dem')}
                  className={`p-2 rounded border text-left transition-colors ${
                    extentMode === 'dem'
                      ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                      : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <div className="font-semibold">Full DEM</div>
                  <div className="text-[10px] opacity-75">Entire grid</div>
                </button>
              )}
              <button
                type="button"
                onClick={() => setExtentMode('view')}
                className={`p-2 rounded border text-left transition-colors ${
                  extentMode === 'view'
                    ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                    : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                }`}
              >
                <div className="font-semibold">Map View</div>
                <div className="text-[10px] opacity-75">Active viewport</div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setExtentMode('drawn');
                  onRequestDrawBBox();
                }}
                className={`p-2 rounded border text-left transition-colors flex items-start justify-between gap-1 ${
                  extentMode === 'drawn'
                    ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                    : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                }`}
              >
                <div>
                  <div className="font-semibold">Draw Box</div>
                  <div className="text-[10px] opacity-75">
                    {drawnBBox ? 'Box ready' : 'Drag rectangle'}
                  </div>
                </div>
                <SquareDashed className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              </button>
              <button
                type="button"
                onClick={() => setExtentMode('polygon')}
                className={`p-2 rounded border text-left transition-colors flex items-start justify-between gap-1 ${
                  extentMode === 'polygon'
                    ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                    : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                }`}
              >
                <div>
                  <div className="font-semibold">Crop Polygon</div>
                  <div className="text-[10px] opacity-75">
                    {cropMaskOptions.length > 0 ? `${cropMaskOptions.length} avail.` : 'Draw or load'}
                  </div>
                </div>
                <Pentagon className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              </button>
            </div>

            {extentMode === 'polygon' && (
              <div className="p-2 rounded bg-slate-100 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-700 dark:text-slate-200">
                    Polygon Crop Line
                  </span>
                  <button
                    type="button"
                    onClick={onRequestDrawCropPolygon}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
                  >
                    <Pentagon className="w-3 h-3" />
                    Draw Crop Polygon on Map
                  </button>
                </div>
                <select
                  value={selectedCropId}
                  onChange={(e) => setSelectedCropId(e.target.value)}
                  className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs"
                >
                  {cropMaskOptions.length === 0 ? (
                    <option value="">No polygon layers loaded — click Draw Crop Polygon</option>
                  ) : (
                    cropMaskOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))
                  )}
                </select>
                {activeCropMask && (
                  <div className="text-[10.5px] text-emerald-700 dark:text-emerald-300">
                    Contours will only be generated inside &ldquo;{activeCropMask.label}&rdquo; and clipped cleanly to its boundary.
                  </div>
                )}
              </div>
            )}

            <div className="px-2.5 py-1.5 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-400">
              W {activeBBox.minLon.toFixed(4)}° · S {activeBBox.minLat.toFixed(4)}° · E{' '}
              {activeBBox.maxLon.toFixed(4)}° · N {activeBBox.maxLat.toFixed(4)}°
            </div>
          </div>

          {/* Interval Presets + Custom */}
          <div className="space-y-2">
            <label className="block font-medium text-slate-700 dark:text-slate-200">
              Contour Interval ({intervalUnit === 'ft' ? 'Feet' : 'Meters'})
            </label>
            <div className="flex flex-wrap gap-1.5">
              {activePresets.map((val) => (
                <button
                  key={`${val}-${intervalUnit}`}
                  type="button"
                  onClick={() => applyPreset(val, intervalUnit)}
                  className={`px-2.5 py-1 rounded border font-mono text-[11px] ${
                    intervalValue === val
                      ? 'bg-emerald-600 text-white border-emerald-500'
                      : 'bg-slate-50 dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {val} {intervalUnit}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-2 pt-1">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">Custom Value</span>
                <input
                  type="number"
                  min={0.1}
                  step="any"
                  value={intervalValue}
                  onChange={(e) => setIntervalValue(Number(e.target.value))}
                  className="w-full px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">Elevation Unit</span>
                <select
                  value={intervalUnit}
                  onChange={(e) => handleUnitChange(e.target.value as 'm' | 'ft')}
                  className="w-full px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                >
                  <option value="m">Meters (m)</option>
                  <option value="ft">Feet (ft)</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">Index Every</span>
                <input
                  type="number"
                  min={2}
                  max={10}
                  value={indexEvery}
                  onChange={(e) => setIndexEvery(Number(e.target.value))}
                  className="w-full px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono tabular-nums"
                />
              </label>
            </div>
          </div>

          {/* Styling & Smoothing */}
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">Intermediate Color</span>
              <input
                type="color"
                value={minorColor}
                onChange={(e) => setMinorColor(e.target.value)}
                className="w-full h-7 rounded border border-slate-300 dark:border-slate-700 bg-transparent cursor-pointer"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">Index Contour Color</span>
              <input
                type="color"
                value={indexColor}
                onChange={(e) => setIndexColor(e.target.value)}
                className="w-full h-7 rounded border border-slate-300 dark:border-slate-700 bg-transparent cursor-pointer"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">Output Vector Layer Name</span>
            <input
              type="text"
              value={layerName}
              onChange={(e) => {
                setCustomNameEdited(true);
                setLayerName(e.target.value);
              }}
              className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
            />
          </label>

          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={smooth}
                onChange={(e) => setSmooth(e.target.checked)}
                className="accent-emerald-600"
              />
              <span className="text-slate-700 dark:text-slate-200">
                Apply Chaikin cartographic smoothing
              </span>
            </label>
            {sourceMode === 'usgs-3dep' && (
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useLive3DEP}
                  disabled={offlineMode}
                  onChange={(e) => setUseLive3DEP(e.target.checked)}
                  className="accent-emerald-600"
                />
                <span className="text-slate-700 dark:text-slate-200">
                  Query live USGS 3DEP endpoint (auto-falls back to deterministic 3DEP DEM if offline)
                </span>
              </label>
            )}
          </div>

          {statusMsg && (
            <div className="p-2 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300">
              {statusMsg}
            </div>
          )}
        </div>

        <div className="px-4 py-3 flex items-center justify-end gap-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230] shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={running || (sourceMode === 'grid' && !selectedGridLayer)}
            onClick={handleGenerate}
            className="px-4 py-1.5 text-xs font-semibold rounded bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
          >
            {running ? 'Generating...' : 'Generate Contours Layer'}
          </button>
        </div>
      </div>
    </div>
  );
};
