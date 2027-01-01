import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Grid3x3,
  Layers,
  Link2,
  Mountain,
  Pentagon,
  Sliders,
  Unlink2,
  X,
} from 'lucide-react';
import type {
  BBox,
  CropPolygonMask,
  GISLayer,
  TerrainShaderMode,
  UnitsSystem,
} from '../gis/types';
import { extractCropMaskOptions } from '../gis/polygonCrop';
import { haversineDistanceM } from '../gis/geoprocessing';
import {
  createElevationGridFromVectors,
  estimateAutoGridSpacingM,
  inspectVectorLayersForGridding,
  type InputElevationUnitMode,
  type VectorGridBoundsMode,
  type VectorGridMethod,
  type VectorGridSpacingMode,
} from '../gis/vectorElevationGrid';

const FT_PER_M = 3.280839895;
const M_PER_FT = 0.3048;
const MAX_GRID_DIM = 1024;

export interface VectorGridSessionState {
  selectedLayerIds: string[];
  layerName: string;
  elevationField: string;
  inputElevationUnit: InputElevationUnitMode;
  outputVerticalUnit: 'm' | 'ft';
  method: VectorGridMethod;
  spacingMode: VectorGridSpacingMode;
  spacingXInput: string;
  spacingYInput: string;
  lockSquare: boolean;
  tightness: number;
  idwPower: number;
  ignoreZeroElevations: boolean;
  flattenPolygons: boolean;
  densifyBreaklines: boolean;
  createTinLayer: boolean;
  minClampInput: string;
  maxClampInput: string;
  boundsMode: VectorGridBoundsMode;
  selectedCropId: string;
  shaderMode: TerrainShaderMode;
}

interface VectorElevationGridModalProps {
  layers: GISLayer[];
  panelSelectedLayerIds?: Set<string>;
  selectedFeatureIds: Set<string>;
  currentViewBBox: BBox;
  units: UnitsSystem;
  initialLayerIds?: string[] | null;
  initialCropMaskId?: string | null;
  persistedSession?: VectorGridSessionState | null;
  onPersistSession?: (state: VectorGridSessionState) => void;
  onRequestDrawCropPolygon: () => void;
  onCreatedLayers: (newLayers: GISLayer[], zoomBBox: BBox | null, summary: string) => void;
  onClose: () => void;
}

function formatElevRange(minM: number | null, maxM: number | null, unit: 'm' | 'ft'): string {
  if (minM === null || maxM === null) return 'No elevations';
  if (unit === 'ft') {
    return `${Math.round(minM * FT_PER_M).toLocaleString()}–${Math.round(maxM * FT_PER_M).toLocaleString()} ft`;
  }
  return `${minM.toFixed(1)}–${maxM.toFixed(1)} m`;
}

function formatSpacingNum(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '1';
  if (v >= 100) return String(Math.round(v));
  if (v >= 10) return Number(v.toFixed(1)).toString();
  return Number(v.toFixed(2)).toString();
}

