import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  Image as ImageIcon,
  Mountain,
  X,
} from 'lucide-react';
import type {
  BBox,
  CRSDefinition,
  GISLayer,
  TerrainShaderMode,
  UnitsSystem,
} from '../gis/types';
import { CRS_PICKER_OPTIONS } from '../gis/projectionEngine';
import {
  evaluateTiffGeolocation,
  importTiffAsDEMLayer,
  importTiffAsRGBLayer,
  type TiffImportMode,
  type TiffInspectionResult,
} from '../gis/tiffImporter';

interface TiffImportModalProps {
  inspection: TiffInspectionResult;
  queueIndex: number;
  queueTotal: number;
  projectCrs: string;
  units: UnitsSystem;
  currentViewBBox: BBox;
  customCrsList: CRSDefinition[];
  onImported: (layer: GISLayer, zoomToBounds: BBox | null, summary: string) => void;
  onSkipOrClose: () => void;
}

const SAMPLE_FORMAT_LABELS: Record<number, string> = {
  1: 'Unsigned Int',
  2: 'Signed Int',
  3: 'IEEE Float',
};

function formatDistance(meters: number, units: UnitsSystem): string {
  if (!Number.isFinite(meters)) return '';
  if (units === 'imperial') {
    const miles = meters / 1609.344;
    if (miles < 0.2) return `${Math.round(meters * 3.28084).toLocaleString()} ft from current view`;
    if (miles < 10) return `${miles.toFixed(1)} mi from current view`;
    return `${Math.round(miles).toLocaleString()} mi from current view`;
  }
  const km = meters / 1000;
  if (km < 1) return `${Math.round(meters).toLocaleString()} m from current view`;
  if (km < 10) return `${km.toFixed(1)} km from current view`;
  return `${Math.round(km).toLocaleString()} km from current view`;
}

function formatRawNum(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) <= 180.5) return n.toFixed(5);
  return Math.round(n).toLocaleString();
}

