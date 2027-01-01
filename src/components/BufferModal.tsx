import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Layers,
  Maximize2,
  Minimize2,
  X,
} from 'lucide-react';
import type { GeoFeature, GISLayer, LonLat, UnitsSystem } from '../gis/types';
import {
  bufferFeature,
  formatArea,
  polygonAreaSqM,
  type BufferCornerJoin,
  type BufferDirection,
} from '../gis/geoprocessing';

type DistanceUnit = 'ft' | 'm' | 'yd' | 'mi' | 'km';

const UNIT_TO_METERS: Record<DistanceUnit, number> = {
  ft: 0.3048,
  m: 1,
  yd: 0.9144,
  mi: 1609.344,
  km: 1000,
};

const UNIT_LABELS: Record<DistanceUnit, string> = {
  ft: 'Feet (ft)',
  m: 'Meters (m)',
  yd: 'Yards (yd)',
  mi: 'Miles (mi)',
  km: 'Kilometers (km)',
};

const LAYER_COLORS = [
  { hex: '#06b6d4', label: 'Cyan' },
  { hex: '#10b981', label: 'Emerald' },
  { hex: '#f59e0b', label: 'Amber' },
  { hex: '#a855f7', label: 'Violet' },
  { hex: '#3b82f6', label: 'Blue' },
  { hex: '#ef4444', label: 'Red' },
];

export interface BufferApplyResult {
  bufferedFeatures: GeoFeature[];
  sourceLayerId: string;
  sourceFeatureIds: string[];
  outputMode: 'new-layer' | 'existing-layer';
  newLayerName: string;
  newLayerColor: string;
  targetLayerId: string | null;
  replaceSourceFeatures: boolean;
  summary: string;
}

interface BufferModalProps {
  layers: GISLayer[];
  activeLayerId: string | null;
  selectedFeatureIds: Set<string>;
  units: UnitsSystem;
  onApply: (result: BufferApplyResult) => void;
  onClose: () => void;
}

function featureAreaSqM(f: GeoFeature): number {
  if (f.geometry.type !== 'Polygon') return 0;
  const rings = f.geometry.coordinates as LonLat[][];
  if (!rings.length) return 0;
  let area = polygonAreaSqM(rings[0]);
  for (let h = 1; h < rings.length; h++) {
    area = Math.max(0, area - polygonAreaSqM(rings[h]));
  }
  return area;
}

