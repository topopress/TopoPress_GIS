import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Calculator,
  CheckCircle2,
  Download,
  Eraser,
  FileUp,
  Globe,
  Layers,
  Loader2,
  Pentagon,
  Play,
  Plus,
  Sparkles,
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
  createDEMLayerFromGrid,
  elevationGridToASCIIGrid,
  elevationGridToGeoTIFFBlob,
  fromUSGS3DEPGrid,
  renderElevationGridToCanvas,
  sampleElevationGridAt,
  type DemResampleMode,
  type DemResolutionMode,
} from '../gis/demCompare';
import { fetchUSGS3DEPElevationGrid } from '../gis/elevation';
import { extractCropMaskOptions } from '../gis/polygonCrop';
import {
  evaluateRasterCalculator,
  parseRasterFileBands,
  validateRasterExpression,
  type RasterBandInput,
  type RasterCalcExtentMode,
  type RasterCalcResult,
  type RasterCalcValueUnits,
} from '../gis/rasterCalculator';

const M_TO_FT = 3.280839895;
const FT_TO_M = 0.3048;

export interface RasterCalcSessionState {
  extraBands: RasterBandInput[];
  expression: string;
  outputName: string;
  valueUnits: RasterCalcValueUnits;
}

interface RasterCalculatorModalProps {
  layers: GISLayer[];
  selectedFeatureIds: Set<string>;
  currentViewBBox: BBox;
  units: UnitsSystem;
  offlineMode: boolean;
  initialCropMaskId?: string | null;
  persistedSession?: RasterCalcSessionState | null;
  onPersistSession?: (state: RasterCalcSessionState) => void;
  onRequestDrawCropPolygon: () => void;
  onAddLayers: (newLayers: GISLayer[], zoomToBBox?: BBox, toastMsg?: string) => void;
  onClose: () => void;
}

type PreviewPaletteMode = TerrainShaderMode | 'diverging';

const OPERATOR_BUTTONS: Array<{ label: string; insert: string; title: string }> = [
  { label: '+', insert: ' + ', title: 'Add' },
  { label: '−', insert: ' - ', title: 'Subtract' },
  { label: '×', insert: ' * ', title: 'Multiply' },
  { label: '÷', insert: ' / ', title: 'Divide' },
  { label: '^', insert: ' ^ ', title: 'Exponent / Power' },
  { label: '(', insert: '(', title: 'Open Parenthesis' },
  { label: ')', insert: ')', title: 'Close Parenthesis' },
  { label: '<', insert: ' < ', title: 'Less Than (returns 1 or 0)' },
  { label: '<=', insert: ' <= ', title: 'Less Than or Equal' },
  { label: '>', insert: ' > ', title: 'Greater Than (returns 1 or 0)' },
  { label: '>=', insert: ' >= ', title: 'Greater Than or Equal' },
  { label: '=', insert: ' = ', title: 'Equal' },
  { label: '!=', insert: ' != ', title: 'Not Equal' },
  { label: 'AND', insert: ' AND ', title: 'Logical AND' },
  { label: 'OR', insert: ' OR ', title: 'Logical OR' },
  { label: 'NOT', insert: 'NOT ', title: 'Logical NOT' },
];

const FUNCTION_BUTTONS: Array<{ label: string; insert: string; cursorBack?: number; title: string }> = [
  { label: 'if()', insert: 'if(, , )', cursorBack: 5, title: 'if(condition, trueValue, falseValue)' },
  { label: 'abs()', insert: 'abs()', cursorBack: 1, title: 'Absolute value' },
  { label: 'sqrt()', insert: 'sqrt()', cursorBack: 1, title: 'Square root' },
  { label: 'min()', insert: 'min(, )', cursorBack: 3, title: 'Minimum across bands/values' },
  { label: 'max()', insert: 'max(, )', cursorBack: 3, title: 'Maximum across bands/values' },
  { label: 'mean()', insert: 'mean(, )', cursorBack: 3, title: 'Average across bands/values' },
  { label: 'ln()', insert: 'ln()', cursorBack: 1, title: 'Natural logarithm' },
  { label: 'log10()', insert: 'log10()', cursorBack: 1, title: 'Base-10 logarithm' },
  { label: 'sin()', insert: 'sin()', cursorBack: 1, title: 'Sine (radians)' },
  { label: 'cos()', insert: 'cos()', cursorBack: 1, title: 'Cosine (radians)' },
  { label: 'round()', insert: 'round()', cursorBack: 1, title: 'Round to integer or decimals' },
  { label: 'clamp()', insert: 'clamp(, 0, 1)', cursorBack: 7, title: 'clamp(x, min, max)' },
  { label: 'isnodata()', insert: 'isnodata()', cursorBack: 1, title: 'Returns 1 if cell is NoData, else 0' },
  { label: 'coalesce()', insert: 'coalesce(, )', cursorBack: 3, title: 'First non-NoData value (fill holes)' },
  { label: 'nodata()', insert: 'nodata()', cursorBack: 0, title: 'Write NoData (transparent cell)' },
];

interface FormulaPreset {
  id: string;
  label: string;
  suggestedName: string;
  suggestedUnits: RasterCalcValueUnits;
  suggestedPalette: PreviewPaletteMode;
  build: (bands: RasterBandInput[]) => string;
}

