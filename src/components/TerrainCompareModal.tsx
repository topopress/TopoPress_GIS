import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  CheckCircle2,
  Download,
  FileUp,
  Globe,
  Layers,
  Loader2,
  Pentagon,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BBox,
  CropPolygonMask,
  GISLayer,
  TerrainShaderMode,
  UnitsSystem,
} from '../gis/types';
import {
  bboxGroundMeters,
  compareElevationGrids,
  createDEMLayerFromGrid,
  elevationGridToASCIIGrid,
  elevationGridToGeoTIFFBlob,
  fromUSGS3DEPGrid,
  parseDEMFile,
  renderElevationGridToCanvas,
  sampleElevationGridAt,
  type DemCompareOperation,
  type DemCompareResult,
  type DemExtentMode,
  type DemInputItem,
  type DemNoDataMode,
  type DemResampleMode,
  type DemResolutionMode,
} from '../gis/demCompare';
import { fetchUSGS3DEPElevationGrid } from '../gis/elevation';
import { extractCropMaskOptions } from '../gis/polygonCrop';

const M_TO_FT = 3.280839895;
const FT_TO_M = 0.3048;
const M3_TO_YD3 = 1.307950619;

export interface CompareSessionEntry extends DemInputItem {
  selected: boolean;
  fromProject: boolean;
}

interface TerrainCompareModalProps {
  layers: GISLayer[];
  selectedFeatureIds: Set<string>;
  currentViewBBox: BBox;
  units: UnitsSystem;
  offlineMode: boolean;
  initialCropMaskId?: string | null;
  persistedEntries?: CompareSessionEntry[];
  onPersistEntries?: (entries: CompareSessionEntry[]) => void;
  onRequestDrawCropPolygon: () => void;
  onAddLayers: (newLayers: GISLayer[], zoomToBBox?: BBox, toastMsg?: string) => void;
  onClose: () => void;
}

const OP_CARDS: Array<{
  id: DemCompareOperation;
  label: string;
  shortTag: string;
  desc: string;
}> = [
  {
    id: 'min',
    label: 'Minimum Elevation',
    shortTag: 'LOWEST CELL',
    desc: 'Outputs the lowest elevation value across all compared DEM grids at every grid cell.',
  },
  {
    id: 'max',
    label: 'Maximum Elevation',
    shortTag: 'HIGHEST CELL',
    desc: 'Outputs the highest elevation value across all compared DEM grids at every grid cell.',
  },
  {
    id: 'mean',
    label: 'Mean Elevation',
    shortTag: 'AVERAGE',
    desc: 'Computes the arithmetic average of all valid DEM cells at each grid location.',
  },
  {
    id: 'diff',
    label: 'Difference (1st − 2nd)',
    shortTag: 'CUT / FILL',
    desc: 'Subtracts the second selected DEM from the first and computes Cut/Fill earthwork volumes.',
  },
  {
    id: 'range',
    label: 'Elevation Range (Max − Min)',
    shortTag: 'SPREAD',
    desc: 'Calculates the vertical spread between the highest and lowest DEM value at each cell.',
  },
];

function defaultOutputName(op: DemCompareOperation): string {
  switch (op) {
    case 'min':
      return 'DEM Compare — Minimum Elevation';
    case 'max':
      return 'DEM Compare — Maximum Elevation';
    case 'mean':
      return 'DEM Compare — Mean Elevation';
    case 'diff':
      return 'DEM Compare — Elevation Difference (A − B)';
    case 'range':
      return 'DEM Compare — Elevation Range (Max − Min)';
  }
}

