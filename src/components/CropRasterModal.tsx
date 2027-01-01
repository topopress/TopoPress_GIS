import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Layers,
  Loader2,
  Pentagon,
  Scissors,
  X,
} from 'lucide-react';
import type { CropPolygonMask, GISLayer, UnitsSystem } from '../gis/types';
import { bboxGroundMeters } from '../gis/demCompare';
import { extractCropMaskOptions } from '../gis/polygonCrop';
import {
  cropRasterLayer,
  describeRasterLayerType,
  getRasterLayerBBox,
  intersectBBox,
  isCroppableRasterLayer,
  type CropRasterResult,
  type RasterCropOutputMode,
} from '../gis/rasterCrop';

export interface CropRasterSessionState {
  sourceLayerId: string;
  outputMode: RasterCropOutputMode;
  invert: boolean;
  outputName: string;
  outputNameEdited: boolean;
  hideOriginal: boolean;
  zoomToCropped: boolean;
}

interface CropRasterModalProps {
  layers: GISLayer[];
  activeLayerId: string | null;
  selectedFeatureIds: Set<string>;
  units: UnitsSystem;
  initialSourceLayerId?: string | null;
  initialCropMaskId?: string | null;
  persistedSession?: CropRasterSessionState | null;
  onPersistSession?: (state: CropRasterSessionState) => void;
  onRequestDrawCropPolygon: () => void;
  onApplyCroppedLayer: (
    result: CropRasterResult,
    opts: {
      sourceLayerId: string;
      outputMode: RasterCropOutputMode;
      hideOriginal: boolean;
      zoomToCropped: boolean;
    }
  ) => void;
  onClose: () => void;
}

function buildDefaultCroppedName(layerName: string, invert: boolean): string {
  const clean = layerName.replace(/\s*\((Cropped|Cutout)\)\s*$/i, '').trim();
  return `${clean}${invert ? ' (Cutout)' : ' (Cropped)'}`;
}

function formatGroundSpan(meters: number, units: UnitsSystem): string {
  if (units === 'imperial') {
    const feet = meters * 3.280839895;
    if (feet >= 5280) return `${(feet / 5280).toFixed(2)} mi`;
    return `${Math.round(feet).toLocaleString()} ft`;
  }
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  return `${Math.round(meters).toLocaleString()} m`;
}