const FORMULA_PRESETS: FormulaPreset[] = [
  {
    id: 'diff',
    label: 'Difference (Raster 1 − Raster 2)',
    suggestedName: 'Raster Calc — Difference',
    suggestedUnits: 'meters',
    suggestedPalette: 'diverging',
    build: (b) => {
      const a = b[0] ? `"${b[0].refName}"` : 'B1';
      const c = b[1] ? `"${b[1].refName}"` : 'B2';
      return `${a} - ${c}`;
    },
  },
  {
    id: 'min-surf',
    label: 'Minimum Surface — min(B1, B2)',
    suggestedName: 'Raster Calc — Minimum Surface',
    suggestedUnits: 'meters',
    suggestedPalette: 'hypsometric',
    build: (b) => {
      const refs = b.slice(0, Math.max(2, b.length)).map((x) => `"${x.refName}"`);
      return refs.length >= 2 ? `min(${refs.join(', ')})` : 'min(B1, B2)';
    },
  },
  {
    id: 'max-surf',
    label: 'Maximum Surface — max(B1, B2)',
    suggestedName: 'Raster Calc — Maximum Surface',
    suggestedUnits: 'meters',
    suggestedPalette: 'hypsometric',
    build: (b) => {
      const refs = b.slice(0, Math.max(2, b.length)).map((x) => `"${x.refName}"`);
      return refs.length >= 2 ? `max(${refs.join(', ')})` : 'max(B1, B2)';
    },
  },
  {
    id: 'avg-surf',
    label: 'Average Surface — (B1 + B2) / 2',
    suggestedName: 'Raster Calc — Mean Surface',
    suggestedUnits: 'meters',
    suggestedPalette: 'hypsometric',
    build: (b) => {
      const a = b[0] ? `"${b[0].refName}"` : 'B1';
      const c = b[1] ? `"${b[1].refName}"` : 'B2';
      return `(${a} + ${c}) / 2`;
    },
  },
  {
    id: 'threshold-mask',
    label: 'Elevation Threshold Mask (Keep >= Midpoint)',
    suggestedName: 'Raster Calc — Threshold Mask',
    suggestedUnits: 'meters',
    suggestedPalette: 'hypsometric',
    build: (b) => {
      const a = b[0] ? `"${b[0].refName}"` : 'B1';
      const mid = b[0] ? Math.round((b[0].grid.minM + b[0].grid.maxM) / 2) : 100;
      return `if(${a} >= ${mid}, ${a}, nodata())`;
    },
  },
  {
    id: 'binary-class',
    label: 'Binary Reclassify (1 above threshold, 0 below)',
    suggestedName: 'Raster Calc — Binary Mask',
    suggestedUnits: 'raw',
    suggestedPalette: 'elevation-band',
    build: (b) => {
      const a = b[0] ? `"${b[0].refName}"` : 'B1';
      const mid = b[0] ? Math.round((b[0].grid.minM + b[0].grid.maxM) / 2) : 100;
      return `(${a} >= ${mid})`;
    },
  },
  {
    id: 'fill-nodata',
    label: 'Fill NoData Holes from Secondary Raster',
    suggestedName: 'Raster Calc — NoData Filled',
    suggestedUnits: 'meters',
    suggestedPalette: 'hypsometric',
    build: (b) => {
      const a = b[0] ? `"${b[0].refName}"` : 'B1';
      const c = b[1] ? `"${b[1].refName}"` : 'B2';
      return `coalesce(${a}, ${c})`;
    },
  },
  {
    id: 'ndvi',
    label: 'NDVI — Normalized Difference Vegetation Index',
    suggestedName: 'Raster Calc — NDVI',
    suggestedUnits: 'raw',
    suggestedPalette: 'diverging',
    build: (b) => {
      const nir = b[3] ? `"${b[3].refName}"` : b[1] ? `"${b[1].refName}"` : 'B4';
      const red = b[0] ? `"${b[0].refName}"` : 'B1';
      return `(${nir} - ${red}) / (${nir} + ${red})`;
    },
  },
  {
    id: 'ndwi',
    label: 'NDWI — Normalized Difference Water Index',
    suggestedName: 'Raster Calc — NDWI',
    suggestedUnits: 'raw',
    suggestedPalette: 'diverging',
    build: (b) => {
      const green = b[1] ? `"${b[1].refName}"` : 'B2';
      const nir = b[3] ? `"${b[3].refName}"` : b[0] ? `"${b[0].refName}"` : 'B4';
      return `(${green} - ${nir}) / (${green} + ${nir})`;
    },
  },
  {
    id: 'm-to-ft',
    label: 'Scale / Convert Meters → Feet (× 3.28084)',
    suggestedName: 'Raster Calc — Scaled (ft)',
    suggestedUnits: 'raw',
    suggestedPalette: 'hypsometric',
    build: (b) => {
      const a = b[0] ? `"${b[0].refName}"` : 'B1';
      return `${a} * 3.28084`;
    },
  },
];