export const TerrainCompareModal: React.FC<TerrainCompareModalProps> = ({
  layers,
  selectedFeatureIds,
  currentViewBBox,
  units,
  offlineMode,
  initialCropMaskId,
  persistedEntries,
  onPersistEntries,
  onRequestDrawCropPolygon,
  onAddLayers,
  onClose,
}) => {
  const isImperial = units === 'imperial';
  const unitLabel = isImperial ? 'ft' : 'm';

  const fmtElev = (m: number) =>
    isImperial ? `${(m * M_TO_FT).toFixed(2)} ft` : `${m.toFixed(2)} m`;
  const fmtGround = (m: number) =>
    isImperial ? `${(m * M_TO_FT).toFixed(2)} ft` : `${m.toFixed(2)} m`;
  const fmtVol = (m3: number) =>
    isImperial
      ? `${(m3 * M3_TO_YD3).toLocaleString(undefined, { maximumFractionDigits: 1 })} yd³`
      : `${m3.toLocaleString(undefined, { maximumFractionDigits: 1 })} m³`;

  // Initialize entries by merging persisted session DEMs with any real DEM raster layers in the project
  const [entries, setEntries] = useState<CompareSessionEntry[]>(() => {
    const projectDems: CompareSessionEntry[] = layers
      .filter((l) => l.kind === 'raster' && Boolean(l.elevationGrid))
      .map((l) => ({
        id: l.id,
        name: l.name,
        grid: l.elevationGrid!,
        selected: true,
        fromProject: true,
      }));
    if (!persistedEntries || persistedEntries.length === 0) return projectDems;
    const seen = new Set(persistedEntries.map((e) => e.id));
    return [...persistedEntries, ...projectDems.filter((p) => !seen.has(p.id))];
  });

  useEffect(() => {
    onPersistEntries?.(entries);
  }, [entries, onPersistEntries]);

  // Discover all available polygon crop masks (selected polygons, polygon layers, individual features)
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
    return '';
  });

  useEffect(() => {
    if (initialCropMaskId && cropMaskOptions.some((o) => o.id === initialCropMaskId)) {
      setSelectedCropId(initialCropMaskId);
    }
  }, [initialCropMaskId, cropMaskOptions]);

  const activeCropMask = useMemo<CropPolygonMask | null>(
    () => cropMaskOptions.find((o) => o.id === selectedCropId) ?? null,
    [cropMaskOptions, selectedCropId]
  );

  const [incomingUnit, setIncomingUnit] = useState<'auto' | 'm' | 'ft'>('auto');
  const [alsoAddImportsToMap, setAlsoAddImportsToMap] = useState<boolean>(true);
  const [isDraggingFiles, setIsDraggingFiles] = useState<boolean>(false);
  const [loadingFiles, setLoadingFiles] = useState<boolean>(false);
  const [fetching3DEP, setFetching3DEP] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  // Comparison parameters
  const [operation, setOperation] = useState<DemCompareOperation>('min');
  const [extentMode, setExtentMode] = useState<DemExtentMode>('union');
  const [noDataMode, setNoDataMode] = useState<DemNoDataMode>('ignore');
  const [resampleMode, setResampleMode] = useState<DemResampleMode>('bilinear');
  const [resolutionMode, setResolutionMode] = useState<DemResolutionMode>('finest');
  const [customGroundSize, setCustomGroundSize] = useState<number>(isImperial ? 5 : 2);
  const [customCols, setCustomCols] = useState<number>(512);
  const [customRows, setCustomRows] = useState<number>(512);
  const [shaderMode, setShaderMode] = useState<TerrainShaderMode>('hypsometric');
  const [outputName, setOutputName] = useState<string>(() => defaultOutputName('min'));
  const [nameEditedManually, setNameEditedManually] = useState<boolean>(false);
  const [exportUnit, setExportUnit] = useState<'m' | 'ft'>(isImperial ? 'ft' : 'm');

  // Comparison result & preview hover readout
  const [running, setRunning] = useState<boolean>(false);
  const [result, setResult] = useState<DemCompareResult | null>(null);
  const [addedToMap, setAddedToMap] = useState<boolean>(false);
  const [hoverElevM, setHoverElevM] = useState<number | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);

  const selectedEntries = useMemo(() => entries.filter((e) => e.selected), [entries]);

  const handleOperationChange = (nextOp: DemCompareOperation) => {
    setOperation(nextOp);
    if (!nameEditedManually) {
      setOutputName(defaultOutputName(nextOp));
    }
    setResult(null);
    setAddedToMap(false);
  };

  // Render preview canvas whenever result or shaderMode changes (with optional crop polygon outline)
  useEffect(() => {
    if (!result || !previewCanvasRef.current) return;
    const canvas = previewCanvasRef.current;
    renderElevationGridToCanvas(
      result.grid,
      {
        mode: shaderMode,
        azimuth: 315,
        altitude: 45,
        zFactor: 1.5,
        minElevationM: result.stats.minM,
        maxElevationM: result.stats.maxM,
        contourOverlay: false,
      },
      {
        divergingDiff: operation === 'diff',
        targetCanvas: canvas,
      }
    );
    if (activeCropMask && result.stats.croppedByLabel) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const { bbox } = result.grid;
        const lonSpan = Math.max(1e-9, bbox.maxLon - bbox.minLon);
        const latSpan = Math.max(1e-9, bbox.maxLat - bbox.minLat);
        ctx.save();
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = Math.max(1, Math.min(canvas.width, canvas.height) / 140);
        for (const poly of activeCropMask.polygons) {
          for (const ring of poly) {
            if (ring.length < 2) continue;
            ctx.beginPath();
            ring.forEach((pt, idx) => {
              const px = ((pt[0] - bbox.minLon) / lonSpan) * canvas.width;
              const py = ((bbox.maxLat - pt[1]) / latSpan) * canvas.height;
              if (idx === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            });
            ctx.closePath();
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }
  }, [result, shaderMode, operation, activeCropMask]);

  const loadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setLoadingFiles(true);
    setErrorMsg(null);
    setInfoMsg(null);

    const newlyLoaded: CompareSessionEntry[] = [];
    const newMapLayers: GISLayer[] = [];
    const failures: string[] = [];

    for (const file of files) {
      try {
        const grid = await parseDEMFile(file, incomingUnit, currentViewBBox);
        const cleanName = file.name.replace(/\.[^.]+$/, '');
        const id = `dem-in-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        newlyLoaded.push({
          id,
          name: cleanName,
          grid,
          selected: true,
          fromProject: false,
        });
        if (alsoAddImportsToMap) {
          const ext = file.name.split('.').pop()?.toUpperCase() || 'DEM';
          newMapLayers.push(
            createDEMLayerFromGrid(cleanName, `${ext} DEM`, grid, 'hypsometric', 'Imported DEMs')
          );
        }
      } catch (err) {
        failures.push(err instanceof Error ? err.message : `Failed to parse ${file.name}`);
      }
    }

    if (newlyLoaded.length > 0) {
      setEntries((prev) => [...prev, ...newlyLoaded]);
      setResult(null);
      setAddedToMap(false);
      if (newMapLayers.length > 0) {
        // Compute union bbox of newly loaded georeferenced grids to pan/zoom gently
        const geoGrids = newlyLoaded.filter((e) => e.grid.georeferenced);
        const zoomBBox: BBox | undefined =
          geoGrids.length > 0
            ? {
                minLon: Math.min(...geoGrids.map((e) => e.grid.bbox.minLon)),
                minLat: Math.min(...geoGrids.map((e) => e.grid.bbox.minLat)),
                maxLon: Math.max(...geoGrids.map((e) => e.grid.bbox.maxLon)),
                maxLat: Math.max(...geoGrids.map((e) => e.grid.bbox.maxLat)),
              }
            : undefined;
        onAddLayers(
          newMapLayers,
          zoomBBox,
          `Loaded ${newMapLayers.length} DEM grid${newMapLayers.length > 1 ? 's' : ''} onto map`
        );
      }
      setInfoMsg(
        `Loaded ${newlyLoaded.length} DEM file${newlyLoaded.length > 1 ? 's' : ''} (${newlyLoaded.map((e) => `${e.name}: ${e.grid.cols}×${e.grid.rows}`).join(', ')}).`
      );
    }

    if (failures.length > 0) {
      setErrorMsg(failures.join(' '));
    }
    setLoadingFiles(false);
  };

  const handleCaptureUSGS3DEP = async () => {
    setFetching3DEP(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      // Match active crop polygon bounds if set, else union of loaded georeferenced DEMs, else current view
      const geoEntries = entries.filter((e) => e.grid.georeferenced);
      const targetBBox: BBox = activeCropMask
        ? activeCropMask.bbox
        : geoEntries.length > 0
          ? {
              minLon: Math.min(...geoEntries.map((e) => e.grid.bbox.minLon)),
              minLat: Math.min(...geoEntries.map((e) => e.grid.bbox.minLat)),
              maxLon: Math.max(...geoEntries.map((e) => e.grid.bbox.maxLon)),
              maxLat: Math.max(...geoEntries.map((e) => e.grid.bbox.maxLat)),
            }
          : currentViewBBox;

      if (offlineMode) {
        throw new Error('Offline Mode is enabled. Disable Offline Mode to fetch live USGS 3DEP 1m DEM data.');
      }

      const rawGrid = await fetchUSGS3DEPElevationGrid(targetBBox, 256, 256, undefined, 'nearest');
      if (!rawGrid) {
        throw new Error('Could not retrieve USGS 3DEP 1m elevation data for this area. Ensure the extent is within USGS 3DEP coverage.');
      }
      const demGrid = fromUSGS3DEPGrid(rawGrid);
      const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const name = `USGS 3DEP 1m DEM (${stamp})`;
      setEntries((prev) => [
        ...prev,
        {
          id: `dem-3dep-${Date.now()}`,
          name,
          grid: demGrid,
          selected: true,
          fromProject: false,
        },
      ]);
      setResult(null);
      setAddedToMap(false);
      setInfoMsg(
        `Captured ${rawGrid.source} (${demGrid.cols}×${demGrid.rows} cells, ${fmtElev(demGrid.minM)} – ${fmtElev(demGrid.maxM)}).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to fetch USGS 3DEP DEM grid.');
    } finally {
      setFetching3DEP(false);
    }
  };

  const toggleEntry = (id: string) => {
    setEntries((prev) =>
      prev.map((e) => (e.id === id ? { ...e, selected: !e.selected } : e))
    );
    setResult(null);
    setAddedToMap(false);
  };

  const moveEntry = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= entries.length) return;
    setEntries((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
    setResult(null);
    setAddedToMap(false);
  };

  const removeEntry = (id: string) => {
    setEntries((prev) => prev.filter((e) => e.id !== id));
    setResult(null);
    setAddedToMap(false);
  };

  const handleRunCompare = () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setRunning(true);
    // Defer slightly so spinner renders smoothly on large 1024×1024 grids
    window.setTimeout(() => {
      try {
        const res = compareElevationGrids(selectedEntries, {
          operation,
          extentMode,
          noDataMode,
          resampleMode,
          resolutionMode,
          customCellSizeM: isImperial ? customGroundSize * FT_TO_M : customGroundSize,
          customCols,
          customRows,
          maxDimension: 1024,
          cropPolygon: activeCropMask,
        });
        setResult(res);
        setAddedToMap(false);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Terrain comparison failed.');
      } finally {
        setRunning(false);
      }
    }, 20);
  };

  const handleAddOutputLayer = () => {
    if (!result) return;
    const opMeta = OP_CARDS.find((c) => c.id === operation)?.label ?? operation;
    const newLayer = createDEMLayerFromGrid(
      outputName.trim() || defaultOutputName(operation),
      'Compared DEM Grid',
      result.grid,
      shaderMode,
      'Terrain & Elevation',
      {
        'Comparison Operation': opMeta,
        'Input DEMs': selectedEntries.map((e) => e.name).join(', '),
        'Cell Resolution': `${fmtGround(result.stats.cellSizeXM)} × ${fmtGround(result.stats.cellSizeYM)}`,
        'Valid Coverage': `${result.stats.coveragePct.toFixed(1)}% (${result.stats.validCells.toLocaleString()} cells)`,
        ...(result.stats.croppedByLabel ? { 'Crop Boundary': result.stats.croppedByLabel } : {}),
      }
    );
    onAddLayers(
      [newLayer],
      result.grid.bbox,
      `Added output DEM "${newLayer.name}" (${result.stats.cols}×${result.stats.rows})`
    );
    setAddedToMap(true);
  };

  const downloadBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const safeBaseName = () =>
    (outputName.trim() || defaultOutputName(operation))
      .replace(/[^a-z0-9_\-]+/gi, '_')
      .replace(/^_+|_+$/g, '') || 'compared_dem';

  const handleExportGeoTIFF = () => {
    if (!result) return;
    const blob = elevationGridToGeoTIFFBlob(result.grid, exportUnit);
    downloadBlob(blob, `${safeBaseName()}_${exportUnit}.tif`);
    setInfoMsg(`Exported 32-bit Float GeoTIFF (${exportUnit === 'ft' ? 'feet' : 'meters'}).`);
  };

  const handleExportASCII = () => {
    if (!result) return;
    const ascii = elevationGridToASCIIGrid(result.grid, exportUnit);
    const blob = new Blob([ascii], { type: 'text/plain;charset=utf-8' });
    downloadBlob(blob, `${safeBaseName()}_${exportUnit}.asc`);
    setInfoMsg(`Exported ESRI ASCII DEM Grid (${exportUnit === 'ft' ? 'feet' : 'meters'}).`);
  };

  const handlePreviewMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!result || !previewCanvasRef.current) return;
    const rect = previewCanvasRef.current.getBoundingClientRect();
    const u = (e.clientX - rect.left) / Math.max(1, rect.width);
    const v = (e.clientY - rect.top) / Math.max(1, rect.height);
    const { bbox } = result.grid;
    const lon = bbox.minLon + u * (bbox.maxLon - bbox.minLon);
    const lat = bbox.maxLat - v * (bbox.maxLat - bbox.minLat);
    const z = sampleElevationGridAt(result.grid, lon, lat, 'nearest');
    setHoverElevM(Number.isFinite(z) ? z : null);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-700 bg-slate-950/80 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-emerald-500/15 text-emerald-400">
              <Layers className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                Terrain Comparison — Multi-DEM Grid Calculator
              </h2>
              <p className="text-[11px] text-slate-400">
                Compare multiple elevation grids cell-by-cell to create Minimum, Maximum, Mean, Difference, or Range DEM outputs
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            title="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Hidden multi-file DEM input */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".tif,.tiff,.geotiff,.asc,.grd,.dem,.xyz,.txt"
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              void loadFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />

        {/* Body — 2-column desktop workstation layout */}
        <div className="grid flex-1 grid-cols-1 gap-4 overflow-y-auto p-5 lg:grid-cols-12">
          {/* LEFT COLUMN: Input DEMs */}
          <div className="flex flex-col gap-3 lg:col-span-5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                1. Input Elevation Grids ({selectedEntries.length} selected)
              </h3>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <span>File Z-Units:</span>
                <select
                  value={incomingUnit}
                  onChange={(e) => setIncomingUnit(e.target.value as 'auto' | 'm' | 'ft')}
                  className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-200 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="auto">Auto</option>
                  <option value="m">Meters (m)</option>
                  <option value="ft">Feet (ft)</option>
                </select>
              </div>
            </div>

            {/* Drag-and-drop / Upload zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFiles(true);
              }}
              onDragLeave={() => setIsDraggingFiles(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingFiles(false);
                if (e.dataTransfer.files?.length) {
                  void loadFiles(e.dataTransfer.files);
                }
              }}
              className={`rounded-md border border-dashed p-3.5 text-center transition-colors ${
                isDraggingFiles
                  ? 'border-emerald-400 bg-emerald-500/10'
                  : 'border-slate-700 bg-slate-950/60 hover:border-slate-500'
              }`}
            >
              <div className="flex flex-col items-center gap-1.5">
                <FileUp className="h-5 w-5 text-emerald-400" />
                <p className="text-xs font-medium text-slate-200">
                  Drop multiple DEM files here or browse
                </p>
                <p className="text-[11px] text-slate-400">
                  GeoTIFF (.tif/.tiff), ESRI ASCII Grid (.asc/.grd/.dem), Gridded XYZ (.xyz)
                </p>
                <div className="mt-1.5 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    disabled={loadingFiles}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {loadingFiles ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FileUp className="h-3.5 w-3.5" />
                    )}
                    Load DEM Files...
                  </button>
                  <button
                    type="button"
                    disabled={fetching3DEP}
                    onClick={() => void handleCaptureUSGS3DEP()}
                    className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                    title="Pull a real USGS 1m 3DEP DEM grid matching loaded DEMs or current map view"
                  >
                    {fetching3DEP ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    ) : (
                      <Globe className="h-3.5 w-3.5 text-sky-400" />
                    )}
                    Add USGS 3DEP 1m
                  </button>
                </div>
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={alsoAddImportsToMap}
                onChange={(e) => setAlsoAddImportsToMap(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-800 text-emerald-500 focus:ring-0"
              />
              Also add loaded DEM files as layers on the map
            </label>

            {/* Loaded DEM List */}
            <div className="flex-1 overflow-y-auto rounded-md border border-slate-800 bg-slate-950/60 p-2">
              {entries.length === 0 ? (
                <div className="flex h-40 flex-col items-center justify-center px-4 text-center text-xs text-slate-500">
                  <Layers className="mb-2 h-6 w-6 opacity-40" />
                  <p className="font-medium text-slate-400">No elevation grids loaded yet</p>
                  <p className="mt-1 text-[11px]">
                    Load 2 or more DEM files above (GeoTIFF, ASCII Grid, or XYZ) to compare them cell-by-cell.
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {entries.map((entry, idx) => {
                    const g = entry.grid;
                    const ground = bboxGroundMeters(g.bbox);
                    const cellM = ground.widthM / Math.max(1, g.cols);
                    const orderTag =
                      operation === 'diff' && entry.selected
                        ? selectedEntries[0]?.id === entry.id
                          ? 'A (1st)'
                          : selectedEntries[1]?.id === entry.id
                            ? 'B (2nd)'
                            : null
                        : null;

                    return (
                      <div
                        key={entry.id}
                        className={`flex items-start gap-2 rounded border p-2 transition-colors ${
                          entry.selected
                            ? 'border-emerald-500/40 bg-slate-900'
                            : 'border-slate-800 bg-slate-950/50 opacity-60'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={entry.selected}
                          onChange={() => toggleEntry(entry.id)}
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-slate-600 bg-slate-800 text-emerald-500 focus:ring-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-slate-100">
                              {entry.name}
                            </span>
                            {orderTag && (
                              <span className="shrink-0 rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                                {orderTag}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap gap-x-2.5 gap-y-0.5 font-mono text-[10px] text-slate-400">
                            <span>
                              {g.cols}×{g.rows}
                            </span>
                            <span>
                              Z: {fmtElev(g.minM)} – {fmtElev(g.maxM)}
                            </span>
                            <span>~{fmtGround(cellM)}/px</span>
                            <span>{g.nativeCrs || 'EPSG:4326'}</span>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => moveEntry(idx, -1)}
                            disabled={idx === 0}
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-25"
                            title="Move Up"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveEntry(idx, 1)}
                            disabled={idx === entries.length - 1}
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-25"
                            title="Move Down"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          {!entry.fromProject && (
                            <button
                              type="button"
                              onClick={() => removeEntry(entry.id)}
                              className="rounded p-1 text-slate-400 hover:bg-rose-950/70 hover:text-rose-400"
                              title="Remove DEM from list"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* RIGHT COLUMN: Comparison Settings & Live Result */}
          <div className="flex flex-col gap-3.5 lg:col-span-7">
            {/* Operation Selector */}
            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
                2. Grid Comparison Operation
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {OP_CARDS.map((card) => {
                  const active = operation === card.id;
                  const Icon =
                    card.id === 'min'
                      ? ArrowDownToLine
                      : card.id === 'max'
                        ? ArrowUpToLine
                        : Layers;
                  return (
                    <button
                      key={card.id}
                      type="button"
                      onClick={() => handleOperationChange(card.id)}
                      className={`flex flex-col rounded-md border p-2.5 text-left transition-colors ${
                        active
                          ? 'border-emerald-500 bg-emerald-500/12 text-slate-100'
                          : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700 hover:bg-slate-900'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-xs font-semibold">
                          <Icon
                            className={`h-3.5 w-3.5 ${
                              active ? 'text-emerald-400' : 'text-slate-400'
                            }`}
                          />
                          {card.label}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[9px] font-bold tracking-wide ${
                            active
                              ? 'bg-emerald-500/25 text-emerald-300'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {card.shortTag}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-slate-400">{card.desc}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Alignment & Output Settings */}
            <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3">
              <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-slate-300">
                3. Crop Boundary, Grid Alignment & Output DEM
              </h3>

              {/* Polygon Crop Line Selector */}
              <div className="mb-3 rounded border border-slate-800 bg-slate-900/70 p-2.5">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-200">
                    <Pentagon className="h-3.5 w-3.5 text-emerald-400" />
                    Crop Boundary Polygon (Optional)
                  </label>
                  <button
                    type="button"
                    onClick={onRequestDrawCropPolygon}
                    className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20"
                  >
                    <Pentagon className="h-3 w-3" />
                    Draw Crop Polygon on Map
                  </button>
                </div>
                <select
                  value={selectedCropId}
                  onChange={(e) => {
                    setSelectedCropId(e.target.value);
                    setResult(null);
                    setAddedToMap(false);
                  }}
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="">None — Analyze full DEM extent</option>
                  {cropMaskOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {activeCropMask ? (
                  <p className="mt-1.5 text-[10.5px] text-emerald-300/90">
                    Analysis will only run inside &ldquo;{activeCropMask.label}&rdquo; — cells outside this polygon are masked as transparent NoData.
                  </p>
                ) : (
                  <p className="mt-1 text-[10.5px] text-slate-400">
                    Select any loaded polygon layer/feature or draw a crop polygon on the map to restrict comparison strictly inside its boundary.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">Spatial Extent</label>
                  <select
                    value={extentMode}
                    onChange={(e) => {
                      setExtentMode(e.target.value as DemExtentMode);
                      setResult(null);
                    }}
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="union">Union (Combined Area)</option>
                    <option value="intersection">Intersection (Overlap Only)</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">NoData Handling</label>
                  <select
                    value={noDataMode}
                    onChange={(e) => {
                      setNoDataMode(e.target.value as DemNoDataMode);
                      setResult(null);
                    }}
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="ignore">Ignore NoData (Use Valid)</option>
                    <option value="strict">Strict (Require All DEMs)</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">Cell Resampling</label>
                  <select
                    value={resampleMode}
                    onChange={(e) => {
                      setResampleMode(e.target.value as DemResampleMode);
                      setResult(null);
                    }}
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="bilinear">Bilinear (Smooth)</option>
                    <option value="nearest">Nearest Cell (Exact)</option>
                  </select>
                </div>
              </div>

              <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">Output Resolution</label>
                  <select
                    value={resolutionMode}
                    onChange={(e) => {
                      setResolutionMode(e.target.value as DemResolutionMode);
                      setResult(null);
                    }}
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="finest">Auto (Finest Input DEM)</option>
                    <option value="custom-ground">Custom Cell Size ({unitLabel})</option>
                    <option value="custom-dims">Custom Grid (Cols × Rows)</option>
                  </select>
                </div>

                {resolutionMode === 'custom-ground' && (
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      Cell Size ({unitLabel} × {unitLabel})
                    </label>
                    <input
                      type="number"
                      min={0.1}
                      step={0.5}
                      value={customGroundSize}
                      onChange={(e) => {
                        setCustomGroundSize(Math.max(0.1, Number(e.target.value) || 1));
                        setResult(null);
                      }}
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                )}

                {resolutionMode === 'custom-dims' && (
                  <div className="flex gap-1.5">
                    <div className="flex-1">
                      <label className="mb-1 block text-[11px] text-slate-400">Cols</label>
                      <input
                        type="number"
                        min={16}
                        max={1024}
                        value={customCols}
                        onChange={(e) => {
                          setCustomCols(Math.max(16, Math.min(1024, Number(e.target.value) || 256)));
                          setResult(null);
                        }}
                        className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div className="flex-1">
                      <label className="mb-1 block text-[11px] text-slate-400">Rows</label>
                      <input
                        type="number"
                        min={16}
                        max={1024}
                        value={customRows}
                        onChange={(e) => {
                          setCustomRows(Math.max(16, Math.min(1024, Number(e.target.value) || 256)));
                          setResult(null);
                        }}
                        className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                <div className={resolutionMode === 'finest' ? 'sm:col-span-2' : ''}>
                  <label className="mb-1 block text-[11px] text-slate-400">Output DEM Name</label>
                  <input
                    type="text"
                    value={outputName}
                    onChange={(e) => {
                      setOutputName(e.target.value);
                      setNameEditedManually(true);
                    }}
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[11px] text-slate-400">
                  <span>Display Shader:</span>
                  <select
                    value={shaderMode}
                    onChange={(e) => setShaderMode(e.target.value as TerrainShaderMode)}
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="hypsometric">Hypsometric + Hillshade</option>
                    <option value="hillshade">Hillshade Relief</option>
                    <option value="slope">Slope Gradient</option>
                    <option value="elevation-band">Elevation Bands</option>
                  </select>
                </div>

                <button
                  type="button"
                  disabled={selectedEntries.length < 2 || running}
                  onClick={handleRunCompare}
                  className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {running ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  Run Terrain Comparison
                </button>
              </div>
              {selectedEntries.length < 2 && (
                <p className="mt-2 text-[11px] text-amber-400/90">
                  Load and select at least 2 DEM elevation grids on the left to enable comparison.
                </p>
              )}
            </div>

            {/* Messages */}
            {errorMsg && (
              <div className="rounded-md border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}
            {infoMsg && (
              <div className="rounded-md border border-emerald-500/30 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-200">
                {infoMsg}
              </div>
            )}

            {/* Output Preview & Results */}
            {result && (
              <div className="rounded-md border border-emerald-500/35 bg-slate-950/80 p-3.5">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    <span className="text-xs font-semibold text-slate-100">
                      Output Elevation Grid Ready ({result.stats.cols} × {result.stats.rows})
                    </span>
                    {result.stats.croppedByLabel && (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                        Cropped: {result.stats.croppedByLabel}
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-slate-400">
                      {result.stats.elapsedMs} ms
                    </span>
                  </div>
                  {hoverElevM !== null && (
                    <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                      Cell Z: {fmtElev(hoverElevM)}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                  {/* Live Canvas Preview */}
                  <div className="flex flex-col items-center justify-center rounded border border-slate-800 bg-slate-900/90 p-2 sm:col-span-5">
                    <canvas
                      ref={previewCanvasRef}
                      onMouseMove={handlePreviewMouseMove}
                      onMouseLeave={() => setHoverElevM(null)}
                      className="max-h-44 w-full cursor-crosshair rounded object-contain"
                    />
                    <span className="mt-1 text-[10px] text-slate-500">
                      Hover preview to inspect cell elevation
                    </span>
                  </div>

                  {/* Stats & Dominance */}
                  <div className="flex flex-col justify-between gap-2 sm:col-span-7">
                    <div className="grid grid-cols-3 gap-1.5 text-center">
                      <div className="rounded border border-slate-800 bg-slate-900 p-1.5">
                        <div className="text-[10px] text-slate-400">Min Z</div>
                        <div className="font-mono text-xs font-semibold text-slate-100">
                          {fmtElev(result.stats.minM)}
                        </div>
                      </div>
                      <div className="rounded border border-slate-800 bg-slate-900 p-1.5">
                        <div className="text-[10px] text-slate-400">Max Z</div>
                        <div className="font-mono text-xs font-semibold text-slate-100">
                          {fmtElev(result.stats.maxM)}
                        </div>
                      </div>
                      <div className="rounded border border-slate-800 bg-slate-900 p-1.5">
                        <div className="text-[10px] text-slate-400">Mean Z</div>
                        <div className="font-mono text-xs font-semibold text-slate-100">
                          {fmtElev(result.stats.meanM)}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 font-mono text-[11px] text-slate-400">
                      <span>
                        Cell: {fmtGround(result.stats.cellSizeXM)} × {fmtGround(result.stats.cellSizeYM)}
                      </span>
                      <span>
                        Coverage: {result.stats.coveragePct.toFixed(1)}% (
                        {result.stats.validCells.toLocaleString()} cells)
                      </span>
                    </div>

                    {/* Dominance breakdown for Min / Max */}
                    {(operation === 'min' || operation === 'max') && (
                      <div className="space-y-1 rounded border border-slate-800/80 bg-slate-900/70 p-2">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                          {operation === 'min'
                            ? 'Lowest-Cell Contribution by DEM'
                            : 'Highest-Cell Contribution by DEM'}
                        </div>
                        {result.stats.contributions.map((c) => (
                          <div key={c.id} className="space-y-0.5">
                            <div className="flex justify-between text-[11px]">
                              <span className="truncate text-slate-300">{c.name}</span>
                              <span className="ml-2 shrink-0 font-mono text-emerald-300">
                                {c.winningPct.toFixed(1)}%
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                              <div
                                className="h-full bg-emerald-500"
                                style={{ width: `${Math.min(100, c.winningPct)}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Cut / Fill volume breakdown for Difference */}
                    {operation === 'diff' &&
                      result.stats.cutVolumeM3 !== undefined &&
                      result.stats.fillVolumeM3 !== undefined &&
                      result.stats.netVolumeM3 !== undefined && (
                        <div className="grid grid-cols-3 gap-1.5 rounded border border-slate-800 bg-slate-900/80 p-2 text-center">
                          <div>
                            <div className="text-[10px] text-rose-400">Cut (−)</div>
                            <div className="font-mono text-[11px] font-semibold text-slate-100">
                              {fmtVol(result.stats.cutVolumeM3)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-sky-400">Fill (+)</div>
                            <div className="font-mono text-[11px] font-semibold text-slate-100">
                              {fmtVol(result.stats.fillVolumeM3)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-400">Net</div>
                            <div className="font-mono text-[11px] font-semibold text-emerald-300">
                              {result.stats.netVolumeM3 >= 0 ? '+' : ''}
                              {fmtVol(result.stats.netVolumeM3)}
                            </div>
                          </div>
                        </div>
                      )}
                  </div>
                </div>

                {/* Output Actions: Add to Map + Direct GeoTIFF / ASCII Export */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3">
                  <button
                    type="button"
                    onClick={handleAddOutputLayer}
                    className={`inline-flex items-center gap-1.5 rounded px-3.5 py-1.5 text-xs font-semibold text-white transition-colors ${
                      addedToMap
                        ? 'bg-slate-700 hover:bg-slate-600'
                        : 'bg-sky-600 hover:bg-sky-500'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    {addedToMap ? 'Added to Map (Add Again)' : 'Add Output DEM to Map'}
                  </button>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      value={exportUnit}
                      onChange={(e) => setExportUnit(e.target.value as 'm' | 'ft')}
                      className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1.5 text-[11px] text-slate-200 focus:border-emerald-500 focus:outline-none"
                      title="Vertical elevation units for exported DEM file"
                    >
                      <option value="m">Export Z: Meters</option>
                      <option value="ft">Export Z: Feet</option>
                    </select>
                    <button
                      type="button"
                      onClick={handleExportGeoTIFF}
                      className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700"
                    >
                      <Download className="h-3.5 w-3.5 text-emerald-400" />
                      GeoTIFF (.tif)
                    </button>
                    <button
                      type="button"
                      onClick={handleExportASCII}
                      className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700"
                    >
                      <Download className="h-3.5 w-3.5 text-amber-400" />
                      ASCII DEM (.asc)
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 bg-slate-950/80 px-5 py-2.5 text-[11px] text-slate-400">
          <span>
            Supports 32-bit Float/Int16 GeoTIFF, ESRI ASCII Grid, and gridded XYZ elevation files.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-slate-700 bg-slate-800 px-3 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