export const CropRasterModal: React.FC<CropRasterModalProps> = ({
  layers,
  activeLayerId,
  selectedFeatureIds,
  units,
  initialSourceLayerId,
  initialCropMaskId,
  persistedSession,
  onPersistSession,
  onRequestDrawCropPolygon,
  onApplyCroppedLayer,
  onClose,
}) => {
  const rasterLayers = useMemo(() => layers.filter(isCroppableRasterLayer), [layers]);

  const cropOptions = useMemo(
    () => extractCropMaskOptions(layers, selectedFeatureIds),
    [layers, selectedFeatureIds]
  );

  const resolveInitialSourceId = (): string => {
    if (
      initialSourceLayerId &&
      rasterLayers.some((l) => l.id === initialSourceLayerId)
    ) {
      return initialSourceLayerId;
    }
    if (
      persistedSession?.sourceLayerId &&
      rasterLayers.some((l) => l.id === persistedSession.sourceLayerId)
    ) {
      return persistedSession.sourceLayerId;
    }
    if (activeLayerId && rasterLayers.some((l) => l.id === activeLayerId)) {
      return activeLayerId;
    }
    // Prefer local raster layers (DEM / GeoTIFF / MBTiles) before online basemaps
    const localRaster = rasterLayers.find((l) => l.kind === 'raster');
    return localRaster?.id ?? rasterLayers[0]?.id ?? '';
  };

  const [sourceLayerId, setSourceLayerId] = useState<string>(resolveInitialSourceId);
  const [outputMode, setOutputMode] = useState<RasterCropOutputMode>(
    persistedSession?.outputMode ?? 'new-layer'
  );
  const [invert, setInvert] = useState<boolean>(persistedSession?.invert ?? false);
  const [hideOriginal, setHideOriginal] = useState<boolean>(
    persistedSession?.hideOriginal ?? true
  );
  const [zoomToCropped, setZoomToCropped] = useState<boolean>(
    persistedSession?.zoomToCropped ?? false
  );

  const initialSourceLayer = rasterLayers.find((l) => l.id === sourceLayerId) ?? rasterLayers[0];
  const [outputName, setOutputName] = useState<string>(
    persistedSession?.outputName ||
      (initialSourceLayer ? buildDefaultCroppedName(initialSourceLayer.name, invert) : 'Cropped Raster')
  );
  const [outputNameEdited, setOutputNameEdited] = useState<boolean>(
    persistedSession?.outputNameEdited ?? false
  );

  const [selectedMaskId, setSelectedMaskId] = useState<string>(() => {
    if (initialCropMaskId && cropOptions.some((o) => o.id === initialCropMaskId)) {
      return initialCropMaskId;
    }
    return cropOptions[0]?.id ?? '';
  });

  const [isApplying, setIsApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Sync newly drawn polygon when returning from the 2D map
  useEffect(() => {
    if (initialCropMaskId && cropOptions.some((o) => o.id === initialCropMaskId)) {
      setSelectedMaskId(initialCropMaskId);
      setErrorMsg(null);
    } else if (!selectedMaskId && cropOptions.length > 0) {
      setSelectedMaskId(cropOptions[0].id);
    }
  }, [initialCropMaskId, cropOptions, selectedMaskId]);

  const sourceLayer = useMemo(
    () => rasterLayers.find((l) => l.id === sourceLayerId) ?? null,
    [rasterLayers, sourceLayerId]
  );

  const selectedMask: CropPolygonMask | null = useMemo(
    () => cropOptions.find((o) => o.id === selectedMaskId) ?? null,
    [cropOptions, selectedMaskId]
  );

  // Keep auto-generated output layer name synchronized unless user edited it manually
  useEffect(() => {
    if (!outputNameEdited && sourceLayer) {
      setOutputName(buildDefaultCroppedName(sourceLayer.name, invert));
    }
  }, [sourceLayer, invert, outputNameEdited]);

  const overlapInfo = useMemo(() => {
    if (!sourceLayer || !selectedMask) return null;
    const polyDims = bboxGroundMeters(selectedMask.bbox);
    const srcBBox = getRasterLayerBBox(sourceLayer);
    const overlaps = invert || !srcBBox || intersectBBox(srcBBox, selectedMask.bbox) !== null;
    return {
      polyWidthM: polyDims.widthM,
      polyHeightM: polyDims.heightM,
      overlaps,
      isBounded: Boolean(srcBBox),
    };
  }, [sourceLayer, selectedMask, invert]);

  const handleDrawPolygon = () => {
    onPersistSession?.({
      sourceLayerId,
      outputMode,
      invert,
      outputName,
      outputNameEdited,
      hideOriginal,
      zoomToCropped,
    });
    onRequestDrawCropPolygon();
  };

  const handleApply = async () => {
    if (!sourceLayer) {
      setErrorMsg('Select a raster or imagery layer to crop.');
      return;
    }
    if (!selectedMask) {
      setErrorMsg('Select an existing polygon or draw a crop polygon on the 2D map.');
      return;
    }

    setErrorMsg(null);
    setIsApplying(true);
    try {
      const result = await cropRasterLayer(sourceLayer, {
        mask: selectedMask,
        outputMode,
        invert,
        outputName: outputName.trim() || buildDefaultCroppedName(sourceLayer.name, invert),
      });
      onApplyCroppedLayer(result, {
        sourceLayerId: sourceLayer.id,
        outputMode,
        hideOriginal,
        zoomToCropped,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to crop raster layer.');
    } finally {
      setIsApplying(false);
    }
  };

  const materializationNote = useMemo(() => {
    if (!sourceLayer) return '';
    if (outputMode === 'in-place') {
      return 'Applies a live, reversible polygon clip mask directly to this layer. You can clear the crop anytime from the Layer Panel context menu.';
    }
    if (sourceLayer.elevationGrid) {
      return 'Creates a new trimmed Elevation Grid (DEM) with NoData outside the polygon — ready for 2D/3D display, contours, profiles, and GeoTIFF export.';
    }
    if (sourceLayer.georeferencedImage) {
      return 'Creates a new alpha-masked transparent PNG georeferenced raster layer cropped to the polygon extent — visible immediately in 2D and 3D views.';
    }
    return 'Creates a new polygon-clipped layer that renders crisp tiles at every zoom level directly in the map view without exporting.';
  }, [sourceLayer, outputMode]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-xl rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-4 py-3 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230]">
          <div className="flex items-center gap-2">
            <Scissors className="w-4 h-4 text-emerald-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Crop Raster Layer by Polygon
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-4 overflow-y-auto text-xs text-slate-700 dark:text-slate-200">
          {rasterLayers.length === 0 ? (
            <div className="rounded border border-amber-400/50 bg-amber-50 dark:bg-amber-950/30 p-3 flex items-start gap-2 text-amber-800 dark:text-amber-200">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                No raster or imagery layers are loaded in the project. Import a GeoTIFF, DEM,
                georeferenced image, MBTiles archive, or add an online imagery layer first.
              </div>
            </div>
          ) : (
            <>
              {/* 1. Source Raster Layer */}
              <div className="space-y-1.5">
                <label className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                  <Layers className="w-3.5 h-3.5 text-sky-500" />
                  <span>Source Raster / Imagery Layer</span>
                </label>
                <select
                  value={sourceLayerId}
                  onChange={(e) => {
                    setSourceLayerId(e.target.value);
                    setErrorMsg(null);
                  }}
                  className="w-full px-2.5 py-2 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100"
                >
                  {rasterLayers.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} — {describeRasterLayerType(l)}
                    </option>
                  ))}
                </select>
                {sourceLayer && (
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between">
                    <span>
                      Type: <span className="font-mono">{describeRasterLayerType(sourceLayer)}</span>
                    </span>
                    {sourceLayer.cropMask && (
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                        Currently masked
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* 2. Crop Polygon Boundary */}
              <div className="space-y-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                    <Pentagon className="w-3.5 h-3.5 text-emerald-500" />
                    <span>Crop Polygon Boundary</span>
                  </label>
                  <button
                    type="button"
                    onClick={handleDrawPolygon}
                    className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-medium flex items-center gap-1.5 transition-colors"
                  >
                    <Pentagon className="w-3 h-3" />
                    <span>Draw Polygon on Map</span>
                  </button>
                </div>

                {cropOptions.length > 0 ? (
                  <select
                    value={selectedMaskId}
                    onChange={(e) => {
                      setSelectedMaskId(e.target.value);
                      setErrorMsg(null);
                    }}
                    className="w-full px-2.5 py-2 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100"
                  >
                    {cropOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="rounded border border-dashed border-slate-300 dark:border-slate-700 p-2.5 text-[11px] text-slate-500 dark:text-slate-400">
                    No polygon features exist yet. Click{' '}
                    <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                      Draw Polygon on Map
                    </span>{' '}
                    to digitize a crop boundary directly on the 2D map.
                  </div>
                )}

                {selectedMask && overlapInfo && (
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-500 dark:text-slate-400 font-mono">
                      Extent: {formatGroundSpan(overlapInfo.polyWidthM, units)} ×{' '}
                      {formatGroundSpan(overlapInfo.polyHeightM, units)} ({selectedMask.polygons.length}{' '}
                      {selectedMask.polygons.length === 1 ? 'polygon' : 'polygons'})
                    </span>
                    {overlapInfo.overlaps ? (
                      <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Valid overlap</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium">
                        <AlertCircle className="w-3.5 h-3.5" />
                        <span>Outside raster bounds</span>
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* 3. Crop Region (Inside vs Cutout) */}
              <div className="space-y-1.5">
                <span className="font-semibold text-slate-800 dark:text-slate-100 block">
                  Crop Region
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setInvert(false)}
                    className={`px-3 py-2 rounded border text-left transition-colors ${
                      !invert
                        ? 'border-emerald-500 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200 font-semibold'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div>Keep Inside Polygon</div>
                    <div className="text-[10.5px] font-normal opacity-80 mt-0.5">
                      Hide everything outside the polygon
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setInvert(true)}
                    className={`px-3 py-2 rounded border text-left transition-colors ${
                      invert
                        ? 'border-emerald-500 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200 font-semibold'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div>Cut Out Inside (Invert)</div>
                    <div className="text-[10.5px] font-normal opacity-80 mt-0.5">
                      Punch a transparent hole inside polygon
                    </div>
                  </button>
                </div>
              </div>

              {/* 4. Output Mode */}
              <div className="space-y-2.5">
                <span className="font-semibold text-slate-800 dark:text-slate-100 block">
                  Map View Output
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setOutputMode('new-layer')}
                    className={`px-3 py-2 rounded border text-left transition-colors ${
                      outputMode === 'new-layer'
                        ? 'border-sky-500 bg-sky-500/10 text-sky-900 dark:text-sky-200 font-semibold'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div>Create New Cropped Layer</div>
                    <div className="text-[10.5px] font-normal opacity-80 mt-0.5">
                      Keeps original layer untouched
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setOutputMode('in-place')}
                    className={`px-3 py-2 rounded border text-left transition-colors ${
                      outputMode === 'in-place'
                        ? 'border-sky-500 bg-sky-500/10 text-sky-900 dark:text-sky-200 font-semibold'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div>Crop Existing Layer In-Place</div>
                    <div className="text-[10.5px] font-normal opacity-80 mt-0.5">
                      Reversible live crop mask
                    </div>
                  </button>
                </div>

                {outputMode === 'new-layer' && (
                  <label className="block space-y-1">
                    <span className="text-slate-500 dark:text-slate-400">Output Layer Name</span>
                    <input
                      type="text"
                      value={outputName}
                      onChange={(e) => {
                        setOutputName(e.target.value);
                        setOutputNameEdited(true);
                      }}
                      className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                    />
                  </label>
                )}

                <div className="flex flex-col gap-1.5 pt-0.5">
                  {outputMode === 'new-layer' && (
                    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={hideOriginal}
                        onChange={(e) => setHideOriginal(e.target.checked)}
                        className="rounded border-slate-400 accent-emerald-600"
                      />
                      <span>Hide original layer after cropping (shows cropped raster cleanly)</span>
                    </label>
                  )}
                  <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={zoomToCropped}
                      onChange={(e) => setZoomToCropped(e.target.checked)}
                      className="rounded border-slate-400 accent-emerald-600"
                    />
                    <span>Zoom map to cropped raster extent</span>
                  </label>
                </div>

                {materializationNote && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    {materializationNote}
                  </p>
                )}
              </div>

              {errorMsg && (
                <div className="rounded border border-rose-500/50 bg-rose-500/10 p-2.5 flex items-start gap-2 text-rose-700 dark:text-rose-300 text-[11.5px]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={isApplying}
            className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleApply()}
            disabled={
              isApplying ||
              !sourceLayer ||
              !selectedMask ||
              Boolean(overlapInfo && !overlapInfo.overlaps)
            }
            className="px-4 py-1.5 text-xs font-semibold rounded bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isApplying ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Cropping...</span>
              </>
            ) : (
              <>
                <Scissors className="w-3.5 h-3.5" />
                <span>
                  {outputMode === 'new-layer' ? 'Add Cropped Raster to Map' : 'Apply Crop to Layer'}
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