export const RasterCalculatorModal: React.FC<RasterCalculatorModalProps> = ({
  layers,
  selectedFeatureIds,
  currentViewBBox,
  units,
  offlineMode,
  initialCropMaskId,
  persistedSession,
  onPersistSession,
  onRequestDrawCropPolygon,
  onAddLayers,
  onClose,
}) => {
  const isImperial = units === 'imperial';
  const unitLabel = isImperial ? 'ft' : 'm';

  const fmtGround = (m: number) =>
    isImperial ? `${(m * M_TO_FT).toFixed(2)} ft` : `${m.toFixed(2)} m`;

  // Session-loaded rasters (in addition to project raster layers)
  const [extraBands, setExtraBands] = useState<RasterBandInput[]>(
    () => persistedSession?.extraBands ?? []
  );

  // Merge project raster layers with session-loaded bands and assign clean sequential aliases B1, B2...
  const allBands = useMemo<RasterBandInput[]>(() => {
    const projectBands: RasterBandInput[] = layers
      .filter((l) => l.kind === 'raster' && Boolean(l.elevationGrid))
      .map((l) => ({
        id: `proj:${l.id}`,
        alias: '',
        refName: `${l.name}@1`,
        layerName: l.name,
        bandIndex: 1,
        bandLabel: 'Band 1',
        grid: l.elevationGrid!,
        fromProject: true,
      }));

    const seenIds = new Set(projectBands.map((b) => b.id));
    const merged = [
      ...projectBands,
      ...extraBands.filter((b) => !seenIds.has(b.id)),
    ];

    // Ensure unique refNames and assign Global Mapper-style aliases B1, B2, ...
    const usedRefs = new Map<string, number>();
    return merged.map((band, idx) => {
      const baseRef = band.refName;
      const count = usedRefs.get(baseRef) ?? 0;
      usedRefs.set(baseRef, count + 1);
      const uniqueRef = count === 0 ? baseRef : `${band.layerName} (${count + 1})@${band.bandIndex}`;
      return {
        ...band,
        alias: `B${idx + 1}`,
        refName: uniqueRef,
      };
    });
  }, [layers, extraBands]);

  const [expression, setExpression] = useState<string>(() => {
    if (persistedSession?.expression !== undefined) return persistedSession.expression;
    return '';
  });

  const [valueUnits, setValueUnits] = useState<RasterCalcValueUnits>(
    () => persistedSession?.valueUnits ?? (isImperial ? 'feet' : 'meters')
  );
  const [outputName, setOutputName] = useState<string>(
    () => persistedSession?.outputName || 'Raster Calculator Output'
  );

  // Persist session state so switching to Draw Crop Polygon on Map preserves formula & loaded rasters
  useEffect(() => {
    onPersistSession?.({
      extraBands,
      expression,
      outputName,
      valueUnits,
    });
  }, [extraBands, expression, outputName, valueUnits, onPersistSession]);

  // Discover all polygon crop boundaries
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

  // Import & parameter state
  const [incomingUnit, setIncomingUnit] = useState<'auto' | 'm' | 'ft'>('auto');
  const [alsoAddImportsToMap, setAlsoAddImportsToMap] = useState<boolean>(false);
  const [loadingFiles, setLoadingFiles] = useState<boolean>(false);
  const [fetching3DEP, setFetching3DEP] = useState<boolean>(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState<boolean>(false);

  const [extentMode, setExtentMode] = useState<RasterCalcExtentMode>('union');
  const [referenceBandId, setReferenceBandId] = useState<string>('');
  const [resampleMode, setResampleMode] = useState<DemResampleMode>('bilinear');
  const [resolutionMode, setResolutionMode] = useState<DemResolutionMode>('finest');
  const [customGroundSize, setCustomGroundSize] = useState<number>(isImperial ? 5 : 2);
  const [customCols, setCustomCols] = useState<number>(512);
  const [customRows, setCustomRows] = useState<number>(512);
  const [paletteMode, setPaletteMode] = useState<PreviewPaletteMode>('hypsometric');

  const [running, setRunning] = useState<boolean>(false);
  const [result, setResult] = useState<RasterCalcResult | null>(null);
  const [addedToMap, setAddedToMap] = useState<boolean>(false);
  const [hoverVal, setHoverVal] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const exprRef = useRef<HTMLTextAreaElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);

  // Real-time QGIS-style expression validation
  const validation = useMemo(
    () => validateRasterExpression(expression, allBands),
    [expression, allBands]
  );

  const fmtValue = (v: number) => {
    if (!Number.isFinite(v)) return 'NoData';
    if (valueUnits === 'raw') return Math.abs(v) < 10 ? v.toFixed(4) : v.toFixed(2);
    if (valueUnits === 'feet') return `${v.toFixed(2)} ft`;
    return `${v.toFixed(2)} m`;
  };

  // Cursor-aware text insertion into the formula box
  const insertTokenAtCursor = (text: string, cursorBack = 0) => {
    const el = exprRef.current;
    if (!el) {
      setExpression((prev) => prev + text);
      return;
    }
    const start = el.selectionStart ?? expression.length;
    const end = el.selectionEnd ?? expression.length;
    const nextVal = expression.slice(0, start) + text + expression.slice(end);
    setExpression(nextVal);
    setResult(null);
    setAddedToMap(false);
    const nextPos = Math.max(0, start + text.length - cursorBack);
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(nextPos, nextPos);
    });
  };

  const applyPreset = (presetId: string) => {
    const preset = FORMULA_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setExpression(preset.build(allBands));
    setOutputName(preset.suggestedName);
    if (preset.suggestedUnits === 'raw') {
      setValueUnits('raw');
    } else {
      setValueUnits(isImperial ? 'feet' : 'meters');
    }
    setPaletteMode(preset.suggestedPalette);
    setResult(null);
    setAddedToMap(false);
  };

  // Render preview canvas with optional emerald polygon crop outline
  useEffect(() => {
    if (!result || !previewCanvasRef.current) return;
    const canvas = previewCanvasRef.current;
    const shaderMode: TerrainShaderMode =
      paletteMode === 'diverging' ? 'hypsometric' : paletteMode;
    renderElevationGridToCanvas(
      result.grid,
      {
        mode: shaderMode,
        azimuth: 315,
        altitude: 45,
        zFactor: result.isUnitless ? 0.25 : 1.5,
        minElevationM: result.grid.minM,
        maxElevationM: result.grid.maxM,
        contourOverlay: false,
      },
      {
        divergingDiff: paletteMode === 'diverging',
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
  }, [result, paletteMode, activeCropMask]);

  const loadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setLoadingFiles(true);
    setErrorMsg(null);
    setInfoMsg(null);

    const addedBands: RasterBandInput[] = [];
    const newMapLayers: GISLayer[] = [];
    const failures: string[] = [];

    for (const file of files) {
      try {
        const parsedBands = await parseRasterFileBands(file, incomingUnit, currentViewBBox);
        const cleanName = file.name.replace(/\.[^.]+$/, '');
        for (const pb of parsedBands) {
          const bandId = `calc-file-${Date.now()}-${Math.random().toString(36).slice(2, 6)}-b${pb.bandIndex}`;
          addedBands.push({
            id: bandId,
            alias: '',
            refName: `${cleanName}@${pb.bandIndex}`,
            layerName: cleanName,
            bandIndex: pb.bandIndex,
            bandLabel: pb.bandLabel,
            grid: pb.grid,
            fromProject: false,
          });
        }
        if (alsoAddImportsToMap && parsedBands[0]) {
          const ext = file.name.split('.').pop()?.toUpperCase() || 'RASTER';
          newMapLayers.push(
            createDEMLayerFromGrid(
              cleanName,
              `${ext} Raster`,
              parsedBands[0].grid,
              'hypsometric',
              'Imported DEMs'
            )
          );
        }
      } catch (err) {
        failures.push(err instanceof Error ? err.message : `Failed to read ${file.name}`);
      }
    }

    if (addedBands.length > 0) {
      setExtraBands((prev) => [...prev, ...addedBands]);
      setResult(null);
      setAddedToMap(false);
      if (newMapLayers.length > 0) {
        const geoGrids = addedBands.filter((b) => b.grid.georeferenced);
        const zoomBBox: BBox | undefined =
          geoGrids.length > 0
            ? {
                minLon: Math.min(...geoGrids.map((b) => b.grid.bbox.minLon)),
                minLat: Math.min(...geoGrids.map((b) => b.grid.bbox.minLat)),
                maxLon: Math.max(...geoGrids.map((b) => b.grid.bbox.maxLon)),
                maxLat: Math.max(...geoGrids.map((b) => b.grid.bbox.maxLat)),
              }
            : undefined;
        onAddLayers(
          newMapLayers,
          zoomBBox,
          `Loaded ${newMapLayers.length} raster layer${newMapLayers.length > 1 ? 's' : ''} onto map`
        );
      }
      setInfoMsg(
        `Loaded ${addedBands.length} raster band${addedBands.length > 1 ? 's' : ''} into calculator.`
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
      if (offlineMode) {
        throw new Error('Offline Mode is enabled. Disable Offline Mode to sample live USGS 3DEP 1m DEM.');
      }
      const geoBands = allBands.filter((b) => b.grid.georeferenced);
      const targetBBox: BBox = activeCropMask
        ? activeCropMask.bbox
        : geoBands.length > 0
          ? {
              minLon: Math.min(...geoBands.map((b) => b.grid.bbox.minLon)),
              minLat: Math.min(...geoBands.map((b) => b.grid.bbox.minLat)),
              maxLon: Math.max(...geoBands.map((b) => b.grid.bbox.maxLon)),
              maxLat: Math.max(...geoBands.map((b) => b.grid.bbox.maxLat)),
            }
          : currentViewBBox;

      const rawGrid = await fetchUSGS3DEPElevationGrid(targetBBox, 256, 256, undefined, 'nearest');
      if (!rawGrid) {
        throw new Error('No USGS 3DEP 1m DEM data returned for this area.');
      }
      const demGrid = fromUSGS3DEPGrid(rawGrid);
      const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const layerName = `USGS_3DEP_${stamp.replace(/[^0-9A-Za-z]/g, '')}`;
      setExtraBands((prev) => [
        ...prev,
        {
          id: `calc-3dep-${Date.now()}`,
          alias: '',
          refName: `${layerName}@1`,
          layerName,
          bandIndex: 1,
          bandLabel: 'Band 1 (3DEP 1m)',
          grid: demGrid,
          fromProject: false,
        },
      ]);
      setResult(null);
      setAddedToMap(false);
      setInfoMsg(`Added live ${rawGrid.source} (${demGrid.cols}×${demGrid.rows}) as "${layerName}@1".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to fetch USGS 3DEP 1m grid.');
    } finally {
      setFetching3DEP(false);
    }
  };

  const handleRunCalculator = () => {
    setErrorMsg(null);
    setInfoMsg(null);
    if (!validation.valid) {
      setErrorMsg(validation.error || 'Fix the expression error before calculating.');
      return;
    }
    setRunning(true);
    window.setTimeout(() => {
      try {
        const res = evaluateRasterCalculator(allBands, {
          expression,
          extentMode,
          referenceBandId: referenceBandId || allBands[0]?.id,
          viewBBox: currentViewBBox,
          resampleMode,
          resolutionMode,
          customCellSizeM: isImperial ? customGroundSize * FT_TO_M : customGroundSize,
          customCols,
          customRows,
          maxDimension: 1024,
          valueUnits,
          cropPolygon: activeCropMask,
        });
        setResult(res);
        setAddedToMap(false);
        // Auto-select diverging palette if result spans negative & positive and user hasn't picked slope/aspect
        if (res.hasSignedValues && paletteMode === 'hypsometric') {
          setPaletteMode('diverging');
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Raster calculation failed.');
      } finally {
        setRunning(false);
      }
    }, 20);
  };

  const handleAddOutputLayer = () => {
    if (!result) return;
    const finalName = outputName.trim() || 'Raster Calculator Output';
    const layerShader: TerrainShaderMode =
      paletteMode === 'diverging' ? 'hypsometric' : paletteMode;
    const newLayer = createDEMLayerFromGrid(
      finalName,
      'Raster Calculator Grid',
      result.grid,
      layerShader,
      'Terrain & Elevation',
      {
        Expression: expression.trim(),
        'Output Units':
          valueUnits === 'raw' ? 'Unitless / Raw' : valueUnits === 'feet' ? 'Feet (ft)' : 'Meters (m)',
        'Value Range': `${fmtValue(result.stats.minVal)} – ${fmtValue(result.stats.maxVal)} (Mean: ${fmtValue(result.stats.meanVal)})`,
        'Cell Resolution': `${fmtGround(result.stats.cellSizeXM)} × ${fmtGround(result.stats.cellSizeYM)}`,
        'Valid Coverage': `${result.stats.coveragePct.toFixed(1)}% (${result.stats.validCells.toLocaleString()} cells)`,
        ...(result.stats.croppedByLabel ? { 'Crop Boundary': result.stats.croppedByLabel } : {}),
      }
    );
    onAddLayers(
      [newLayer],
      result.grid.bbox,
      `Added Raster Calculator output "${finalName}" (${result.stats.cols}×${result.stats.rows})`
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
    (outputName.trim() || 'raster_calc_output')
      .replace(/[^a-z0-9_\-]+/gi, '_')
      .replace(/^_+|_+$/g, '') || 'raster_calc_output';

  const handleExportGeoTIFF = () => {
    if (!result) return;
    // Raw/unitless outputs already store exact values in grid.values -> pass 'm' (1.0x multiplier)
    const expUnit: 'm' | 'ft' = valueUnits === 'feet' ? 'ft' : 'm';
    const suffix = valueUnits === 'raw' ? 'raw' : expUnit;
    const blob = elevationGridToGeoTIFFBlob(result.grid, expUnit);
    downloadBlob(blob, `${safeBaseName()}_${suffix}.tif`);
    setInfoMsg(`Exported 32-bit IEEE Float GeoTIFF (${safeBaseName()}_${suffix}.tif).`);
  };

  const handleExportASCII = () => {
    if (!result) return;
    const expUnit: 'm' | 'ft' = valueUnits === 'feet' ? 'ft' : 'm';
    const suffix = valueUnits === 'raw' ? 'raw' : expUnit;
    const ascii = elevationGridToASCIIGrid(result.grid, expUnit);
    downloadBlob(new Blob([ascii], { type: 'text/plain;charset=utf-8' }), `${safeBaseName()}_${suffix}.asc`);
    setInfoMsg(`Exported ESRI ASCII Grid (${safeBaseName()}_${suffix}.asc).`);
  };

  const handlePreviewMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!result || !previewCanvasRef.current) return;
    const rect = previewCanvasRef.current.getBoundingClientRect();
    const u = (e.clientX - rect.left) / Math.max(1, rect.width);
    const v = (e.clientY - rect.top) / Math.max(1, rect.height);
    const { bbox } = result.grid;
    const lon = bbox.minLon + u * (bbox.maxLon - bbox.minLon);
    const lat = bbox.maxLat - v * (bbox.maxLat - bbox.minLat);
    const stored = sampleElevationGridAt(result.grid, lon, lat, 'nearest');
    if (!Number.isFinite(stored)) {
      setHoverVal(null);
      return;
    }
    setHoverVal(valueUnits === 'feet' ? stored * M_TO_FT : stored);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="flex max-h-[93vh] w-full max-w-6xl flex-col overflow-hidden rounded-lg border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-700 bg-slate-950/85 px-5 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-emerald-500/15 text-emerald-400">
              <Calculator className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                Raster Calculator
              </h2>
              <p className="text-[11px] text-slate-400">
                QGIS &amp; Global Mapper raster algebra — combine DEMs or multi-band GeoTIFFs with math, conditionals, and polygon cropping
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            title="Close Raster Calculator"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Hidden multi-file input */}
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

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* TOP ROW: Raster Bands (Left) + Operators & Functions (Right) */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* LEFT: Raster Bands List */}
            <div className="flex flex-col gap-2 lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Raster Bands ({allBands.length})
                </h3>
                <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                  <span>Import Z:</span>
                  <select
                    value={incomingUnit}
                    onChange={(e) => setIncomingUnit(e.target.value as 'auto' | 'm' | 'ft')}
                    className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-200 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="auto">Auto</option>
                    <option value="m">Meters</option>
                    <option value="ft">Feet</option>
                  </select>
                </div>
              </div>

              {/* Compact Upload / 3DEP Toolbar */}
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
                className={`flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed p-2.5 transition-colors ${
                  isDraggingFiles
                    ? 'border-emerald-400 bg-emerald-500/10'
                    : 'border-slate-700 bg-slate-950/60 hover:border-slate-600'
                }`}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={loadingFiles}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {loadingFiles ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FileUp className="h-3.5 w-3.5" />
                    )}
                    Load Raster / GeoTIFF...
                  </button>
                  <button
                    type="button"
                    disabled={fetching3DEP}
                    onClick={() => void handleCaptureUSGS3DEP()}
                    className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                    title="Fetch a live USGS 1m 3DEP elevation grid for the map view or crop polygon"
                  >
                    {fetching3DEP ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    ) : (
                      <Globe className="h-3.5 w-3.5 text-sky-400" />
                    )}
                    Add USGS 3DEP 1m
                  </button>
                </div>
                <label className="flex cursor-pointer items-center gap-1.5 text-[10.5px] text-slate-400">
                  <input
                    type="checkbox"
                    checked={alsoAddImportsToMap}
                    onChange={(e) => setAlsoAddImportsToMap(e.target.checked)}
                    className="h-3 w-3 rounded border-slate-600 bg-slate-800 text-emerald-500 focus:ring-0"
                  />
                  Add imports to map
                </label>
              </div>

              {/* Scrollable Band List — Double-click to insert into expression */}
              <div className="h-56 overflow-y-auto rounded-md border border-slate-800 bg-slate-950/75 p-1.5">
                {allBands.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center px-4 text-center text-xs text-slate-500">
                    <Layers className="mb-2 h-6 w-6 opacity-40" />
                    <p className="font-medium text-slate-400">No raster bands loaded</p>
                    <p className="mt-1 text-[11px]">
                      Load GeoTIFF (.tif/.tiff), ESRI ASCII (.asc/.dem), XYZ grids, or add live USGS 3DEP 1m terrain above.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1">
                    {allBands.map((band) => {
                      const g = band.grid;
                      const minDisp = valueUnits === 'feet' ? g.minM * M_TO_FT : g.minM;
                      const maxDisp = valueUnits === 'feet' ? g.maxM * M_TO_FT : g.maxM;
                      return (
                        <div
                          key={band.id}
                          onDoubleClick={() => insertTokenAtCursor(`"${band.refName}"`)}
                          title="Double-click to insert into expression"
                          className="group flex cursor-pointer items-center justify-between gap-2 rounded border border-slate-800/90 bg-slate-900/90 px-2 py-1.5 transition-colors hover:border-emerald-500/50 hover:bg-slate-800/80"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  insertTokenAtCursor(band.alias);
                                }}
                                title={`Click to insert alias ${band.alias}`}
                                className="shrink-0 rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-sky-300 hover:bg-sky-500/35"
                              >
                                {band.alias}
                              </button>
                              <span className="truncate font-mono text-[11.5px] font-medium text-slate-100">
                                &ldquo;{band.refName}&rdquo;
                              </span>
                            </div>
                            <div className="mt-0.5 flex flex-wrap gap-x-2 font-mono text-[10px] text-slate-400">
                              <span>{g.cols}×{g.rows}</span>
                              <span>
                                [{minDisp.toFixed(1)} .. {maxDisp.toFixed(1)}
                                {valueUnits === 'feet' ? ' ft' : valueUnits === 'meters' ? ' m' : ''}]
                              </span>
                              {band.bandLabel && band.bandIndex > 1 && (
                                <span className="text-emerald-400/80">{band.bandLabel}</span>
                              )}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-0.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                insertTokenAtCursor(`"${band.refName}"`);
                              }}
                              className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300 hover:border-emerald-500 hover:bg-emerald-500/20"
                              title={`Insert "${band.refName}" at cursor`}
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                            {!band.fromProject && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setExtraBands((prev) => prev.filter((x) => x.id !== band.id));
                                }}
                                className="rounded p-1 text-slate-500 hover:bg-rose-950/70 hover:text-rose-400"
                                title="Remove band from calculator"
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
              <p className="text-[10.5px] text-slate-400">
                Double-click any band to insert <code className="text-slate-300">&quot;Layer@1&quot;</code>, or click its <code className="text-sky-300">B1</code> badge for Global Mapper shorthand.
              </p>
            </div>

            {/* RIGHT: Operators, Functions & Predefined Formulas */}
            <div className="flex flex-col gap-2.5 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Operators &amp; Functions
                </h3>
                <div className="flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      if (e.target.value) {
                        applyPreset(e.target.value);
                        e.target.value = '';
                      }
                    }}
                    className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="" disabled>
                      Predefined Formulas (Global Mapper / QGIS)...
                    </option>
                    {FORMULA_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Operators Keypad */}
              <div className="rounded-md border border-slate-800 bg-slate-950/70 p-2.5">
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Arithmetic, Comparison &amp; Boolean
                </div>
                <div className="grid grid-cols-8 gap-1.5">
                  {OPERATOR_BUTTONS.map((btn) => (
                    <button
                      key={btn.label}
                      type="button"
                      title={btn.title}
                      onClick={() => insertTokenAtCursor(btn.insert)}
                      className="rounded border border-slate-700/90 bg-slate-800/90 py-1.5 font-mono text-xs font-semibold text-slate-100 transition-colors hover:border-emerald-500/70 hover:bg-emerald-500/15 hover:text-emerald-300"
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>

                <div className="mb-1.5 mt-3 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Math, Conditionals &amp; NoData Functions
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {FUNCTION_BUTTONS.map((fn) => (
                    <button
                      key={fn.label}
                      type="button"
                      title={fn.title}
                      onClick={() => insertTokenAtCursor(fn.insert, fn.cursorBack ?? 0)}
                      className="rounded border border-slate-700/80 bg-slate-900 px-2 py-1 font-mono text-[11px] font-medium text-sky-300 transition-colors hover:border-sky-400/70 hover:bg-sky-500/15 hover:text-sky-200"
                    >
                      {fn.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Raster Calculator Expression Editor */}
              <div className="flex flex-1 flex-col rounded-md border border-slate-800 bg-slate-950/75 p-2.5">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Raster Calculator Expression
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setExpression('');
                      setResult(null);
                      setAddedToMap(false);
                      exprRef.current?.focus();
                    }}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-700 hover:text-white"
                  >
                    <Eraser className="h-3 w-3" />
                    Clear
                  </button>
                </div>
                <textarea
                  ref={exprRef}
                  rows={3}
                  value={expression}
                  onChange={(e) => {
                    setExpression(e.target.value);
                    setResult(null);
                    setAddedToMap(false);
                  }}
                  placeholder={'Example: ("Pre_DEM@1" - "Post_DEM@1") * ("Pre_DEM@1" > 100)  or  if(B1 > B2, B1, B2)'}
                  spellCheck={false}
                  className="w-full flex-1 resize-y rounded border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs leading-relaxed text-emerald-200 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
                {/* QGIS-Style Live Expression Validity Bar */}
                <div className="mt-1.5 flex items-center gap-1.5 text-[11px]">
                  {expression.trim() === '' ? (
                    <span className="text-slate-400">
                      Build a formula using raster bands, operators, or a predefined template above.
                    </span>
                  ) : validation.valid ? (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      <span className="font-medium text-emerald-300">
                        Expression valid
                        {validation.referencedBandIndices.length > 0
                          ? ` — references ${validation.referencedBandIndices.length} raster band${validation.referencedBandIndices.length > 1 ? 's' : ''}`
                          : ' — constant raster expression'}
                      </span>
                    </>
                  ) : (
                    <>
                      <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                      <span className="text-rose-300">{validation.error}</span>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* MIDDLE SECTION: Crop Output by Polygon + Grid Settings */}
          <div className="rounded-md border border-slate-800 bg-slate-950/65 p-3.5">
            <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-slate-300">
              Output Crop Polygon, Extent &amp; Resolution
            </h3>

            {/* Polygon Crop Boundary Selector */}
            <div className="mb-3 rounded border border-slate-800 bg-slate-900/75 p-2.5">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-200">
                  <Pentagon className="h-3.5 w-3.5 text-emerald-400" />
                  Crop Output to Polygon Boundary (Optional)
                </label>
                <button
                  type="button"
                  onClick={onRequestDrawCropPolygon}
                  className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20"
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
                className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="">None — Calculate across full output extent</option>
                {cropMaskOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {activeCropMask ? (
                <p className="mt-1.5 text-[10.5px] text-emerald-300/90">
                  Calculation will be cropped tightly to &ldquo;{activeCropMask.label}&rdquo; — all cells outside the polygon are masked as transparent NoData (-9999 on export).
                </p>
              ) : (
                <p className="mt-1 text-[10.5px] text-slate-400">
                  Pick any polygon layer/feature or draw a crop polygon on the map to restrict raster calculation strictly inside the polygon.
                </p>
              )}
            </div>

            {/* Grid Extent, Resolution, Resampling, Value Units, Output Name */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Output Extent</label>
                <select
                  value={extentMode}
                  onChange={(e) => {
                    setExtentMode(e.target.value as RasterCalcExtentMode);
                    setResult(null);
                  }}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="union">Union of Referenced Rasters</option>
                  <option value="intersection">Intersection (Overlap Only)</option>
                  <option value="reference">Match Reference Raster Layer</option>
                  <option value="view">Current Map View Extent</option>
                </select>
              </div>

              {extentMode === 'reference' && (
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">Reference Raster</label>
                  <select
                    value={referenceBandId || allBands[0]?.id || ''}
                    onChange={(e) => {
                      setReferenceBandId(e.target.value);
                      setResult(null);
                    }}
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                  >
                    {allBands.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.alias}: {b.refName}
                      </option>
                    ))}
                  </select>
                </div>
              )}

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
                  <option value="finest">Auto (Finest Input Raster)</option>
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

              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Resampling</label>
                <select
                  value={resampleMode}
                  onChange={(e) => {
                    setResampleMode(e.target.value as DemResampleMode);
                    setResult(null);
                  }}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="bilinear">Bilinear (Smooth)</option>
                  <option value="nearest">Nearest Neighbor (Exact)</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Formula Value Units</label>
                <select
                  value={valueUnits}
                  onChange={(e) => {
                    setValueUnits(e.target.value as RasterCalcValueUnits);
                    setResult(null);
                  }}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="meters">Elevation — Meters (m)</option>
                  <option value="feet">Elevation — Feet (ft)</option>
                  <option value="raw">Unitless / Index / Binary Mask</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Output Layer Name</label>
                <input
                  type="text"
                  value={outputName}
                  onChange={(e) => setOutputName(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Display Palette</label>
                <select
                  value={paletteMode}
                  onChange={(e) => setPaletteMode(e.target.value as PreviewPaletteMode)}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="hypsometric">Hypsometric + Hillshade</option>
                  <option value="diverging">Diverging (Red – White – Blue)</option>
                  <option value="hillshade">Hillshade Relief</option>
                  <option value="slope">Slope Gradient</option>
                  <option value="elevation-band">Classified Bands</option>
                </select>
              </div>

              <div className="flex items-end">
                <button
                  type="button"
                  disabled={!validation.valid || running}
                  onClick={handleRunCalculator}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white shadow hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {running ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  Calculate Raster
                </button>
              </div>
            </div>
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

          {/* Output Preview, Statistics & Actions */}
          {result && (
            <div className="rounded-md border border-emerald-500/35 bg-slate-950/85 p-3.5">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  <span className="text-xs font-semibold text-slate-100">
                    Calculated Output Grid Ready ({result.stats.cols} × {result.stats.rows})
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
                {hoverVal !== null && (
                  <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                    Cell Value: {fmtValue(hoverVal)}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-12">
                {/* Live Canvas Preview */}
                <div className="flex flex-col items-center justify-center rounded border border-slate-800 bg-slate-900/90 p-2 sm:col-span-5">
                  <canvas
                    ref={previewCanvasRef}
                    onMouseMove={handlePreviewMouseMove}
                    onMouseLeave={() => setHoverVal(null)}
                    className="max-h-48 w-full cursor-crosshair rounded object-contain"
                  />
                  <span className="mt-1 text-[10px] text-slate-500">
                    Hover preview to inspect calculated cell value
                  </span>
                </div>

                {/* Stats & Action Buttons */}
                <div className="flex flex-col justify-between gap-3 sm:col-span-7">
                  <div className="grid grid-cols-2 gap-1.5 text-center sm:grid-cols-4">
                    <div className="rounded border border-slate-800 bg-slate-900 p-1.5">
                      <div className="text-[10px] text-slate-400">Min</div>
                      <div className="font-mono text-xs font-semibold text-slate-100">
                        {fmtValue(result.stats.minVal)}
                      </div>
                    </div>
                    <div className="rounded border border-slate-800 bg-slate-900 p-1.5">
                      <div className="text-[10px] text-slate-400">Mean</div>
                      <div className="font-mono text-xs font-semibold text-slate-100">
                        {fmtValue(result.stats.meanVal)}
                      </div>
                    </div>
                    <div className="rounded border border-slate-800 bg-slate-900 p-1.5">
                      <div className="text-[10px] text-slate-400">Max</div>
                      <div className="font-mono text-xs font-semibold text-slate-100">
                        {fmtValue(result.stats.maxVal)}
                      </div>
                    </div>
                    <div className="rounded border border-slate-800 bg-slate-900 p-1.5">
                      <div className="text-[10px] text-slate-400">Std Dev</div>
                      <div className="font-mono text-xs font-semibold text-slate-100">
                        {fmtValue(result.stats.stdDevVal)}
                      </div>
                    </div>
                  </div>

                  <div className="rounded border border-slate-800 bg-slate-900/70 px-3 py-2 font-mono text-[11px] text-slate-300 space-y-1">
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-400">Cell Spacing:</span>
                      <span>
                        {fmtGround(result.stats.cellSizeXM)} × {fmtGround(result.stats.cellSizeYM)}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-400">Valid Cells:</span>
                      <span>
                        {result.stats.validCells.toLocaleString()} / {result.stats.totalCells.toLocaleString()} ({result.stats.coveragePct.toFixed(1)}%)
                      </span>
                    </div>
                    {result.stats.croppedByLabel && result.stats.croppedOutCells !== undefined && (
                      <div className="flex justify-between gap-2 text-emerald-300">
                        <span>Masked Outside Polygon:</span>
                        <span>{result.stats.croppedOutCells.toLocaleString()} cells (NoData)</span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleAddOutputLayer}
                      className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                    >
                      <Layers className="h-3.5 w-3.5" />
                      {addedToMap ? 'Added to Map (Add Copy)' : 'Add Output Raster to Map'}
                    </button>
                    <button
                      type="button"
                      onClick={handleExportGeoTIFF}
                      className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700"
                    >
                      <Download className="h-3.5 w-3.5 text-emerald-400" />
                      Export GeoTIFF (.tif)
                    </button>
                    <button
                      type="button"
                      onClick={handleExportASCII}
                      className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700"
                    >
                      <Download className="h-3.5 w-3.5 text-sky-400" />
                      Export ASCII (.asc)
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