export const BufferModal: React.FC<BufferModalProps> = ({
  layers,
  activeLayerId,
  selectedFeatureIds,
  units,
  onApply,
  onClose,
}) => {
  const vectorLayers = useMemo(
    () => layers.filter((l) => l.kind === 'vector' && (l.features?.length ?? 0) > 0),
    [layers]
  );

  const polygonLayers = useMemo(
    () =>
      layers.filter(
        (l) =>
          l.kind === 'vector' &&
          (l.geometryType === 'Polygon' ||
            (l.features ?? []).some((f) => f.geometry.type === 'Polygon'))
      ),
    [layers]
  );

  // Pick initial source layer: layer containing selected features > active vector layer > first visible vector layer
  const defaultSourceLayerId = useMemo(() => {
    if (selectedFeatureIds.size > 0) {
      const selLayer = vectorLayers.find((l) =>
        (l.features ?? []).some((f) => selectedFeatureIds.has(f.id))
      );
      if (selLayer) return selLayer.id;
    }
    const activeVec = vectorLayers.find((l) => l.id === activeLayerId);
    if (activeVec) return activeVec.id;
    const visVec = vectorLayers.find((l) => l.visible);
    return visVec?.id ?? vectorLayers[0]?.id ?? '';
  }, [activeLayerId, selectedFeatureIds, vectorLayers]);

  const [sourceLayerId, setSourceLayerId] = useState<string>(defaultSourceLayerId);
  const sourceLayer = useMemo(
    () => vectorLayers.find((l) => l.id === sourceLayerId) ?? null,
    [vectorLayers, sourceLayerId]
  );

  const selectedInSource = useMemo(() => {
    if (!sourceLayer?.features || selectedFeatureIds.size === 0) return [];
    return sourceLayer.features.filter((f) => selectedFeatureIds.has(f.id));
  }, [sourceLayer, selectedFeatureIds]);

  const [useSelectedOnly, setUseSelectedOnly] = useState<boolean>(selectedInSource.length > 0);
  const [direction, setDirection] = useState<BufferDirection>('outside');
  const [distanceInput, setDistanceInput] = useState<string>(units === 'imperial' ? '100' : '50');
  const [distanceUnit, setDistanceUnit] = useState<DistanceUnit>(
    units === 'imperial' ? 'ft' : 'm'
  );
  const [cornerJoin, setCornerJoin] = useState<BufferCornerJoin>('miter');
  const [miterLimitInput, setMiterLimitInput] = useState<string>('10');
  const [outputMode, setOutputMode] = useState<'new-layer' | 'existing-layer'>('new-layer');
  const [customLayerName, setCustomLayerName] = useState<string>('');
  const [layerNameTouched, setLayerNameTouched] = useState<boolean>(false);
  const [newLayerColor, setNewLayerColor] = useState<string>('#06b6d4');
  const [targetLayerId, setTargetLayerId] = useState<string>(() => {
    const srcIsPoly = polygonLayers.some((l) => l.id === defaultSourceLayerId);
    return srcIsPoly ? defaultSourceLayerId : polygonLayers[0]?.id ?? '';
  });
  const [replaceSourceFeatures, setReplaceSourceFeatures] = useState<boolean>(false);

  // Sync selected-only default if user switches source layer
  useEffect(() => {
    if (selectedInSource.length === 0) {
      setUseSelectedOnly(false);
    }
  }, [selectedInSource.length]);

  // Keep targetLayerId valid when switching source layer
  useEffect(() => {
    if (polygonLayers.some((l) => l.id === sourceLayerId)) {
      setTargetLayerId(sourceLayerId);
    } else if (!polygonLayers.some((l) => l.id === targetLayerId)) {
      setTargetLayerId(polygonLayers[0]?.id ?? '');
    }
  }, [polygonLayers, sourceLayerId, targetLayerId]);

  const workingFeatures = useMemo(() => {
    if (!sourceLayer?.features) return [];
    if (useSelectedOnly && selectedInSource.length > 0) return selectedInSource;
    return sourceLayer.features;
  }, [sourceLayer, useSelectedOnly, selectedInSource]);

  const polygonCount = useMemo(
    () => workingFeatures.filter((f) => f.geometry.type === 'Polygon').length,
    [workingFeatures]
  );

  const parsedDistance = Number(distanceInput);
  const validDistance = Number.isFinite(parsedDistance) && parsedDistance > 0;
  const distanceMeters = validDistance ? parsedDistance * UNIT_TO_METERS[distanceUnit] : 0;
  const parsedMiterLimit = Math.max(1.5, Number(miterLimitInput) || 10);

  const autoLayerName = useMemo(() => {
    const base = sourceLayer?.name ?? 'Buffer';
    const distStr = validDistance ? `${parsedDistance}${distanceUnit}` : '';
    const sideStr = polygonCount > 0 ? (direction === 'inside' ? 'Inside' : 'Outside') : 'Buffer';
    return `${base} (${distStr} ${sideStr} Offset)`.replace(/\s+/g, ' ').trim();
  }, [sourceLayer?.name, validDistance, parsedDistance, distanceUnit, polygonCount, direction]);

  const effectiveLayerName = layerNameTouched && customLayerName.trim() ? customLayerName.trim() : autoLayerName;

  // Live dry-run preview of buffered geometries & area metrics
  const preview = useMemo(() => {
    if (!validDistance || workingFeatures.length === 0) {
      return {
        buffered: [] as GeoFeature[],
        collapsedCount: 0,
        origAreaSqM: 0,
        outAreaSqM: 0,
        origVerts: 0,
        outVerts: 0,
      };
    }

    const buffered: GeoFeature[] = [];
    let collapsedCount = 0;
    let origAreaSqM = 0;
    let outAreaSqM = 0;
    let origVerts = 0;
    let outVerts = 0;

    for (const f of workingFeatures) {
      origAreaSqM += featureAreaSqM(f);
      if (f.geometry.type === 'Polygon') {
        const ring = (f.geometry.coordinates as LonLat[][])[0] ?? [];
        origVerts += Math.max(0, ring.length - 1);
      }
      const res = bufferFeature(f, {
        distanceMeters,
        direction,
        cornerJoin,
        miterLimit: parsedMiterLimit,
        units,
      });
      if (res) {
        buffered.push(res);
        outAreaSqM += featureAreaSqM(res);
        if (res.geometry.type === 'Polygon') {
          const ring = (res.geometry.coordinates as LonLat[][])[0] ?? [];
          outVerts += Math.max(0, ring.length - 1);
        }
      } else {
        collapsedCount++;
      }
    }

    return { buffered, collapsedCount, origAreaSqM, outAreaSqM, origVerts, outVerts };
  }, [validDistance, workingFeatures, distanceMeters, direction, cornerJoin, parsedMiterLimit, units]);

  const canApply =
    validDistance &&
    preview.buffered.length > 0 &&
    (outputMode === 'new-layer' || Boolean(targetLayerId));

  const handleRun = () => {
    if (!canApply || !sourceLayer) return;
    const sideLabel = polygonCount > 0 ? (direction === 'inside' ? 'inside' : 'outside') : 'outward';
    const collapsedSuffix =
      preview.collapsedCount > 0 ? ` (${preview.collapsedCount} collapsed)` : '';
    const targetName =
      outputMode === 'new-layer'
        ? effectiveLayerName
        : layers.find((l) => l.id === targetLayerId)?.name ?? 'existing layer';

    onApply({
      bufferedFeatures: preview.buffered,
      sourceLayerId: sourceLayer.id,
      sourceFeatureIds: workingFeatures.map((f) => f.id),
      outputMode,
      newLayerName: effectiveLayerName,
      newLayerColor,
      targetLayerId: outputMode === 'existing-layer' ? targetLayerId : null,
      replaceSourceFeatures:
        outputMode === 'existing-layer' &&
        targetLayerId === sourceLayer.id &&
        replaceSourceFeatures,
      summary: `Created ${preview.buffered.length} ${parsedDistance} ${distanceUnit} ${sideLabel} offset ${
        preview.buffered.length === 1 ? 'polygon' : 'polygons'
      } in "${targetName}"${collapsedSuffix}`,
    });
  };

  const presets =
    distanceUnit === 'mi' || distanceUnit === 'km'
      ? [0.1, 0.25, 0.5, 1, 2]
      : [25, 50, 100, 250, 500];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-4">
      <div className="w-full max-w-lg rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#131922] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0f141c]">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-cyan-500" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Buffer / Exact Polygon Offset
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Exact parallel-edge offset in local WGS84 metric coordinates
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-4 overflow-y-auto text-xs">
          {vectorLayers.length === 0 ? (
            <div className="p-4 rounded border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                No vector layers with features are loaded. Digitize or import a polygon, line, or point layer first.
              </div>
            </div>
          ) : (
            <>
              {/* Source Layer & Feature Scope */}
              <div className="space-y-2">
                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Source Vector Layer
                  </span>
                  <select
                    value={sourceLayerId}
                    onChange={(e) => setSourceLayerId(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    {vectorLayers.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name} ({l.features?.length ?? 0} {l.geometryType ?? 'features'})
                      </option>
                    ))}
                  </select>
                </label>

                {selectedInSource.length > 0 && (
                  <div className="flex items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => setUseSelectedOnly(true)}
                      className={`flex-1 py-1.5 px-2.5 rounded border text-xs font-medium transition-colors ${
                        useSelectedOnly
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      Selected Features ({selectedInSource.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseSelectedOnly(false)}
                      className={`flex-1 py-1.5 px-2.5 rounded border text-xs font-medium transition-colors ${
                        !useSelectedOnly
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      All Features in Layer ({sourceLayer?.features?.length ?? 0})
                    </button>
                  </div>
                )}
              </div>

              {/* Offset Direction: Outside vs Inside */}
              <div className="space-y-1.5">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Buffer Direction
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setDirection('outside')}
                    className={`flex items-center gap-2.5 px-3 py-2.5 rounded border text-left transition-colors ${
                      direction === 'outside'
                        ? 'bg-cyan-500/15 border-cyan-500 text-cyan-900 dark:text-cyan-200'
                        : 'bg-slate-50 dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Maximize2 className="w-4 h-4 text-cyan-500 shrink-0" />
                    <div>
                      <div className="font-semibold text-xs">Outside (Expand)</div>
                      <div className="text-[10.5px] opacity-75">Offset outward from edges</div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDirection('inside')}
                    disabled={polygonCount === 0}
                    className={`flex items-center gap-2.5 px-3 py-2.5 rounded border text-left transition-colors ${
                      polygonCount === 0
                        ? 'opacity-40 cursor-not-allowed bg-slate-100 dark:bg-slate-900/50 border-slate-300 dark:border-slate-800 text-slate-500'
                        : direction === 'inside'
                          ? 'bg-amber-500/15 border-amber-500 text-amber-900 dark:text-amber-200'
                          : 'bg-slate-50 dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Minimize2 className="w-4 h-4 text-amber-500 shrink-0" />
                    <div>
                      <div className="font-semibold text-xs">Inside (Inset)</div>
                      <div className="text-[10.5px] opacity-75">Shrink polygon inward</div>
                    </div>
                  </button>
                </div>
                {polygonCount === 0 && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Inside offset is available for Polygon features; Points and Lines buffer outward.
                  </p>
                )}
              </div>

              {/* Distance & Units */}
              <div className="space-y-1.5">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Buffer Distance
                </span>
                <div className="grid grid-cols-5 gap-2">
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    value={distanceInput}
                    onChange={(e) => setDistanceInput(e.target.value)}
                    placeholder="Distance"
                    className="col-span-3 px-2.5 py-1.5 rounded font-mono tabular-nums bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  />
                  <select
                    value={distanceUnit}
                    onChange={(e) => setDistanceUnit(e.target.value as DistanceUnit)}
                    className="col-span-2 px-2 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    {(Object.keys(UNIT_LABELS) as DistanceUnit[]).map((u) => (
                      <option key={u} value={u}>
                        {UNIT_LABELS[u]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[10.5px] text-slate-500 dark:text-slate-400">Presets:</span>
                  {presets.map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setDistanceInput(String(val))}
                      className={`px-2 py-0.5 rounded text-[11px] font-mono tabular-nums border transition-colors ${
                        Number(distanceInput) === val
                          ? 'bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 border-slate-800 dark:border-slate-200'
                          : 'bg-slate-50 dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {val} {distanceUnit}
                    </button>
                  ))}
                </div>
              </div>

              {/* Corner Style */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
                <div className={cornerJoin === 'miter' ? 'sm:col-span-2 space-y-1' : 'sm:col-span-3 space-y-1'}>
                  <span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Corner Style
                  </span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'miter', label: 'Miter (Exact)' },
                        { id: 'bevel', label: 'Bevel' },
                        { id: 'round', label: 'Round' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setCornerJoin(opt.id)}
                        className={`py-1.5 px-2 rounded border text-[11px] font-medium transition-colors ${
                          cornerJoin === opt.id
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                {cornerJoin === 'miter' && (
                  <label className="block space-y-1">
                    <span
                      className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"
                      title="Maximum miter spike ratio before auto-beveling razor-sharp acute angles"
                    >
                      Miter Limit
                    </span>
                    <input
                      type="number"
                      min="1.5"
                      max="50"
                      step="0.5"
                      value={miterLimitInput}
                      onChange={(e) => setMiterLimitInput(e.target.value)}
                      className="w-full px-2 py-1.5 rounded font-mono tabular-nums bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                    />
                  </label>
                )}
              </div>

              {/* Output Layer Destination */}
              <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Output Layer
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setOutputMode('new-layer')}
                    className={`py-1.5 px-2.5 rounded border text-xs font-medium transition-colors ${
                      outputMode === 'new-layer'
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    Place on New Layer
                  </button>
                  <button
                    type="button"
                    onClick={() => setOutputMode('existing-layer')}
                    disabled={polygonLayers.length === 0}
                    className={`py-1.5 px-2.5 rounded border text-xs font-medium transition-colors ${
                      polygonLayers.length === 0
                        ? 'opacity-40 cursor-not-allowed bg-slate-100 dark:bg-slate-900 border-slate-300 dark:border-slate-800 text-slate-500'
                        : outputMode === 'existing-layer'
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    Add to Existing Layer
                  </button>
                </div>

                {outputMode === 'new-layer' ? (
                  <div className="space-y-2">
                    <label className="block space-y-1">
                      <span className="text-[11px] text-slate-600 dark:text-slate-300">
                        New Layer Name
                      </span>
                      <input
                        type="text"
                        value={layerNameTouched ? customLayerName : autoLayerName}
                        onChange={(e) => {
                          setLayerNameTouched(true);
                          setCustomLayerName(e.target.value);
                        }}
                        className="w-full px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                      />
                    </label>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-slate-600 dark:text-slate-300">Color:</span>
                      <div className="flex items-center gap-1.5">
                        {LAYER_COLORS.map((c) => (
                          <button
                            key={c.hex}
                            type="button"
                            title={c.label}
                            onClick={() => setNewLayerColor(c.hex)}
                            className={`w-5 h-5 rounded-full border-2 transition-transform ${
                              newLayerColor === c.hex
                                ? 'border-slate-900 dark:border-white scale-110'
                                : 'border-transparent hover:scale-105'
                            }`}
                            style={{ backgroundColor: c.hex }}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label className="block space-y-1">
                      <span className="text-[11px] text-slate-600 dark:text-slate-300">
                        Destination Polygon Layer
                      </span>
                      <select
                        value={targetLayerId}
                        onChange={(e) => setTargetLayerId(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                      >
                        {polygonLayers.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {targetLayerId === sourceLayerId && (
                      <label className="flex items-center gap-2 text-[11.5px] text-slate-700 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={replaceSourceFeatures}
                          onChange={(e) => setReplaceSourceFeatures(e.target.checked)}
                          className="rounded border-slate-400"
                        />
                        <span>Replace original source feature(s) in-place</span>
                      </label>
                    )}
                  </div>
                )}
              </div>

              {/* Live Preview & Validation Readout */}
              <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0f141c] p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    {preview.buffered.length > 0 ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                    )}
                    Offset Geometry Preview
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
                    {workingFeatures.length} in → {preview.buffered.length} out
                  </span>
                </div>

                {preview.buffered.length > 0 && (
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400 font-mono tabular-nums pt-0.5">
                    <div>
                      Source Area: <span className="text-slate-900 dark:text-slate-100">{formatArea(preview.origAreaSqM, units)}</span>
                    </div>
                    <div>
                      Offset Area: <span className="text-slate-900 dark:text-slate-100">{formatArea(preview.outAreaSqM, units)}</span>
                    </div>
                    {polygonCount > 0 && (
                      <div className="col-span-2">
                        Vertices: <span className="text-slate-900 dark:text-slate-100">{preview.origVerts} → {preview.outVerts}</span>
                        {cornerJoin === 'miter' && preview.origVerts === preview.outVerts && (
                          <span className="text-emerald-600 dark:text-emerald-400 ml-1.5">
                            (exact 1:1 vertex offset)
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {preview.collapsedCount > 0 && (
                  <div className="text-[11px] text-amber-700 dark:text-amber-300 flex items-start gap-1.5 pt-1">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      {preview.collapsedCount}{' '}
                      {preview.collapsedCount === 1 ? 'polygon collapses' : 'polygons collapse'} completely
                      at {parsedDistance} {distanceUnit} inward. Reduce the inside distance to preserve{' '}
                      {preview.collapsedCount === 1 ? 'it' : 'them'}.
                    </span>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0f141c]">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canApply}
            onClick={handleRun}
            className={`px-3.5 py-1.5 rounded text-xs font-semibold transition-colors ${
              canApply
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-xs'
                : 'bg-slate-300 dark:bg-slate-800 text-slate-500 cursor-not-allowed'
            }`}
          >
            Create {direction === 'inside' && polygonCount > 0 ? 'Inside' : 'Outside'} Buffer
          </button>
        </div>
      </div>
    </div>
  );
};