export const TiffImportModal: React.FC<TiffImportModalProps> = ({
  inspection,
  queueIndex,
  queueTotal,
  projectCrs,
  units,
  currentViewBBox,
  customCrsList,
  onImported,
  onSkipOrClose,
}) => {
  const [mode, setMode] = useState<TiffImportMode>(inspection.recommendedMode);
  const [layerName, setLayerName] = useState<string>(
    inspection.fileName.replace(/\.[^.]+$/, '')
  );
  const [crsSelection, setCrsSelection] = useState<string>(() => {
    if (!inspection.rawCorners) return '__UNREFERENCED__';
    if (inspection.detectedProjection) return '__AUTO__';
    return projectCrs || 'EPSG:4326';
  });
  const [customCrsInput, setCustomCrsInput] = useState<string>('');
  const [transparentBlackCollar, setTransparentBlackCollar] = useState<boolean>(false);
  const [verticalUnit, setVerticalUnit] = useState<'auto' | 'm' | 'ft'>(() =>
    inspection.verticalUnitDetected ? 'auto' : units === 'imperial' ? 'ft' : 'm'
  );
  const [shaderMode, setShaderMode] = useState<TerrainShaderMode>('hypsometric');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Reset form cleanly when advancing to the next file in a multi-TIFF batch
  useEffect(() => {
    setMode(inspection.recommendedMode);
    setLayerName(inspection.fileName.replace(/\.[^.]+$/, ''));
    setCrsSelection(
      !inspection.rawCorners
        ? '__UNREFERENCED__'
        : inspection.detectedProjection
          ? '__AUTO__'
          : projectCrs || 'EPSG:4326'
    );
    setCustomCrsInput('');
    setTransparentBlackCollar(false);
    setVerticalUnit(
      inspection.verticalUnitDetected ? 'auto' : units === 'imperial' ? 'ft' : 'm'
    );
    setErrorMsg(null);
  }, [inspection, projectCrs, units]);

  const effectiveCrsArg =
    crsSelection === '__CUSTOM__' ? customCrsInput.trim() : crsSelection;

  const geoPreview = useMemo(
    () =>
      evaluateTiffGeolocation(
        inspection,
        effectiveCrsArg,
        currentViewBBox,
        customCrsList
      ),
    [inspection, effectiveCrsArg, currentViewBBox, customCrsList]
  );

  const groupedCrsOptions = useMemo(() => {
    const groups = new Map<string, typeof CRS_PICKER_OPTIONS>();
    for (const opt of CRS_PICKER_OPTIONS) {
      if (!groups.has(opt.group)) groups.set(opt.group, []);
      groups.get(opt.group)!.push(opt);
    }
    return Array.from(groups.entries());
  }, []);

  const handleImport = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      if (crsSelection !== '__UNREFERENCED__' && !geoPreview.valid) {
        setErrorMsg(
          geoPreview.warning ||
            'Please choose a valid Coordinate Reference System before importing.'
        );
        setBusy(false);
        return;
      }

      if (mode === 'rgb') {
        const layer = await importTiffAsRGBLayer(inspection, geoPreview, {
          layerName,
          transparentBlackCollar,
        });
        const summary = geoPreview.georeferenced
          ? `Imported RGB GeoTIFF "${layer.name}" (${inspection.width.toLocaleString()}×${inspection.height.toLocaleString()}px · ${geoPreview.crsCode})`
          : `Imported RGB TIFF "${layer.name}" (${inspection.width.toLocaleString()}×${inspection.height.toLocaleString()}px · placed in view)`;
        onImported(layer, geoPreview.georeferenced ? geoPreview.bbox : null, summary);
      } else {
        const layer = await importTiffAsDEMLayer(inspection, geoPreview, {
          layerName,
          verticalUnit,
          shaderMode,
        });
        const summary = geoPreview.georeferenced
          ? `Imported Elevation DEM "${layer.name}" (${layer.elevationGrid?.cols}×${layer.elevationGrid?.rows} cells · ${geoPreview.crsCode})`
          : `Imported Elevation DEM "${layer.name}" (${layer.elevationGrid?.cols}×${layer.elevationGrid?.rows} cells · placed in view)`;
        onImported(layer, geoPreview.georeferenced ? geoPreview.bbox : null, summary);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to import TIFF file.');
    } finally {
      setBusy(false);
    }
  };

  const sampleFmtText = SAMPLE_FORMAT_LABELS[inspection.sampleFormat] ?? 'Numeric';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-xl max-h-[92vh] rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="px-4 py-3 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230] shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {mode === 'rgb' ? (
                <ImageIcon className="w-4 h-4 text-emerald-500 shrink-0" />
              ) : (
                <Mountain className="w-4 h-4 text-emerald-500 shrink-0" />
              )}
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                Import GeoTIFF / TIFF Raster
                {queueTotal > 1 ? ` (${queueIndex + 1} of ${queueTotal})` : ''}
              </h2>
            </div>
            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate mt-0.5">
              {inspection.fileName} · {inspection.width.toLocaleString()}×{inspection.height.toLocaleString()} px ·{' '}
              {inspection.samplesPerPixel} {inspection.samplesPerPixel === 1 ? 'band' : 'bands'} ·{' '}
              {inspection.bitsPerSample}-bit {sampleFmtText}
            </div>
          </div>
          <button
            type="button"
            onClick={onSkipOrClose}
            className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 text-xs overflow-y-auto">
          {/* 1. Choose Import Mode: RGB Image vs Elevation DEM */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="font-semibold text-slate-800 dark:text-slate-100">
                How should TopoPress load this TIFF?
              </label>
              <span className="text-[10.5px] text-slate-500 dark:text-slate-400">
                {inspection.recommendedReason}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setMode('rgb')}
                className={`p-3 rounded border text-left transition-colors ${
                  mode === 'rgb'
                    ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-100'
                    : 'border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/40 text-slate-700 dark:text-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="flex items-center gap-1.5 font-semibold">
                    <ImageIcon className="w-4 h-4 text-emerald-500 shrink-0" />
                    RGB / Visual Image
                  </span>
                  {inspection.recommendedMode === 'rgb' && (
                    <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                      Detected
                    </span>
                  )}
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-1">
                  Aerial orthophoto, satellite imagery, drone map, or scanned topo sheet.
                </div>
              </button>

              <button
                type="button"
                onClick={() => setMode('dem')}
                className={`p-3 rounded border text-left transition-colors ${
                  mode === 'dem'
                    ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-100'
                    : 'border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/40 text-slate-700 dark:text-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="flex items-center gap-1.5 font-semibold">
                    <Mountain className="w-4 h-4 text-emerald-500 shrink-0" />
                    Elevation Grid (DEM)
                  </span>
                  {inspection.recommendedMode === 'dem' && (
                    <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                      Detected
                    </span>
                  )}
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-1">
                  Elevation data for hillshade, contours, profiles, raster calc &amp; 3D terrain.
                </div>
              </button>
            </div>
          </div>

          {/* 2. Geolocation & Coordinate Reference System Verification */}
          <div className="p-3 rounded bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                <Compass className="w-3.5 h-3.5 text-emerald-500" />
                <span>Geolocation &amp; Coordinate Reference System</span>
              </div>
              <span className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                Source: {inspection.geoRefSource}
                {inspection.worldFile ? ` (${inspection.worldFile.fileName})` : ''}
              </span>
            </div>

            {inspection.rawBounds && (
              <div className="text-[10.5px] font-mono text-slate-600 dark:text-slate-400 tabular-nums">
                Native Extent: X [{formatRawNum(inspection.rawBounds.minX)} … {formatRawNum(inspection.rawBounds.maxX)}] · Y [{formatRawNum(inspection.rawBounds.minY)} … {formatRawNum(inspection.rawBounds.maxY)}]
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                Source Coordinate System (CRS)
              </label>
              <select
                value={crsSelection}
                onChange={(e) => setCrsSelection(e.target.value)}
                disabled={!inspection.rawCorners}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 disabled:opacity-60"
              >
                {inspection.detectedProjection && (
                  <option value="__AUTO__">
                    Auto-Detected ({inspection.crsSourceLabel}): {inspection.detectedProjection.label}
                  </option>
                )}
                {projectCrs && (
                  <option value={projectCrs}>
                    Active Project CRS — {projectCrs}
                  </option>
                )}
                {customCrsList.length > 0 && (
                  <optgroup label="Project Custom CRSs">
                    {customCrsList.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code} — {c.name} ({c.units})
                      </option>
                    ))}
                  </optgroup>
                )}
                {groupedCrsOptions.map(([groupName, opts]) => (
                  <optgroup key={groupName} label={groupName}>
                    {opts.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
                <option value="__CUSTOM__">Custom EPSG / PROJ4 / WKT string...</option>
                <option value="__UNREFERENCED__">Unreferenced (place in current map view)</option>
              </select>

              {crsSelection === '__CUSTOM__' && (
                <input
                  type="text"
                  placeholder="Enter EPSG:xxxx, +proj=... string, or paste WKT from .prj file"
                  value={customCrsInput}
                  onChange={(e) => setCustomCrsInput(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              )}
            </div>

            {/* Live Projected Location Preview */}
            <div
              className={`p-2.5 rounded border text-[11px] space-y-1 ${
                !geoPreview.valid || geoPreview.warning
                  ? 'bg-amber-50 dark:bg-amber-950/35 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                  : 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              }`}
            >
              <div className="flex items-center justify-between gap-2 font-medium">
                <span className="flex items-center gap-1.5">
                  {!geoPreview.valid || geoPreview.warning ? (
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-500" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-500" />
                  )}
                  <span>
                    {geoPreview.georeferenced
                      ? `Geolocated (${geoPreview.crsCode})`
                      : 'Not Georeferenced'}
                  </span>
                </span>
                {geoPreview.georeferenced && (
                  <span className="font-mono text-[10.5px] tabular-nums opacity-85">
                    {formatDistance(geoPreview.distanceFromViewM, units)}
                  </span>
                )}
              </div>

              {geoPreview.valid && geoPreview.georeferenced && (
                <div className="font-mono text-[10.5px] tabular-nums opacity-90">
                  Center: {geoPreview.center[1].toFixed(5)}°, {geoPreview.center[0].toFixed(5)}° · Extent:{' '}
                  W {geoPreview.bbox.minLon.toFixed(4)}° to E {geoPreview.bbox.maxLon.toFixed(4)}°, S{' '}
                  {geoPreview.bbox.minLat.toFixed(4)}° to N {geoPreview.bbox.maxLat.toFixed(4)}°
                </div>
              )}

              {geoPreview.warning && (
                <div className="text-[10.5px] leading-snug">{geoPreview.warning}</div>
              )}
            </div>
          </div>

          {/* 3. Mode-specific options */}
          {mode === 'rgb' ? (
            <div className="p-3 rounded bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 space-y-2">
              <div className="font-semibold text-slate-800 dark:text-slate-100">
                RGB Imagery Options
              </div>
              <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={transparentBlackCollar}
                  onChange={(e) => setTransparentBlackCollar(e.target.checked)}
                  className="accent-emerald-600"
                />
                <span>
                  Make black collar / border pixels (RGB 0,0,0) transparent
                </span>
              </label>
            </div>
          ) : (
            <div className="p-3 rounded bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 space-y-2.5">
              <div className="font-semibold text-slate-800 dark:text-slate-100">
                Elevation Grid (DEM) Options
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">
                    Elevation Values Unit
                  </span>
                  <select
                    value={verticalUnit}
                    onChange={(e) => setVerticalUnit(e.target.value as 'auto' | 'm' | 'ft')}
                    className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    {inspection.verticalUnitDetected && (
                      <option value="auto">
                        Auto-Detected ({inspection.verticalUnitDetected === 'ft' ? 'Feet' : 'Meters'})
                      </option>
                    )}
                    <option value="ft">Feet (ft)</option>
                    <option value="m">Meters (m)</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">
                    Initial Terrain Shader
                  </span>
                  <select
                    value={shaderMode}
                    onChange={(e) => setShaderMode(e.target.value as TerrainShaderMode)}
                    className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="hypsometric">Hypsometric Color Ramp</option>
                    <option value="hillshade">Shaded Relief (Hillshade)</option>
                    <option value="slope">Slope Gradient</option>
                    <option value="aspect">Aspect Orientation</option>
                  </select>
                </label>
              </div>
            </div>
          )}

          {/* Layer Name */}
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
              Layer Name
            </span>
            <input
              type="text"
              value={layerName}
              onChange={(e) => setLayerName(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            />
          </label>

          {errorMsg && (
            <div className="p-2.5 rounded bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-[11px]">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 flex items-center justify-end gap-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230] shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={onSkipOrClose}
            className="px-3 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {queueTotal > 1 ? 'Skip File' : 'Cancel'}
          </button>
          <button
            type="button"
            disabled={busy || (crsSelection !== '__UNREFERENCED__' && !geoPreview.valid)}
            onClick={handleImport}
            className="px-4 py-1.5 text-xs font-semibold rounded bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
          >
            {busy
              ? 'Decoding TIFF...'
              : mode === 'rgb'
                ? 'Import as RGB Image'
                : 'Import as Elevation DEM'}
          </button>
        </div>
      </div>
    </div>
  );
};