export const VectorElevationGridModal: React.FC<VectorElevationGridModalProps> = ({
  layers,
  panelSelectedLayerIds,
  selectedFeatureIds,
  currentViewBBox,
  units,
  initialLayerIds,
  initialCropMaskId,
  persistedSession,
  onPersistSession,
  onRequestDrawCropPolygon,
  onCreatedLayers,
  onClose,
}) => {
  const defaultVertUnit: 'm' | 'ft' = units === 'imperial' ? 'ft' : 'm';
  const unitFactor = units === 'imperial' ? FT_PER_M : 1;
  const unitLabel = units === 'imperial' ? 'ft' : 'm';

  const allVectorLayers = useMemo(
    () => layers.filter((l) => l.kind === 'vector'),
    [layers]
  );

  // Core Global Mapper option states (restored from persistedSession if returning from crop draw)
  const [elevationField, setElevationField] = useState<string>(
    persistedSession?.elevationField ?? 'auto'
  );
  const [inputElevationUnit, setInputElevationUnit] = useState<InputElevationUnitMode>(
    persistedSession?.inputElevationUnit ?? 'auto'
  );
  const [ignoreZeroElevations, setIgnoreZeroElevations] = useState<boolean>(
    persistedSession?.ignoreZeroElevations ?? true
  );

  // Live inspection of all vector layers given current elevation field & unit rules
  const layerSummaries = useMemo(
    () =>
      inspectVectorLayersForGridding(
        allVectorLayers,
        units,
        elevationField,
        inputElevationUnit,
        ignoreZeroElevations
      ),
    [allVectorLayers, units, elevationField, inputElevationUnit, ignoreZeroElevations]
  );

  const summaryById = useMemo(() => {
    const map = new Map<string, (typeof layerSummaries)[number]>();
    for (const s of layerSummaries) map.set(s.layerId, s);
    return map;
  }, [layerSummaries]);

  const panelSelectedVectorIds = useMemo(() => {
    if (!panelSelectedLayerIds) return [];
    return allVectorLayers.filter((l) => panelSelectedLayerIds.has(l.id)).map((l) => l.id);
  }, [allVectorLayers, panelSelectedLayerIds]);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => {
    if (persistedSession && persistedSession.selectedLayerIds.length > 0) {
      const valid = persistedSession.selectedLayerIds.filter((id) =>
        allVectorLayers.some((l) => l.id === id)
      );
      if (valid.length > 0) return new Set(valid);
    }
    if (initialLayerIds && initialLayerIds.length > 0) {
      const valid = initialLayerIds.filter((id) => allVectorLayers.some((l) => l.id === id));
      if (valid.length > 0) return new Set(valid);
    }
    if (panelSelectedVectorIds.length >= 1) {
      return new Set(panelSelectedVectorIds);
    }
    const elevatedVisible = allVectorLayers
      .filter((l) => l.visible && (summaryById.get(l.id)?.elevatedVertexCount ?? 0) > 0)
      .map((l) => l.id);
    if (elevatedVisible.length > 0) return new Set(elevatedVisible);
    const anyElevated = allVectorLayers
      .filter((l) => (summaryById.get(l.id)?.elevatedVertexCount ?? 0) > 0)
      .map((l) => l.id);
    if (anyElevated.length > 0) return new Set(anyElevated);
    return new Set(allVectorLayers.map((l) => l.id));
  });

  const [layerName, setLayerName] = useState<string>(
    persistedSession?.layerName ?? 'Elevation Grid (3D Vectors)'
  );
  const [outputVerticalUnit, setOutputVerticalUnit] = useState<'m' | 'ft'>(
    persistedSession?.outputVerticalUnit ?? defaultVertUnit
  );
  const [method, setMethod] = useState<VectorGridMethod>(persistedSession?.method ?? 'tin');
  const [spacingMode, setSpacingMode] = useState<VectorGridSpacingMode>(
    persistedSession?.spacingMode ?? 'auto'
  );
  const [spacingXInput, setSpacingXInput] = useState<string>(
    persistedSession?.spacingXInput ?? (units === 'imperial' ? '10' : '3')
  );
  const [spacingYInput, setSpacingYInput] = useState<string>(
    persistedSession?.spacingYInput ?? (units === 'imperial' ? '10' : '3')
  );
  const [lockSquare, setLockSquare] = useState<boolean>(persistedSession?.lockSquare ?? true);
  const [tightness, setTightness] = useState<number>(persistedSession?.tightness ?? 0.65);
  const [idwPower, setIdwPower] = useState<number>(persistedSession?.idwPower ?? 2);
  const [flattenPolygons, setFlattenPolygons] = useState<boolean>(
    persistedSession?.flattenPolygons ?? true
  );
  const [densifyBreaklines, setDensifyBreaklines] = useState<boolean>(
    persistedSession?.densifyBreaklines ?? true
  );
  const [createTinLayer, setCreateTinLayer] = useState<boolean>(
    persistedSession?.createTinLayer ?? false
  );
  const [minClampInput, setMinClampInput] = useState<string>(
    persistedSession?.minClampInput ?? ''
  );
  const [maxClampInput, setMaxClampInput] = useState<string>(
    persistedSession?.maxClampInput ?? ''
  );
  const [boundsMode, setBoundsMode] = useState<VectorGridBoundsMode>(
    persistedSession?.boundsMode ?? 'all-data'
  );
  const [shaderMode, setShaderMode] = useState<TerrainShaderMode>(
    persistedSession?.shaderMode ?? 'hypsometric'
  );

  // Crop Polygon options (shared with Contour / Terrain Compare / Raster Calculator)
  const cropMaskOptions = useMemo<CropPolygonMask[]>(
    () => extractCropMaskOptions(layers, selectedFeatureIds),
    [layers, selectedFeatureIds]
  );

  const [selectedCropId, setSelectedCropId] = useState<string>(() => {
    if (initialCropMaskId && cropMaskOptions.some((o) => o.id === initialCropMaskId)) {
      return initialCropMaskId;
    }
    if (
      persistedSession?.selectedCropId &&
      cropMaskOptions.some((o) => o.id === persistedSession.selectedCropId)
    ) {
      return persistedSession.selectedCropId;
    }
    return '';
  });

  useEffect(() => {
    if (initialCropMaskId && cropMaskOptions.some((o) => o.id === initialCropMaskId)) {
      setSelectedCropId(initialCropMaskId);
      setBoundsMode('crop-polygon');
    }
  }, [initialCropMaskId, cropMaskOptions]);

  const activeCropMask = useMemo<CropPolygonMask | null>(
    () => cropMaskOptions.find((o) => o.id === selectedCropId) ?? null,
    [cropMaskOptions, selectedCropId]
  );

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selectedLayers = useMemo(
    () => allVectorLayers.filter((l) => selectedIds.has(l.id)),
    [allVectorLayers, selectedIds]
  );

  // Aggregate numeric attribute fields & combined stats across selected layers
  const combinedStats = useMemo(() => {
    const fieldSet = new Set<string>();
    let totalElevatedFeatures = 0;
    let totalElevatedVertices = 0;
    let minM = Infinity;
    let maxM = -Infinity;
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    let elevatedLayerCount = 0;

    for (const l of selectedLayers) {
      const s = summaryById.get(l.id);
      if (!s) continue;
      for (const f of s.numericFields) fieldSet.add(f);
      totalElevatedFeatures += s.elevatedFeatureCount;
      totalElevatedVertices += s.elevatedVertexCount;
      if (s.elevatedVertexCount > 0) elevatedLayerCount++;
      if (s.minM !== null && s.minM < minM) minM = s.minM;
      if (s.maxM !== null && s.maxM > maxM) maxM = s.maxM;
      if (s.bbox) {
        if (s.bbox.minLon < minLon) minLon = s.bbox.minLon;
        if (s.bbox.maxLon > maxLon) maxLon = s.bbox.maxLon;
        if (s.bbox.minLat < minLat) minLat = s.bbox.minLat;
        if (s.bbox.maxLat > maxLat) maxLat = s.bbox.maxLat;
      }
    }

    const dataBBox: BBox | null =
      Number.isFinite(minLon) && Number.isFinite(minLat)
        ? {
            minLon,
            minLat,
            maxLon: Math.max(maxLon, minLon + 1e-5),
            maxLat: Math.max(maxLat, minLat + 1e-5),
          }
        : null;

    return {
      fields: Array.from(fieldSet).sort(),
      totalElevatedFeatures,
      totalElevatedVertices,
      elevatedLayerCount,
      minM: Number.isFinite(minM) ? minM : null,
      maxM: Number.isFinite(maxM) ? maxM : null,
      dataBBox,
    };
  }, [selectedLayers, summaryById]);

  // Effective output bbox & live grid dimension estimate
  const gridPreview = useMemo(() => {
    const outBBox: BBox = activeCropMask
      ? activeCropMask.bbox
      : boundsMode === 'current-view'
        ? currentViewBBox
        : combinedStats.dataBBox ?? currentViewBBox;

    const midLon = (outBBox.minLon + outBBox.maxLon) / 2;
    const midLat = (outBBox.minLat + outBBox.maxLat) / 2;
    const widthM = Math.max(1, haversineDistanceM([outBBox.minLon, midLat], [outBBox.maxLon, midLat]));
    const heightM = Math.max(1, haversineDistanceM([midLon, outBBox.minLat], [midLon, outBBox.maxLat]));

    const autoEst = estimateAutoGridSpacingM(
      outBBox,
      combinedStats.totalElevatedVertices,
      MAX_GRID_DIM
    );

    let cols = autoEst.cols;
    let rows = autoEst.rows;
    let clamped = false;

    if (spacingMode === 'manual') {
      const sxUnits = Math.max(0.01, Number(spacingXInput) || autoEst.spacingM * unitFactor);
      const syUnits = Math.max(
        0.01,
        Number(lockSquare ? spacingXInput : spacingYInput) || sxUnits
      );
      const sxM = sxUnits / unitFactor;
      const syM = syUnits / unitFactor;
      const rawCols = Math.max(4, Math.round(widthM / sxM));
      const rawRows = Math.max(4, Math.round(heightM / syM));
      if (rawCols > MAX_GRID_DIM || rawRows > MAX_GRID_DIM) {
        clamped = true;
      }
      cols = Math.min(MAX_GRID_DIM, rawCols);
      rows = Math.min(MAX_GRID_DIM, rawRows);
    }

    const effSpacingXM = widthM / cols;
    const effSpacingYM = heightM / rows;

    return {
      outBBox,
      widthM,
      heightM,
      cols,
      rows,
      clamped,
      autoSpacingUnits: autoEst.spacingM * unitFactor,
      effSpacingXUnits: effSpacingXM * unitFactor,
      effSpacingYUnits: effSpacingYM * unitFactor,
    };
  }, [
    activeCropMask,
    boundsMode,
    currentViewBBox,
    combinedStats.dataBBox,
    combinedStats.totalElevatedVertices,
    spacingMode,
    spacingXInput,
    spacingYInput,
    lockSquare,
    unitFactor,
  ]);

  // Persist current session state on any change so Draw Crop Polygon restores everything
  const snapshotSession = (): VectorGridSessionState => ({
    selectedLayerIds: Array.from(selectedIds),
    layerName,
    elevationField,
    inputElevationUnit,
    outputVerticalUnit,
    method,
    spacingMode,
    spacingXInput,
    spacingYInput,
    lockSquare,
    tightness,
    idwPower,
    ignoreZeroElevations,
    flattenPolygons,
    densifyBreaklines,
    createTinLayer,
    minClampInput,
    maxClampInput,
    boundsMode,
    selectedCropId,
    shaderMode,
  });

  const handleDrawCropPolygon = () => {
    onPersistSession?.(snapshotSession());
    onRequestDrawCropPolygon();
  };

  const handleGenerate = () => {
    setErrorMsg(null);
    if (selectedLayers.length === 0) {
      setErrorMsg('Select at least one vector layer containing 3D features or elevation attributes.');
      return;
    }
    if (combinedStats.totalElevatedVertices < 3) {
      setErrorMsg(
        'Selected layers have fewer than 3 vertices with valid elevations. Try selecting a specific elevation attribute field or unchecking "Ignore Zero Elevations".'
      );
      return;
    }

    setBusy(true);
    // Defer slightly so React paints busy state before synchronous triangulation runs
    window.setTimeout(() => {
      try {
        const parseClampM = (raw: string): number | null => {
          if (raw.trim() === '') return null;
          const n = Number(raw);
          if (!Number.isFinite(n)) return null;
          return units === 'imperial' ? n * M_PER_FT : n;
        };

        const manualSX =
          spacingMode === 'manual'
            ? Math.max(0.01, (Number(spacingXInput) || gridPreview.autoSpacingUnits) / unitFactor)
            : undefined;
        const manualSY =
          spacingMode === 'manual'
            ? Math.max(
                0.01,
                (Number(lockSquare ? spacingXInput : spacingYInput) ||
                  gridPreview.autoSpacingUnits) / unitFactor
              )
            : undefined;

        const res = createElevationGridFromVectors({
          layerName: layerName.trim() || 'Elevation Grid (3D Vectors)',
          layers: selectedLayers,
          elevationField,
          inputElevationUnit,
          projectUnits: units,
          outputVerticalUnit,
          method,
          spacingMode,
          manualSpacingXM: manualSX,
          manualSpacingYM: manualSY,
          tightness,
          idwPower,
          ignoreZeroElevations,
          flattenPolygons,
          densifyBreaklines,
          minElevClampM: parseClampM(minClampInput),
          maxElevClampM: parseClampM(maxClampInput),
          boundsMode: activeCropMask ? 'crop-polygon' : boundsMode,
          currentViewBBox,
          cropPolygon: activeCropMask,
          shaderMode,
          createTinLayer: (method === 'tin' || method === 'tin-smooth') && createTinLayer,
          maxDimension: MAX_GRID_DIM,
        });

        const outLayers: GISLayer[] = res.tinLayer
          ? [res.tinLayer, res.demLayer]
          : [res.demLayer];

        const rangeStr = formatElevRange(res.stats.minM, res.stats.maxM, outputVerticalUnit);
        const cropStr = res.stats.croppedByLabel ? ` · cropped to "${res.stats.croppedByLabel}"` : '';
        const tinStr = res.tinLayer ? ` + TIN mesh (${res.stats.trianglesKept.toLocaleString()} tris)` : '';
        const summary = `Created "${res.demLayer.name}" (${res.stats.cols}×${res.stats.rows} cells · ${res.stats.sourceLayersUsed} vector ${res.stats.sourceLayersUsed === 1 ? 'layer' : 'layers'} · ${rangeStr}${cropStr}${tinStr} · ${res.stats.elapsedMs}ms)`;

        onPersistSession?.(snapshotSession());
        onCreatedLayers(outLayers, res.grid.bbox, summary);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to create elevation grid.');
      } finally {
        setBusy(false);
      }
    }, 20);
  };

  const isTinMethod = method === 'tin' || method === 'tin-smooth';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-3xl max-h-[92vh] rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="px-4 py-3 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Grid3x3 className="w-4 h-4 text-emerald-500 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                Create Elevation Grid from 3D Vector Data
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Combine 3D Points, Contours, Lines &amp; Polygons across multiple layers into a terrain DEM (TIN / Binning / IDW)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-4 text-xs overflow-y-auto">
          {/* 1. Multi-Layer 3D Vector Layer Selector */}
          <div className="p-3 rounded bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                <Layers className="w-3.5 h-3.5 text-emerald-500" />
                <span>Input Vector Layers ({selectedLayers.length} selected)</span>
              </div>
              <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
                {panelSelectedVectorIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedIds(new Set(panelSelectedVectorIds))}
                    className="px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
                  >
                    Panel Selection ({panelSelectedVectorIds.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds(
                      new Set(
                        layerSummaries
                          .filter((s) => s.elevatedVertexCount > 0)
                          .map((s) => s.layerId)
                      )
                    )
                  }
                  className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                >
                  All Elevated
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds(
                      new Set(allVectorLayers.filter((l) => l.visible).map((l) => l.id))
                    )
                  }
                  className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                >
                  Visible
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                >
                  Clear
                </button>
              </div>
            </div>

            {allVectorLayers.length === 0 ? (
              <div className="py-3 text-center text-[11px] text-slate-500 dark:text-slate-400">
                No vector layers loaded in this project. Import or digitize points, contours, lines, or polygons first.
              </div>
            ) : (
              <div className="max-h-40 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
                {allVectorLayers.map((l) => {
                  const s = summaryById.get(l.id);
                  const checked = selectedIds.has(l.id);
                  const swatch = l.symbology?.strokeColor ?? '#10b981';
                  const hasElev = (s?.elevatedVertexCount ?? 0) > 0;
                  return (
                    <label
                      key={l.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-900"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setSelectedIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(l.id);
                              else next.delete(l.id);
                              return next;
                            });
                          }}
                          className="accent-emerald-600 shrink-0"
                        />
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                          style={{ backgroundColor: swatch }}
                        />
                        <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                          {l.name}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 shrink-0">
                          {l.geometryType ?? 'Mixed'}
                        </span>
                        {s?.has3DZ && (
                          <span className="text-[10px] px-1 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono shrink-0">
                            3D Z
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-[10.5px] shrink-0 tabular-nums text-right">
                        {hasElev ? (
                          <span className="text-emerald-700 dark:text-emerald-300">
                            {s!.elevatedVertexCount.toLocaleString()} pts ·{' '}
                            {formatElevRange(s!.minM, s!.maxM, outputVerticalUnit)}
                          </span>
                        ) : (
                          <span className="text-slate-400">
                            {l.features?.length ?? 0} feat (no elev)
                          </span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}

            {/* Elevation Attribute & Unit Source */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <label className="space-y-1">
                <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                  Elevation Value Source / Attribute
                </span>
                <select
                  value={elevationField}
                  onChange={(e) => setElevationField(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                >
                  <option value="auto">Auto-Detect (3D Z Coordinates + Elevation Fields)</option>
                  {combinedStats.fields.map((field) => (
                    <option key={field} value={field}>
                      Attribute: {field}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                  Input Vector Elevation Units
                </span>
                <select
                  value={inputElevationUnit}
                  onChange={(e) => setInputElevationUnit(e.target.value as InputElevationUnitMode)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                >
                  <option value="auto">
                    Auto (Honors _ft / _m / Z · defaults to {units === 'imperial' ? 'Feet' : 'Meters'})
                  </option>
                  <option value="ft">Feet (ft)</option>
                  <option value="m">Meters (m)</option>
                </select>
              </label>
            </div>
          </div>

          {/* 2. Global Mapper Elevation Grid Options */}
          <div className="p-3 rounded bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
              <Sliders className="w-3.5 h-3.5 text-emerald-500" />
              <span>Elevation Grid Options</span>
            </div>

            {/* Description + Output Units + Initial Shader */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
              <label className="sm:col-span-6 space-y-1">
                <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                  Description (Output Grid Layer Name)
                </span>
                <input
                  type="text"
                  value={layerName}
                  onChange={(e) => setLayerName(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </label>

              <label className="sm:col-span-3 space-y-1">
                <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                  Vertical Units
                </span>
                <select
                  value={outputVerticalUnit}
                  onChange={(e) => setOutputVerticalUnit(e.target.value as 'm' | 'ft')}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                >
                  <option value="ft">Feet (ft)</option>
                  <option value="m">Meters (m)</option>
                </select>
              </label>

              <label className="sm:col-span-3 space-y-1">
                <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                  Terrain Shader
                </span>
                <select
                  value={shaderMode}
                  onChange={(e) => setShaderMode(e.target.value as TerrainShaderMode)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                >
                  <option value="hypsometric">Hypsometric Relief</option>
                  <option value="hillshade">Hillshade</option>
                  <option value="slope">Slope</option>
                  <option value="aspect">Aspect</option>
                  <option value="elevation-band">Elevation Bands</option>
                </select>
              </label>
            </div>

            {/* Grid Method */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
              <label className={method === 'idw' ? 'sm:col-span-9 space-y-1' : 'sm:col-span-12 space-y-1'}>
                <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                  Grid Method
                </span>
                <select
                  value={method}
                  onChange={(e) => setMethod(e.target.value as VectorGridMethod)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                >
                  <option value="tin">Triangulation (TIN — Delaunay Linear, Default)</option>
                  <option value="tin-smooth">Triangulation + Smooth (TIN with 3×3 Smoothing)</option>
                  <option value="bin-min">Binning — Minimum Value (DTM / Bare Ground)</option>
                  <option value="bin-max">Binning — Maximum Value (DSM / Canopy Top)</option>
                  <option value="bin-avg">Binning — Average Value</option>
                  <option value="idw">Inverse Distance Weighted (IDW — Smooth Scattered Points)</option>
                </select>
              </label>

              {method === 'idw' && (
                <label className="sm:col-span-3 space-y-1">
                  <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                    IDW Power (p)
                  </span>
                  <input
                    type="number"
                    min={0.5}
                    max={6}
                    step={0.5}
                    value={idwPower}
                    onChange={(e) => setIdwPower(Math.max(0.5, Math.min(6, Number(e.target.value) || 2)))}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100"
                  />
                </label>
              )}
            </div>

            {/* Grid Spacing (Auto vs Manual) */}
            <div className="space-y-2 pt-1 border-t border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                  Grid Spacing ({unitLabel})
                </span>
                <div className="inline-flex rounded border border-slate-300 dark:border-slate-700 overflow-hidden text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSpacingMode('auto')}
                    className={`px-2.5 py-1 font-medium transition-colors ${
                      spacingMode === 'auto'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                  >
                    Auto ({formatSpacingNum(gridPreview.autoSpacingUnits)} {unitLabel})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (spacingMode !== 'manual') {
                        const autoTxt = formatSpacingNum(gridPreview.autoSpacingUnits);
                        setSpacingXInput(autoTxt);
                        setSpacingYInput(autoTxt);
                      }
                      setSpacingMode('manual');
                    }}
                    className={`px-2.5 py-1 font-medium border-l border-slate-300 dark:border-slate-700 transition-colors ${
                      spacingMode === 'manual'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                  >
                    Manually Specify Spacing
                  </button>
                </div>
              </div>

              {spacingMode === 'manual' && (
                <div className="flex flex-wrap items-end gap-2">
                  <label className="flex-1 min-w-[120px] space-y-1">
                    <span className="text-[10.5px] text-slate-600 dark:text-slate-400">
                      X-Axis Spacing ({unitLabel})
                    </span>
                    <input
                      type="number"
                      min={0.05}
                      step="any"
                      value={spacingXInput}
                      onChange={(e) => {
                        setSpacingXInput(e.target.value);
                        if (lockSquare) setSpacingYInput(e.target.value);
                      }}
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !lockSquare;
                      setLockSquare(next);
                      if (next) setSpacingYInput(spacingXInput);
                    }}
                    title={lockSquare ? 'Square cells locked (X = Y)' : 'Independent X and Y spacing'}
                    className={`mb-0.5 p-1.5 rounded border transition-colors ${
                      lockSquare
                        ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-500'
                    }`}
                  >
                    {lockSquare ? <Link2 className="w-3.5 h-3.5" /> : <Unlink2 className="w-3.5 h-3.5" />}
                  </button>
                  <label className="flex-1 min-w-[120px] space-y-1">
                    <span className="text-[10.5px] text-slate-600 dark:text-slate-400">
                      Y-Axis Spacing ({unitLabel})
                    </span>
                    <input
                      type="number"
                      min={0.05}
                      step="any"
                      value={lockSquare ? spacingXInput : spacingYInput}
                      onChange={(e) => {
                        setSpacingYInput(e.target.value);
                        if (lockSquare) setSpacingXInput(e.target.value);
                      }}
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                    />
                  </label>
                </div>
              )}
            </div>

            {/* Grid Tightness (No-Data Distance Criteria) */}
            <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  Elevation Grid &ldquo;No Data&rdquo; Distance Criteria (Grid Tightness)
                </span>
                <span className="font-mono text-emerald-700 dark:text-emerald-300 tabular-nums">
                  {tightness >= 0.99
                    ? 'Loose (Fill Entire Convex Hull)'
                    : tightness <= 0.15
                      ? `Tight (${Math.round(tightness * 100)}%)`
                      : `${Math.round(tightness * 100)}%`}
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <span className="text-[10.5px] text-slate-500 shrink-0">Tight</span>
                <input
                  type="range"
                  min={0.05}
                  max={1}
                  step={0.05}
                  value={tightness}
                  onChange={(e) => setTightness(Number(e.target.value))}
                  className="flex-1 accent-emerald-600"
                />
                <span className="text-[10.5px] text-slate-500 shrink-0">Loose (No Gaps)</span>
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                {isTinMethod
                  ? 'Tight discards long outer/gap triangles as transparent NoData; Loose fills the entire convex hull.'
                  : 'Controls maximum gap-fill / search radius around sampled elevation points.'}
              </div>
            </div>

            {/* Global Mapper Feature Checkboxes + Optional Elevation Clamping */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 pt-2 border-t border-slate-200 dark:border-slate-800 text-[11px]">
              <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={ignoreZeroElevations}
                  onChange={(e) => setIgnoreZeroElevations(e.target.checked)}
                  className="accent-emerald-600"
                />
                <span>Ignore Zero Elevations (skip Z = 0)</span>
              </label>

              <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={flattenPolygons}
                  onChange={(e) => setFlattenPolygons(e.target.checked)}
                  className="accent-emerald-600"
                />
                <span>Flatten 3D Area Features (Polygons)</span>
              </label>

              <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={densifyBreaklines}
                  onChange={(e) => setDensifyBreaklines(e.target.checked)}
                  className="accent-emerald-600"
                />
                <span>Densify 3D Lines / Contours as Breaklines</span>
              </label>

              <label
                className={`flex items-center gap-2 cursor-pointer ${
                  isTinMethod
                    ? 'text-slate-700 dark:text-slate-300'
                    : 'text-slate-400 dark:text-slate-600'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={!isTinMethod}
                  checked={isTinMethod && createTinLayer}
                  onChange={(e) => setCreateTinLayer(e.target.checked)}
                  className="accent-emerald-600"
                />
                <span>Save Triangulation Network (TIN) Vector Layer</span>
              </label>
            </div>

            {/* Optional Min/Max Valid Elevation Clamp */}
            <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
              <label className="space-y-1">
                <span className="text-[10.5px] text-slate-600 dark:text-slate-400">
                  Min Valid Elevation Filter ({unitLabel}, optional)
                </span>
                <input
                  type="number"
                  step="any"
                  placeholder="No min filter"
                  value={minClampInput}
                  onChange={(e) => setMinClampInput(e.target.value)}
                  className="w-full px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10.5px] text-slate-600 dark:text-slate-400">
                  Max Valid Elevation Filter ({unitLabel}, optional)
                </span>
                <input
                  type="number"
                  step="any"
                  placeholder="No max filter"
                  value={maxClampInput}
                  onChange={(e) => setMaxClampInput(e.target.value)}
                  className="w-full px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </label>
            </div>
          </div>

          {/* 3. Grid Bounds & Crop to Polygon */}
          <div className="p-3 rounded bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                <Pentagon className="w-3.5 h-3.5 text-emerald-500" />
                <span>Grid Bounds &amp; Crop to Polygon (Optional)</span>
              </span>
              <button
                type="button"
                onClick={handleDrawCropPolygon}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-500/40 bg-emerald-500/10 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
              >
                <Pentagon className="w-3 h-3" />
                Draw Crop Polygon on Map
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                  Grid Extent
                </span>
                <select
                  value={activeCropMask ? 'crop-polygon' : boundsMode}
                  onChange={(e) => {
                    const next = e.target.value as VectorGridBoundsMode;
                    setBoundsMode(next);
                    if (next !== 'crop-polygon') setSelectedCropId('');
                  }}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                >
                  <option value="all-data">All Selected Vector Data Bounds</option>
                  <option value="current-view">Current Map Viewport Bounds</option>
                  {activeCropMask && (
                    <option value="crop-polygon">Cropped to Selected Polygon Boundary</option>
                  )}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                  Crop Grid to Polygon Boundary
                </span>
                <select
                  value={selectedCropId}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSelectedCropId(val);
                    if (val) setBoundsMode('crop-polygon');
                    else if (boundsMode === 'crop-polygon') setBoundsMode('all-data');
                  }}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                >
                  <option value="">None — Full rectangular grid bounds</option>
                  {cropMaskOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {activeCropMask && (
              <div className="text-[10.5px] text-emerald-700 dark:text-emerald-300">
                Triangulates using all selected vectors (including vertices outside the edge for smooth boundary interpolation), then crops grid cells strictly inside &ldquo;{activeCropMask.label}&rdquo; (outside cells written as NoData).
              </div>
            )}
          </div>

          {/* Live Output Summary */}
          <div className="p-2.5 rounded bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-300/70 dark:border-emerald-800/70 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
            <span className="text-slate-800 dark:text-slate-100">
              Output Grid:{' '}
              <strong className="text-emerald-700 dark:text-emerald-300">
                {gridPreview.cols.toLocaleString()} × {gridPreview.rows.toLocaleString()} cells
              </strong>{' '}
              <span className="text-slate-500 dark:text-slate-400">
                ({formatSpacingNum(gridPreview.effSpacingXUnits)} ×{' '}
                {formatSpacingNum(gridPreview.effSpacingYUnits)} {unitLabel}/cell)
              </span>
            </span>
            <span className="text-slate-700 dark:text-slate-300">
              Input:{' '}
              <strong>{combinedStats.totalElevatedVertices.toLocaleString()}</strong> elevated vertices (
              {formatElevRange(combinedStats.minM, combinedStats.maxM, outputVerticalUnit)})
            </span>
          </div>

          {gridPreview.clamped && (
            <div className="flex items-start gap-2 p-2 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-200">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-500" />
              <span>
                Requested manual spacing exceeds {MAX_GRID_DIM}×{MAX_GRID_DIM} cells and was scaled to{' '}
                <strong>
                  {gridPreview.cols}×{gridPreview.rows}
                </strong>{' '}
                ({formatSpacingNum(gridPreview.effSpacingXUnits)}×{formatSpacingNum(gridPreview.effSpacingYUnits)} {unitLabel}/cell). Use a Crop Polygon for finer spacing over a focused area.
              </span>
            </div>
          )}

          {errorMsg && (
            <div className="flex items-start gap-2 p-2.5 rounded bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 text-[11px] text-rose-700 dark:text-rose-200">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-500" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230] flex items-center justify-between gap-2 shrink-0 text-xs">
          <span className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
            <Mountain className="w-3.5 h-3.5 text-emerald-500" />
            <span>Output DEM works with Contours, Raster Calc, Terrain Compare &amp; GeoTIFF export</span>
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || combinedStats.totalElevatedVertices < 3}
              onClick={handleGenerate}
              className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-50"
            >
              {busy ? 'Building Elevation Grid...' : 'Create Elevation Grid'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
