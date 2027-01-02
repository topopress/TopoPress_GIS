import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Globe, Layers, Mountain, Pentagon, SlidersHorizontal, SquareDashed, X } from 'lucide-react';
import type { BBox, ContourProgress, ContourRequest, CropPolygonMask, GISLayer } from '../gis/types';
import {
  computeContourGridDimensions,
  computeContourSurfaceSubdivision,
  computeSimplificationToleranceM,
  generateContours3DEP,
} from '../gis/elevation';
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
const METRIC_RES_PRESETS: number[] = [1, 2, 3, 5, 10, 20];
const IMPERIAL_RES_PRESETS: number[] = [2, 3, 5, 10, 20, 50];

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

  const [activeTab, setActiveTab] = useState<'options' | 'simplification'>('options');
  const [intervalUnit, setIntervalUnit] = useState<'m' | 'ft'>('ft');
  const [intervalValue, setIntervalValue] = useState<number>(5);
  const [indexEvery, setIndexEvery] = useState<number>(5);
  const [smooth, setSmooth] = useState<boolean>(true);
  const [gridResMode, setGridResMode] = useState<'auto' | 'custom'>('custom');
  const [gridResUnit, setGridResUnit] = useState<'m' | 'ft'>('ft');
  const [gridResValue, setGridResValue] = useState<number>(5);
  const [demSmoothing, setDemSmoothing] = useState<'none' | 'light' | 'medium'>(() =>
    initialHasMatchingGrid ? 'none' : 'light'
  );
  const [demInterpolation, setDemInterpolation] = useState<'cubic' | 'bilinear' | 'nearest'>('cubic');
  const [simplification, setSimplification] = useState<number>(25);
  const [preventCrossings, setPreventCrossings] = useState<boolean>(true);
  const [discardShortClosed, setDiscardShortClosed] = useState<boolean>(true);
  const [discardShortClosedLength, setDiscardShortClosedLength] = useState<number>(15);
  const [useLive3DEP, setUseLive3DEP] = useState<boolean>(!offlineMode);
  const [minorColor, setMinorColor] = useState<string>('#999999');
  const [indexColor, setIndexColor] = useState<string>('#656565');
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
      5,
      'ft'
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
  const [contourProgress, setContourProgress] = useState<ContourProgress | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleCancelOrClose = () => {
    if (running && abortRef.current) {
      abortRef.current.abort();
      setStatusMsg('Cancelling contour generation...');
      return;
    }
    onClose();
  };

  const activeBBox: BBox =
    extentMode === 'polygon' && activeCropMask
      ? activeCropMask.bbox
      : extentMode === 'drawn' && drawnBBox
        ? drawnBBox
        : extentMode === 'dem' && selectedGridLayer?.elevationGrid
          ? selectedGridLayer.elevationGrid.bbox
          : currentViewBBox;

  const gridEstimate = useMemo(
    () =>
      computeContourGridDimensions(activeBBox, {
        gridResolutionValue: gridResMode === 'custom' ? Math.max(0.1, Number(gridResValue) || 1) : null,
        gridResolutionUnit: gridResUnit,
        sourceGrid: sourceMode === 'grid' ? selectedGridLayer?.elevationGrid ?? null : null,
      }),
    [activeBBox, gridResMode, gridResValue, gridResUnit, sourceMode, selectedGridLayer?.elevationGrid]
  );

  const simplificationTolM = useMemo(
    () => computeSimplificationToleranceM(simplification, gridEstimate.cellSizeM),
    [simplification, gridEstimate.cellSizeM]
  );

  const activePresets = intervalUnit === 'ft' ? IMPERIAL_PRESETS : METRIC_PRESETS;
  const activeResPresets = gridResUnit === 'ft' ? IMPERIAL_RES_PRESETS : METRIC_RES_PRESETS;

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
    const abortCtrl = new AbortController();
    abortRef.current = abortCtrl;
    setRunning(true);
    setStatusMsg(null);
    setContourProgress({
      percent: 2,
      stage:
        sourceMode === 'grid' && selectedGridLayer
          ? `Preparing "${selectedGridLayer.name}" (${gridEstimate.cols}×${gridEstimate.rows} grid)...`
          : `Querying USGS 1m 3DEP DEM (${gridEstimate.cols}×${gridEstimate.rows} · ${gridEstimate.cellSizeM.toFixed(1)}m/cell)...`,
    });
    try {
      if (sourceMode === 'grid' && !selectedGridLayer?.elevationGrid) {
        setStatusMsg('Select a loaded Elevation Grid layer first, or switch to USGS 3DEP 1m.');
        return;
      }
      if (extentMode === 'polygon' && !activeCropMask) {
        setStatusMsg('Select a crop polygon or click "Draw Crop Polygon on Map" first.');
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
        gridResolutionValue:
          gridResMode === 'custom' ? Math.max(0.1, Number(gridResValue) || 1) : null,
        gridResolutionUnit: gridResUnit,
        demSmoothing,
        demInterpolation,
        simplification,
        preventSimplificationCrossings: preventCrossings,
        discardShortClosedLength: discardShortClosed
          ? Math.max(0, Number(discardShortClosedLength) || 0)
          : 0,
        discardShortClosedUnit: intervalUnit,
        onProgress: (p) => setContourProgress(p),
        signal: abortCtrl.signal,
      };
      const res = await generateContours3DEP(req);
      if (res.features.length === 0) {
        setStatusMsg(
          'No contour lines matched the chosen interval in this area. Try a smaller contour interval or lower the closed-contour discard threshold.'
        );
        return;
      }

      const reducedPct =
        res.rawVertexCount > 0 && res.finalVertexCount < res.rawVertexCount
          ? Math.round(((res.rawVertexCount - res.finalVertexCount) / res.rawVertexCount) * 100)
          : 0;
      const simpTolText =
        res.simplificationTolM > 0
          ? intervalUnit === 'ft'
            ? `${(res.simplificationTolM * FT_PER_M).toFixed(2)} ft`
            : `${res.simplificationTolM.toFixed(2)} m`
          : 'Off (Exact)';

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
          contourInterval: `${req.intervalValue} ${req.intervalUnit}`,
          elevationRange:
            intervalUnit === 'ft'
              ? `${Math.round(res.minM * FT_PER_M)}ft – ${Math.round(res.maxM * FT_PER_M)}ft`
              : `${res.minM.toFixed(1)}m – ${res.maxM.toFixed(1)}m`,
          gridResolution: res.gridSize,
          simplification:
            simplification > 0
              ? `${simplification}% (${simpTolText}, ${reducedPct}% fewer vertices${preventCrossings ? ', non-crossing' : ''})`
              : 'Off (Exact)',
          vertices: res.finalVertexCount.toLocaleString(),
          ...(res.discardedClosedCount > 0
            ? { discardedShortLoops: String(res.discardedClosedCount) }
            : {}),
          ...(activeCropMask ? { cropBoundary: activeCropMask.label } : {}),
        },
      };
      const rangeSummary =
        intervalUnit === 'ft'
          ? `${Math.round(res.minM * FT_PER_M)}ft–${Math.round(res.maxM * FT_PER_M)}ft`
          : `${res.minM.toFixed(1)}m–${res.maxM.toFixed(1)}m`;
      const simpSummary =
        reducedPct > 0 ? ` · ${res.finalVertexCount.toLocaleString()} verts (-${reducedPct}%)` : '';
      const discardSummary =
        res.discardedClosedCount > 0 ? ` · ${res.discardedClosedCount} tiny rings discarded` : '';
      onAddContourLayer(
        newLayer,
        `Generated ${res.features.length.toLocaleString()} contour lines at ${req.intervalValue} ${req.intervalUnit} interval${activeCropMask ? ` cropped to "${activeCropMask.label}"` : ''} (${res.source}, ${rangeSummary}${simpSummary}${discardSummary})`
      );
      onClose();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStatusMsg('Contour generation cancelled.');
      } else {
        setStatusMsg(err instanceof Error ? err.message : 'Failed to generate contours.');
      }
    } finally {
      abortRef.current = null;
      setContourProgress(null);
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
            onClick={handleCancelOrClose}
            className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Global Mapper-style Tabs */}
        <div className="px-4 pt-2 flex items-center gap-1 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#171f2c] shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('options')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-t border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === 'options'
                ? 'border-emerald-500 text-emerald-700 dark:text-emerald-300 bg-white dark:bg-[#151c27]'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Mountain className="w-3.5 h-3.5" />
            Contour Options
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('simplification')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-t border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === 'simplification'
                ? 'border-emerald-500 text-emerald-700 dark:text-emerald-300 bg-white dark:bg-[#151c27]'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Simplification
            <span
              className={`ml-0.5 px-1.5 py-0.2 rounded text-[10px] font-mono ${
                simplification > 0 || discardShortClosed
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-200/80 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
              }`}
            >
              {simplification > 0 ? `${simplification}%` : 'Exact'}
            </span>
          </button>
        </div>

        <div className="p-4 space-y-4 text-xs overflow-y-auto">
          {activeTab === 'options' && (
            <>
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

          {/* DEM Grid Resolution & Surface Quality */}
          <div className="space-y-2 p-2.5 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between gap-2">
              <label className="font-medium text-slate-700 dark:text-slate-200">
                DEM Sampling Grid Resolution
              </label>
              <div className="inline-flex rounded border border-slate-300 dark:border-slate-700 overflow-hidden text-[11px]">
                <button
                  type="button"
                  onClick={() => setGridResMode('auto')}
                  className={`px-2 py-0.5 font-medium ${
                    gridResMode === 'auto'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Auto
                </button>
                <button
                  type="button"
                  onClick={() => setGridResMode('custom')}
                  className={`px-2 py-0.5 font-medium ${
                    gridResMode === 'custom'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Custom
                </button>
              </div>
            </div>

            {gridResMode === 'custom' && (
              <div className="space-y-2 pt-0.5">
                <div className="flex flex-wrap gap-1">
                  {activeResPresets.map((val) => (
                    <button
                      key={`res-${val}-${gridResUnit}`}
                      type="button"
                      onClick={() => setGridResValue(val)}
                      className={`px-2 py-0.5 rounded border font-mono text-[10.5px] ${
                        gridResValue === val
                          ? 'bg-emerald-600 text-white border-emerald-500'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      {val} {gridResUnit}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Cell Spacing ({gridResUnit})
                    </span>
                    <input
                      type="number"
                      min={0.25}
                      step="any"
                      value={gridResValue}
                      onChange={(e) => setGridResValue(Number(e.target.value))}
                      className="w-full px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono tabular-nums"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Resolution Unit
                    </span>
                    <select
                      value={gridResUnit}
                      onChange={(e) => setGridResUnit(e.target.value as 'm' | 'ft')}
                      className="w-full px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                    >
                      <option value="m">Meters (m)</option>
                      <option value="ft">Feet (ft)</option>
                    </select>
                  </label>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 pt-0.5">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  DEM Surface Pre-Smoothing
                </span>
                <select
                  value={demSmoothing}
                  onChange={(e) => setDemSmoothing(e.target.value as 'none' | 'light' | 'medium')}
                  className="w-full px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-[11px]"
                >
                  <option value="none">None (Raw DEM)</option>
                  <option value="light">Light (3×3 Gaussian)</option>
                  <option value="medium">Medium (5×5 Smooth)</option>
                </select>
              </label>
              {sourceMode === 'usgs-3dep' ? (
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    3DEP Resampling
                  </span>
                  <select
                    value={demInterpolation}
                    onChange={(e) =>
                      setDemInterpolation(e.target.value as 'cubic' | 'bilinear' | 'nearest')
                    }
                    className="w-full px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-[11px]"
                  >
                    <option value="cubic">Cubic Convolution (Smoothest)</option>
                    <option value="bilinear">Bilinear Interpolation</option>
                    <option value="nearest">Nearest Neighbor (Raw)</option>
                  </select>
                </label>
              ) : (
                <div className="space-y-1">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Resampling Method
                  </span>
                  <div className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400">
                    Bilinear (Sub-pixel)
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5 text-[10.5px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
              <span>
                DEM: <strong className="text-slate-800 dark:text-slate-200">{gridEstimate.cols}×{gridEstimate.rows}</strong>
                {(() => {
                  const sub = computeContourSurfaceSubdivision(gridEstimate.cols, gridEstimate.rows, smooth);
                  return sub > 1 ? (
                    <span className="text-emerald-600 dark:text-emerald-400">
                      {' '}→ {(gridEstimate.cols - 1) * sub + 1}×{(gridEstimate.rows - 1) * sub + 1} ({sub}× cubic)
                    </span>
                  ) : null;
                })()}
              </span>
              <span>
                DEM cell: <strong className="text-slate-800 dark:text-slate-200">{gridEstimate.cellSizeFt.toFixed(1)} ft</strong> ({gridEstimate.cellSizeM.toFixed(2)} m)
              </span>
            </div>
            {gridEstimate.wasClamped && (
              <div className="text-[10.5px] text-amber-700 dark:text-amber-300 leading-snug">
                Area is large for the requested spacing — capped to {gridEstimate.maxAxisCap} px/axis for browser speed. Draw a smaller box or crop polygon for finer native 1m spacing.
              </div>
            )}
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
                Smooth contours via Monotone Bicubic Surface Refinement (parallel &amp; non-crossing)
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
            </>
          )}

          {activeTab === 'simplification' && (
            <div className="space-y-4">
              {/* Simplification Slider (Global Mapper Style) */}
              <div className="p-3 rounded bg-slate-50 dark:bg-slate-900/75 border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-800 dark:text-slate-100">
                      Contour Line Simplification
                    </div>
                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                      Move slider right to reduce vertices and file size via Douglas-Peucker generalization.
                    </div>
                  </div>
                  <div className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 font-mono font-semibold text-emerald-700 dark:text-emerald-300 text-[11px] tabular-nums shrink-0">
                    {simplification === 0 ? '0% (Exact)' : `${simplification}%`}
                  </div>
                </div>

                {/* Slider + End Labels */}
                <div className="space-y-1.5">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={simplification}
                    onChange={(e) => setSimplification(Number(e.target.value))}
                    className="w-full accent-emerald-600 cursor-pointer"
                  />
                  <div className="flex items-center justify-between text-[10.5px] text-slate-500 dark:text-slate-400">
                    <span>← Less Simplification (More Vertices)</span>
                    <span>More Simplification (Fewer Vertices) →</span>
                  </div>
                </div>

                {/* Quick Presets */}
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: 'Exact (0%)', value: 0 },
                    { label: 'Light (15%)', value: 15 },
                    { label: 'Default (25%)', value: 25 },
                    { label: 'Moderate (40%)', value: 40 },
                    { label: 'Heavy (70%)', value: 70 },
                    { label: 'Max (100%)', value: 100 },
                  ].map((p) => (
                    <button
                      key={p.value}
                      type="button"
                      onClick={() => setSimplification(p.value)}
                      className={`px-2 py-1 rounded border text-[10.5px] font-medium transition-colors ${
                        simplification === p.value
                          ? 'bg-emerald-600 text-white border-emerald-500'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                {/* Live Tolerance Readout */}
                <div className="grid grid-cols-2 gap-2 pt-1 text-[10.5px] font-mono tabular-nums">
                  <div className="px-2.5 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500 dark:text-slate-400 font-sans">
                      Lateral Tolerance
                    </div>
                    <div className="text-slate-800 dark:text-slate-100 font-semibold">
                      {simplification === 0
                        ? '0.00 ft (0.00 m)'
                        : `${(simplificationTolM * FT_PER_M).toFixed(2)} ft (${simplificationTolM.toFixed(2)} m)`}
                    </div>
                  </div>
                  <div className="px-2.5 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500 dark:text-slate-400 font-sans">
                      Relative to DEM Cell
                    </div>
                    <div className="text-slate-800 dark:text-slate-100 font-semibold">
                      {simplification === 0
                        ? '0% (Collinear only)'
                        : `${Math.round((simplificationTolM / Math.max(0.01, gridEstimate.cellSizeM)) * 100)}% of cell`}
                    </div>
                  </div>
                </div>

                {/* Live Visual Vertex-Density Schematic */}
                {(() => {
                  const fullPts: Array<[number, number]> = [
                    [14, 52], [32, 46], [52, 34], [74, 21], [98, 14], [124, 15],
                    [148, 23], [172, 37], [196, 48], [220, 52], [244, 46], [268, 35],
                    [292, 24], [316, 18], [340, 22], [364, 34], [386, 47],
                  ];
                  const keepIndices =
                    simplification === 0
                      ? fullPts.map((_, idx) => idx)
                      : simplification <= 20
                        ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16].filter(
                            (idx) => idx === 0 || idx === 16 || idx % 2 === 0 || idx === 4 || idx === 9
                          )
                        : simplification <= 50
                          ? [0, 2, 4, 6, 9, 11, 13, 15, 16]
                          : simplification <= 80
                            ? [0, 4, 9, 13, 16]
                            : [0, 4, 9, 13, 16].filter((i) => i !== 9);
                  const shown = keepIndices.map((idx) => fullPts[idx]);
                  const origPath = fullPts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0]},${p[1]}`).join(' ');
                  const simpPath = shown.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0]},${p[1]}`).join(' ');
                  return (
                    <div className="p-2 rounded bg-slate-900/95 border border-slate-700/80 space-y-1">
                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span>Contour Vertex Preview</span>
                        <span className="font-mono text-emerald-400">
                          {shown.length} / {fullPts.length} vertices retained
                        </span>
                      </div>
                      <svg viewBox="0 0 400 66" className="w-full h-14">
                        <path
                          d={origPath}
                          fill="none"
                          stroke="#475569"
                          strokeWidth={1.2}
                          strokeDasharray="3 3"
                        />
                        <path d={simpPath} fill="none" stroke="#f59e0b" strokeWidth={2} />
                        {shown.map((p, i) => (
                          <circle
                            key={i}
                            cx={p[0]}
                            cy={p[1]}
                            r={2.6}
                            fill="#10b981"
                            stroke="#0f172a"
                            strokeWidth={0.8}
                          />
                        ))}
                      </svg>
                    </div>
                  );
                })()}

                {/* Topology-Safe Highwall Guard */}
                <label className="flex items-start gap-2 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={preventCrossings}
                    onChange={(e) => setPreventCrossings(e.target.checked)}
                    className="accent-emerald-600 mt-0.5"
                  />
                  <div>
                    <div className="font-medium text-slate-700 dark:text-slate-200">
                      Prevent contour crossings on steep slopes &amp; highwalls (Topology-Safe)
                    </div>
                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                      Automatically clamps local lateral deviation to ≤35% of neighboring contour spacing in steep areas while applying full simplification on gentler terrain.
                    </div>
                  </div>
                </label>
              </div>

              {/* Discard Short Closed Contour Loops (Global Mapper Companion Option) */}
              <div className="p-3 rounded bg-slate-50 dark:bg-slate-900/75 border border-slate-200 dark:border-slate-800 space-y-2.5">
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={discardShortClosed}
                    onChange={(e) => setDiscardShortClosed(e.target.checked)}
                    className="accent-emerald-600 mt-0.5"
                  />
                  <div>
                    <div className="font-semibold text-slate-800 dark:text-slate-100">
                      Discard Closed Contour Loops Shorter Than Threshold
                    </div>
                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                      Removes tiny isolated closed rings caused by LiDAR micro-pits, rocks, or noise.
                    </div>
                  </div>
                </label>

                {discardShortClosed && (
                  <div className="pl-5 space-y-2">
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={1}
                        step="any"
                        value={discardShortClosedLength}
                        onChange={(e) => setDiscardShortClosedLength(Number(e.target.value))}
                        className="w-28 px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono tabular-nums"
                      />
                      <span className="text-slate-600 dark:text-slate-400 font-medium">
                        {intervalUnit === 'ft' ? 'feet (perimeter)' : 'meters (perimeter)'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {(intervalUnit === 'ft' ? [15, 25, 50, 100, 250, 500] : [5, 10, 15, 30, 75, 150]).map(
                        (v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => setDiscardShortClosedLength(v)}
                            className={`px-2 py-0.5 rounded border font-mono text-[10.5px] ${
                              discardShortClosedLength === v
                                ? 'bg-emerald-600 text-white border-emerald-500'
                                : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {v} {intervalUnit}
                          </button>
                        )
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {running && contourProgress && (
            <div className="p-3 rounded bg-slate-100 dark:bg-slate-900 border border-emerald-500/40 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] font-medium">
                <span className="text-slate-800 dark:text-slate-100 truncate">
                  {contourProgress.stage}
                </span>
                <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
                  {Math.max(0, Math.min(100, Math.round(contourProgress.percent)))}%
                </span>
              </div>
              <div className="h-2 w-full rounded bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all duration-150"
                  style={{
                    width: `${Math.max(2, Math.min(100, Math.round(contourProgress.percent)))}%`,
                  }}
                />
              </div>
              {contourProgress.detail && (
                <div className="text-[10.5px] font-mono text-slate-600 dark:text-slate-400 tabular-nums">
                  {contourProgress.detail}
                </div>
              )}
            </div>
          )}

          {statusMsg && !running && (
            <div className="p-2 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300">
              {statusMsg}
            </div>
          )}
        </div>

        <div className="px-4 py-3 flex items-center justify-end gap-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230] shrink-0">
          <button
            type="button"
            onClick={handleCancelOrClose}
            className={`px-3 py-1.5 text-xs font-medium rounded border ${
              running
                ? 'border-rose-500/60 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50'
                : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {running ? 'Cancel Generation' : 'Cancel'}
          </button>
          <button
            type="button"
            disabled={running || (sourceMode === 'grid' && !selectedGridLayer)}
            onClick={handleGenerate}
            className="px-4 py-1.5 text-xs font-semibold rounded bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
          >
            {running
              ? `Generating (${Math.round(contourProgress?.percent ?? 0)}%)...`
              : 'Generate Contours Layer'}
          </button>
        </div>
      </div>
    </div>
  );
};
