import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BarChart3,
  Calculator,
  CheckCircle2,
  Database,
  Download,
  FileSpreadsheet,
  Grid3x3,
  Layers,
  Loader2,
  MapPin,
  Mountain,
  Pentagon,
  Pickaxe,
  Play,
  Plus,
  Trash2,
  Truck,
  Upload,
  X,
} from 'lucide-react';
import type {
  BBox,
  CropPolygonMask,
  CRSDefinition,
  GISLayer,
  LonLat,
  UnitsSystem,
} from '../gis/types';
import { CRS_PICKER_OPTIONS } from '../gis/projectionEngine';
import { extractCropMaskOptions } from '../gis/polygonCrop';
import { polygonAreaSqM } from '../gis/geoprocessing';
import {
  autoDetectDrillholeMapping,
  buildDrillholeCsvTemplate,
  buildDrillholeDatasetFromTables,
  CBM_TO_BCY,
  computeDrillholesBBox,
  createDrillholeCollarLayer,
  createSampleMiningDataset,
  FT_TO_M,
  generateStrataAndQualityGrids,
  M_TO_FT,
  METRIC_TONNE_TO_SHORT_TON,
  parseDelimitedTable,
  SQM_TO_ACRES,
  validateDrillholeDataset,
  type CsvColumnMapping,
  type DrillholeCollar,
  type DrillholeDataset,
  type GeneratedGeologyGridItem,
  type GeologyInterpolationMethod,
  type StrataDefinition,
  type StrataGridMetricType,
} from '../gis/miningGeology';
import {
  calculateHaulCycle,
  calculateMultiSeamReserves,
  calculateProductionTiming,
  calculateSurfacePitAndSpoil,
  calculateUndergroundPillarDesign,
  exportReservesToCsv,
  type ReserveEstimationResult,
  type SeamReserveParams,
  type TimingBlockInput,
} from '../gis/miningCalculations';
import { StratigraphicCrossSection } from './StratigraphicCrossSection';

export type MiningTabId = 'drillholes' | 'grids' | 'cross-section' | 'reserves' | 'planning';

export interface MiningModalSessionState {
  activeTab: MiningTabId;
  selectedSeams: string[];
  structuralMetrics: StrataGridMetricType[];
  qualityAttributes: string[];
  method: GeologyInterpolationMethod;
  idwPower: number;
  gridSpacingM: number;
  modelPinchOuts: boolean;
  enforceNonCrossing: boolean;
  generateContours: boolean;
  contourInterval: number;
  surfaceTopoLayerId: string;
}

interface MiningGeologyModalProps {
  layers: GISLayer[];
  selectedFeatureIds: Set<string>;
  mapCenter: LonLat;
  projectCrs: string;
  customCrsList: CRSDefinition[];
  units: UnitsSystem;
  dataset: DrillholeDataset | null;
  initialTab?: MiningTabId;
  initialCropMaskId?: string | null;
  persistedSession?: MiningModalSessionState | null;
  onPersistSession?: (session: MiningModalSessionState) => void;
  onDatasetChange: (dataset: DrillholeDataset | null) => void;
  onRequestDrawCropPolygon: (returnTab: MiningTabId) => void;
  onAddLayers: (newLayers: GISLayer[], zoomBBox?: BBox, summary?: string) => void;
  onClose: () => void;
}

function downloadTextFile(content: string, filename: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const STRUCTURAL_METRIC_OPTIONS: Array<{
  id: StrataGridMetricType;
  label: string;
  desc: string;
}> = [
  { id: 'top-elev', label: 'Top Elevation (Roof)', desc: 'Seam roof structure elevation grid' },
  { id: 'bottom-elev', label: 'Bottom Elevation (Floor)', desc: 'Seam floor structure elevation grid' },
  { id: 'thickness', label: 'Thickness (Isopach)', desc: 'Vertical seam thickness isopach grid' },
  { id: 'overburden', label: 'Overburden Depth', desc: 'Ground surface minus seam roof depth' },
  { id: 'interburden', label: 'Interburden Thickness', desc: 'Waste parting between consecutive seams' },
  { id: 'strip-ratio', label: 'Strip Ratio Grid', desc: 'Waste volume per recoverable seam ton' },
];

export const MiningGeologyModal: React.FC<MiningGeologyModalProps> = ({
  layers,
  selectedFeatureIds,
  mapCenter,
  projectCrs,
  customCrsList,
  units,
  dataset,
  initialTab = 'drillholes',
  initialCropMaskId,
  persistedSession,
  onPersistSession,
  onDatasetChange,
  onRequestDrawCropPolygon,
  onAddLayers,
  onClose,
}) => {
  const isImp = units === 'imperial';
  const lenFactor = isImp ? M_TO_FT : 1;
  const lenUnit = isImp ? 'ft' : 'm';
  const tonUnit = isImp ? 'st' : 't';
  const volUnit = isImp ? 'BCY' : 'BCM';
  const looseVolUnit = isImp ? 'LCY' : 'LCM';
  const areaUnit = isImp ? 'ac' : 'ha';
  const srUnit = isImp ? 'BCY/st' : 'BCM/t';

  const [activeTab, setActiveTab] = useState<MiningTabId>(
    persistedSession?.activeTab ?? initialTab
  );

  // ---- Tab 1: Drillhole Importer & Editor state ----
  const [importMode, setImportMode] = useState<'combined' | 'two-table'>('combined');
  const [rawCombinedTable, setRawCombinedTable] = useState<{
    fileName: string;
    headers: string[];
    rows: string[][];
  } | null>(null);
  const [rawCollarTable, setRawCollarTable] = useState<{
    fileName: string;
    headers: string[];
    rows: string[][];
  } | null>(null);
  const [rawStrataTable, setRawStrataTable] = useState<{
    fileName: string;
    headers: string[];
    rows: string[][];
  } | null>(null);
  const [importCrs, setImportCrs] = useState<string>(projectCrs || 'EPSG:4326');
  const [importVertUnit, setImportVertUnit] = useState<'ft' | 'm'>(isImp ? 'ft' : 'm');
  const [mapping, setMapping] = useState<CsvColumnMapping | null>(null);
  const [holeFilter, setHoleFilter] = useState('');
  const [selectedHoleId, setSelectedHoleId] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const combinedFileRef = useRef<HTMLInputElement>(null);
  const collarFileRef = useRef<HTMLInputElement>(null);
  const strataFileRef = useRef<HTMLInputElement>(null);

  // ---- Tab 2: StrataCalc Grid Modeling state ----
  const keySeamNames = useMemo(
    () => (dataset ? dataset.strataOrder.filter((s) => s.isKeyStrata).map((s) => s.name) : []),
    [dataset]
  );

  const [selectedSeams, setSelectedSeams] = useState<string[]>(
    persistedSession?.selectedSeams ?? keySeamNames
  );
  const [structuralMetrics, setStructuralMetrics] = useState<StrataGridMetricType[]>(
    persistedSession?.structuralMetrics ?? ['top-elev', 'thickness', 'overburden', 'strip-ratio']
  );
  const [qualityAttributes, setQualityAttributes] = useState<string[]>(
    persistedSession?.qualityAttributes ?? (dataset?.qualityFields.slice(0, 2) ?? [])
  );
  const [method, setMethod] = useState<GeologyInterpolationMethod>(
    persistedSession?.method ?? 'kriging'
  );
  const [idwPower, setIdwPower] = useState<number>(persistedSession?.idwPower ?? 2);
  const [gridSpacingM, setGridSpacingM] = useState<number>(persistedSession?.gridSpacingM ?? 35);
  const [modelPinchOuts, setModelPinchOuts] = useState<boolean>(
    persistedSession?.modelPinchOuts ?? true
  );
  const [enforceNonCrossing, setEnforceNonCrossing] = useState<boolean>(
    persistedSession?.enforceNonCrossing ?? true
  );
  const [generateContours, setGenerateContours] = useState<boolean>(
    persistedSession?.generateContours ?? false
  );
  const [contourInterval, setContourInterval] = useState<number>(
    persistedSession?.contourInterval ?? (isImp ? 5 : 2)
  );
  const [surfaceTopoLayerId, setSurfaceTopoLayerId] = useState<string>(
    persistedSession?.surfaceTopoLayerId ?? ''
  );

  const cropOptions = useMemo(
    () => extractCropMaskOptions(layers, selectedFeatureIds),
    [layers, selectedFeatureIds]
  );
  const [gridCropMaskId, setGridCropMaskId] = useState<string>(initialCropMaskId ?? '');
  const [reserveCropMaskId, setReserveCropMaskId] = useState<string>(initialCropMaskId ?? '');

  const [isGeneratingGrids, setIsGeneratingGrids] = useState(false);
  const [gridError, setGridError] = useState<string | null>(null);
  const [lastGeneratedGrids, setLastGeneratedGrids] = useState<GeneratedGeologyGridItem[]>([]);

  // ---- Tab 4: Reserves & Strip Ratio state ----
  const [seamReserveParams, setSeamReserveParams] = useState<SeamReserveParams[]>([]);
  const [measuredRadiusM, setMeasuredRadiusM] = useState<number>(402.3);
  const [indicatedRadiusM, setIndicatedRadiusM] = useState<number>(1207.0);
  const [isCalculatingReserves, setIsCalculatingReserves] = useState(false);
  const [reserveError, setReserveError] = useState<string | null>(null);
  const [reserveResult, setReserveResult] = useState<ReserveEstimationResult | null>(null);

  // ---- Tab 5: Mine Planning & Timing state ----
  const [planSubTab, setPlanSubTab] = useState<'surface-pit' | 'underground' | 'timing'>(
    'surface-pit'
  );

  // Surface Pit & Spoil
  const [pitAreaAcres, setPitAreaAcres] = useState<number>(45);
  const [pitDepthDisplay, setPitDepthDisplay] = useState<number>(isImp ? 120 : 36);
  const [faceAngleDeg, setFaceAngleDeg] = useState<number>(68);
  const [benchHeightDisplay, setBenchHeightDisplay] = useState<number>(isImp ? 30 : 10);
  const [benchWidthDisplay, setBenchWidthDisplay] = useState<number>(isImp ? 15 : 5);
  const [swellFactorPct, setSwellFactorPct] = useState<number>(25);
  const [spoilReposeDeg, setSpoilReposeDeg] = useState<number>(37);
  const [pitSeamThkDisplay, setPitSeamThkDisplay] = useState<number>(isImp ? 5.5 : 1.7);
  const [pitSeamSG, setPitSeamSG] = useState<number>(1.34);
  const [pitRecoveryPct, setPitRecoveryPct] = useState<number>(88);

  // Underground Pillar Stability
  const [ugDepthDisplay, setUgDepthDisplay] = useState<number>(isImp ? 450 : 140);
  const [ugHeightDisplay, setUgHeightDisplay] = useState<number>(isImp ? 6.0 : 1.85);
  const [ugEntryDisplay, setUgEntryDisplay] = useState<number>(isImp ? 20 : 6.1);
  const [ugCenterXDisplay, setUgCenterXDisplay] = useState<number>(isImp ? 70 : 21.3);
  const [ugCenterYDisplay, setUgCenterYDisplay] = useState<number>(isImp ? 80 : 24.4);
  const [ugStrengthPsi, setUgStrengthPsi] = useState<number>(900);
  const [ugPanelAcres, setUgPanelAcres] = useState<number>(120);
  const [ugSeamSG, setUgSeamSG] = useState<number>(1.34);

  // Production Timing & Haul Cycle
  const [timingBlocks, setTimingBlocks] = useState<TimingBlockInput[]>([
    { id: 'blk-1', name: 'Phase 1 — North Cut', overburdenBcy: 2450000, cleanShortTons: 285000, difficultyFactor: 1.0, ashPct: 8.6, sulfurPct: 1.08 },
    { id: 'blk-2', name: 'Phase 2 — Central Bench', overburdenBcy: 3820000, cleanShortTons: 410000, difficultyFactor: 1.05, ashPct: 9.1, sulfurPct: 1.15 },
    { id: 'blk-3', name: 'Phase 3 — South Highwall', overburdenBcy: 4600000, cleanShortTons: 390000, difficultyFactor: 1.15, ashPct: 10.4, sulfurPct: 1.42 },
  ]);
  const [fleetRateBcyPerHr, setFleetRateBcyPerHr] = useState<number>(1450);
  const [oreCapTonsPerHr, setOreCapTonsPerHr] = useState<number>(320);
  const [shiftsPerDay, setShiftsPerDay] = useState<number>(2);
  const [hoursPerShift, setHoursPerShift] = useState<number>(10);
  const [operatingDaysPerMonth, setOperatingDaysPerMonth] = useState<number>(22);
  const [availabilityPct, setAvailabilityPct] = useState<number>(85);
  const [maxAshSpec, setMaxAshSpec] = useState<number>(10.0);
  const [maxSulfurSpec, setMaxSulfurSpec] = useState<number>(1.35);

  // Haul Cycle Calculator
  const [haulDistDisplay, setHaulDistDisplay] = useState<number>(isImp ? 6500 : 2000);
  const [haulGradePct, setHaulGradePct] = useState<number>(6.5);
  const [haulRollingPct, setHaulRollingPct] = useState<number>(2.5);
  const [loadedSpeedKmh, setLoadedSpeedKmh] = useState<number>(28);
  const [emptySpeedKmh, setEmptySpeedKmh] = useState<number>(44);
  const [loadTimeMin, setLoadTimeMin] = useState<number>(3.5);
  const [spotDumpMin, setSpotDumpMin] = useState<number>(2.0);
  const [truckPayloadTons, setTruckPayloadTons] = useState<number>(100);
  const [targetTonsHr, setTargetTonsHr] = useState<number>(650);
  const [costPerTruckHr, setCostPerTruckHr] = useState<number>(215);

  // Keep seam selections & reserve params synced when dataset changes
  useEffect(() => {
    if (!dataset) return;
    const keys = dataset.strataOrder.filter((s) => s.isKeyStrata);
    const names = keys.map((s) => s.name);
    setSelectedSeams((prev) => {
      const valid = prev.filter((s) => dataset.strataOrder.some((d) => d.name === s));
      return valid.length > 0 ? valid : names;
    });
    setQualityAttributes((prev) => {
      const valid = prev.filter((q) => dataset.qualityFields.includes(q));
      return valid.length > 0 ? valid : dataset.qualityFields.slice(0, 2);
    });
    setSeamReserveParams((prev) => {
      const prevMap = new Map(prev.map((p) => [p.seamName, p]));
      return keys.map((s) => {
        const old = prevMap.get(s.name);
        return (
          old ?? {
            seamName: s.name,
            specificGravity: s.defaultSG,
            recoveryPct: s.defaultRecoveryPct,
            dilutionPct: 3,
            washYieldPct: 86,
            minCutoffThicknessM: s.minCutoffThicknessM,
          }
        );
      });
    });
    if (!selectedHoleId && dataset.holes.length > 0) {
      setSelectedHoleId(dataset.holes[0].holeId);
    }
  }, [dataset, selectedHoleId]);

  // Apply freshly drawn crop polygon upon return from 2D map
  useEffect(() => {
    if (initialCropMaskId && cropOptions.some((c) => c.id === initialCropMaskId)) {
      if (activeTab === 'reserves') {
        setReserveCropMaskId(initialCropMaskId);
      } else {
        setGridCropMaskId(initialCropMaskId);
      }
    }
  }, [initialCropMaskId, cropOptions, activeTab]);

  const demLayers = useMemo(
    () => layers.filter((l) => l.kind === 'raster' && Boolean(l.elevationGrid)),
    [layers]
  );

  const validationIssues = useMemo(
    () => (dataset ? validateDrillholeDataset(dataset) : []),
    [dataset]
  );

  const persistCurrentSession = (nextTab: MiningTabId = activeTab) => {
    onPersistSession?.({
      activeTab: nextTab,
      selectedSeams,
      structuralMetrics,
      qualityAttributes,
      method,
      idwPower,
      gridSpacingM,
      modelPinchOuts,
      enforceNonCrossing,
      generateContours,
      contourInterval,
      surfaceTopoLayerId,
    });
  };

  // ---- Drillhole Import Handlers ----
  const handleFileUpload = async (
    file: File,
    target: 'combined' | 'collar' | 'strata'
  ) => {
    setImportError(null);
    const text = await file.text();
    const parsed = parseDelimitedTable(text);
    if (parsed.headers.length === 0 || parsed.rows.length === 0) {
      setImportError(`"${file.name}" did not contain recognizable tabular rows.`);
      return;
    }
    if (target === 'combined') {
      setRawCombinedTable({ fileName: file.name, ...parsed });
      setMapping(autoDetectDrillholeMapping(parsed.headers));
    } else if (target === 'collar') {
      setRawCollarTable({ fileName: file.name, ...parsed });
      const combinedHeaders = [
        ...parsed.headers,
        ...(rawStrataTable?.headers ?? []),
      ];
      setMapping(autoDetectDrillholeMapping(Array.from(new Set(combinedHeaders))));
    } else {
      setRawStrataTable({ fileName: file.name, ...parsed });
      const combinedHeaders = [
        ...(rawCollarTable?.headers ?? []),
        ...parsed.headers,
      ];
      setMapping(autoDetectDrillholeMapping(Array.from(new Set(combinedHeaders))));
    }
  };

  const handleCommitCsvImport = () => {
    if (!mapping) return;
    setImportError(null);
    try {
      if (importMode === 'combined' && !rawCombinedTable) {
        setImportError('Upload a combined drillhole CSV/TSV file first.');
        return;
      }
      if (importMode === 'two-table' && (!rawCollarTable || !rawStrataTable)) {
        setImportError('Upload both a Collar CSV and a Strata/Lithology CSV.');
        return;
      }
      if (!mapping.holeId || !mapping.x || !mapping.y || !mapping.strataName) {
        setImportError('Map at least Hole ID, Easting/Lon, Northing/Lat, and Seam/Strata Name.');
        return;
      }

      const nameStem = (
        rawCombinedTable?.fileName ??
        rawCollarTable?.fileName ??
        'Drillhole Project'
      ).replace(/\.[^.]+$/, '');

      const ds = buildDrillholeDatasetFromTables({
        datasetName: nameStem,
        combinedTable: importMode === 'combined' ? rawCombinedTable ?? undefined : undefined,
        collarTable: importMode === 'two-table' ? rawCollarTable ?? undefined : undefined,
        strataTable: importMode === 'two-table' ? rawStrataTable ?? undefined : undefined,
        mapping,
        crs: importCrs,
        verticalUnit: importVertUnit,
        customCrsList,
      });

      if (ds.holes.length === 0) {
        setImportError('No valid drillhole collars were parsed. Check your column mappings and CRS.');
        return;
      }

      onDatasetChange(ds);
      setRawCombinedTable(null);
      setRawCollarTable(null);
      setRawStrataTable(null);
      setMapping(null);
      setReserveResult(null);
      setLastGeneratedGrids([]);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to parse drillhole dataset.');
    }
  };

  const handleLoadSampleDataset = () => {
    const sample = createSampleMiningDataset(mapCenter);
    onDatasetChange(sample);
    setReserveResult(null);
    setLastGeneratedGrids([]);
    setSelectedHoleId(sample.holes[0]?.holeId ?? null);
  };

  const handlePlotCollarsToMap = () => {
    if (!dataset) return;
    const collarLayer = createDrillholeCollarLayer(dataset, units);
    const bbox = computeDrillholesBBox(dataset.holes, 0.12) ?? undefined;
    onAddLayers(
      [collarLayer],
      bbox,
      `Plotted ${dataset.holes.length} drillhole collars to map`
    );
  };

  const updateStrataDef = (name: string, patch: Partial<StrataDefinition>) => {
    if (!dataset) return;
    const nextOrder = dataset.strataOrder.map((s) => (s.name === name ? { ...s, ...patch } : s));
    const nextIntervals =
      patch.isKeyStrata !== undefined
        ? dataset.intervals.map((iv) =>
            iv.strataName === name ? { ...iv, isKeyStrata: patch.isKeyStrata! } : iv
          )
        : dataset.intervals;
    onDatasetChange({
      ...dataset,
      strataOrder: nextOrder,
      intervals: nextIntervals,
    });
  };

  const moveStrataOrder = (index: number, delta: -1 | 1) => {
    if (!dataset) return;
    const target = index + delta;
    if (target < 0 || target >= dataset.strataOrder.length) return;
    const next = [...dataset.strataOrder];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onDatasetChange({
      ...dataset,
      strataOrder: next.map((s, i) => ({ ...s, orderIndex: i })),
    });
  };

  // ---- Tab 2: StrataCalc Grid Generation ----
  const handleGenerateGrids = async () => {
    if (!dataset) return;
    setGridError(null);
    setIsGeneratingGrids(true);
    try {
      const cropMask: CropPolygonMask | null =
        cropOptions.find((c) => c.id === gridCropMaskId) ?? null;
      const surfaceTopoGrid =
        demLayers.find((l) => l.id === surfaceTopoLayerId)?.elevationGrid ?? null;

      const res = await generateStrataAndQualityGrids({
        dataset,
        selectedSeams,
        structuralMetrics,
        qualityAttributes,
        method,
        idwPower,
        gridSpacingM,
        maxGridDim: 220,
        modelPinchOuts,
        enforceNonCrossing,
        surfaceTopoGrid,
        cropMask,
        generateContours,
        contourIntervalFtOrM: contourInterval,
        units,
      });

      setLastGeneratedGrids(res.items);
      onAddLayers(res.layers, res.bbox, res.summary);
    } catch (err) {
      setGridError(err instanceof Error ? err.message : 'Failed to generate geology grids.');
    } finally {
      setIsGeneratingGrids(false);
    }
  };

  // ---- Tab 3: Cross-Section Line to Map ----
  const handleAddSectionLineToMap = (orderedHoles: DrillholeCollar[]) => {
    if (orderedHoles.length < 2) return;
    const coords: LonLat[] = orderedHoles.map((h) => [h.lon, h.lat]);
    const lineLayer: GISLayer = {
      id: `geol-section-${Date.now()}`,
      name: `Cross-Section A–A′ (${orderedHoles[0].holeId} → ${orderedHoles[orderedHoles.length - 1].holeId})`,
      kind: 'vector',
      group: 'Mining & Geology',
      visible: true,
      opacity: 1,
      blendMode: 'source-over',
      crs: 'EPSG:4326',
      format: 'Cross-Section Trace',
      geometryType: 'LineString',
      features: [
        {
          id: `sec-${Date.now()}`,
          geometry: { type: 'LineString', coordinates: coords },
          properties: {
            name: `Section A-A'`,
            holes: orderedHoles.map((h) => h.holeId).join(', '),
            hole_count: orderedHoles.length,
          },
        },
      ],
      symbology: {
        mode: 'single',
        strokeColor: '#f59e0b',
        fillColor: '#f59e0b',
        fillOpacity: 0,
        strokeWidth: 3,
        pointRadius: 4,
        lineDash: [8, 4],
        labelField: 'name',
        showLabels: true,
        rules: [],
      },
    };
    const bbox = computeDrillholesBBox(orderedHoles, 0.12) ?? undefined;
    onAddLayers([lineLayer], bbox, `Added cross-section line (${orderedHoles.length} drillholes) to map`);
  };

  // ---- Tab 4: Multi-Seam Reserves Calculation ----
  const handleCalculateReserves = async () => {
    if (!dataset) return;
    setReserveError(null);
    setIsCalculatingReserves(true);
    try {
      const cropMask: CropPolygonMask | null =
        cropOptions.find((c) => c.id === reserveCropMaskId) ?? null;
      const surfaceTopoGrid =
        demLayers.find((l) => l.id === surfaceTopoLayerId)?.elevationGrid ?? null;

      const res = await calculateMultiSeamReserves({
        dataset,
        seamParams: seamReserveParams,
        method,
        idwPower,
        gridSpacingM: Math.max(15, gridSpacingM),
        modelPinchOuts,
        enforceNonCrossing,
        surfaceTopoGrid,
        cropMask,
        units,
        measuredRadiusM,
        indicatedRadiusM,
      });
      setReserveResult(res);
    } catch (err) {
      setReserveError(err instanceof Error ? err.message : 'Failed to calculate reserves.');
    } finally {
      setIsCalculatingReserves(false);
    }
  };

  const handleSendReservesToTiming = () => {
    if (!reserveResult || reserveResult.seams.length === 0) return;
    const ashKey = dataset?.qualityFields.find((q) => /ash/i.test(q));
    const sulfurKey = dataset?.qualityFields.find((q) => /sulfur/i.test(q));

    const blocks: TimingBlockInput[] = reserveResult.seams.map((s, idx) => ({
      id: `seam-blk-${idx + 1}`,
      name: s.seamName,
      overburdenBcy: Math.round(s.incrementalOverburdenCbm * CBM_TO_BCY),
      cleanShortTons: Math.round(s.cleanShortTons),
      difficultyFactor: Number((1 + idx * 0.08).toFixed(2)),
      ashPct: ashKey ? s.weightedQualities[ashKey] : undefined,
      sulfurPct: sulfurKey ? s.weightedQualities[sulfurKey] : undefined,
    }));
    setTimingBlocks(blocks);
    setPlanSubTab('timing');
    setActiveTab('planning');
  };

  // ---- Tab 5: Live Engineering Calculations ----
  const surfacePitResult = useMemo(
    () =>
      calculateSurfacePitAndSpoil({
        topAreaSqM: pitAreaAcres / SQM_TO_ACRES,
        pitDepthM: isImp ? pitDepthDisplay * FT_TO_M : pitDepthDisplay,
        faceAngleDeg,
        benchHeightM: isImp ? benchHeightDisplay * FT_TO_M : benchHeightDisplay,
        benchWidthM: isImp ? benchWidthDisplay * FT_TO_M : benchWidthDisplay,
        swellFactorPct,
        spoilReposeDeg,
        seamThicknessM: isImp ? pitSeamThkDisplay * FT_TO_M : pitSeamThkDisplay,
        seamSG: pitSeamSG,
        recoveryPct: pitRecoveryPct,
      }),
    [
      pitAreaAcres,
      pitDepthDisplay,
      faceAngleDeg,
      benchHeightDisplay,
      benchWidthDisplay,
      swellFactorPct,
      spoilReposeDeg,
      pitSeamThkDisplay,
      pitSeamSG,
      pitRecoveryPct,
      isImp,
    ]
  );

  const undergroundResult = useMemo(
    () =>
      calculateUndergroundPillarDesign({
        overburdenDepthM: isImp ? ugDepthDisplay * FT_TO_M : ugDepthDisplay,
        miningHeightM: isImp ? ugHeightDisplay * FT_TO_M : ugHeightDisplay,
        entryWidthM: isImp ? ugEntryDisplay * FT_TO_M : ugEntryDisplay,
        pillarCenterXM: isImp ? ugCenterXDisplay * FT_TO_M : ugCenterXDisplay,
        pillarCenterYM: isImp ? ugCenterYDisplay * FT_TO_M : ugCenterYDisplay,
        insituStrengthPsi: ugStrengthPsi,
        panelAreaSqM: ugPanelAcres / SQM_TO_ACRES,
        seamSG: ugSeamSG,
      }),
    [
      ugDepthDisplay,
      ugHeightDisplay,
      ugEntryDisplay,
      ugCenterXDisplay,
      ugCenterYDisplay,
      ugStrengthPsi,
      ugPanelAcres,
      ugSeamSG,
      isImp,
    ]
  );

  const timingResult = useMemo(
    () =>
      calculateProductionTiming({
        blocks: timingBlocks,
        fleetRateBcyPerHr,
        oreCapTonsPerHr,
        shiftsPerDay,
        hoursPerShift,
        operatingDaysPerMonth,
        availabilityPct,
      }),
    [
      timingBlocks,
      fleetRateBcyPerHr,
      oreCapTonsPerHr,
      shiftsPerDay,
      hoursPerShift,
      operatingDaysPerMonth,
      availabilityPct,
    ]
  );

  const haulResult = useMemo(
    () =>
      calculateHaulCycle({
        oneWayDistanceM: isImp ? haulDistDisplay * FT_TO_M : haulDistDisplay,
        averageGradePct: haulGradePct,
        rollingResistancePct: haulRollingPct,
        loadedSpeedKmh,
        emptySpeedKmh,
        loadTimeMin,
        spotAndDumpTimeMin: spotDumpMin,
        truckPayloadShortTons: truckPayloadTons,
        targetTonsPerHour: targetTonsHr,
        costPerTruckHourUsd: costPerTruckHr,
      }),
    [
      haulDistDisplay,
      haulGradePct,
      haulRollingPct,
      loadedSpeedKmh,
      emptySpeedKmh,
      loadTimeMin,
      spotDumpMin,
      truckPayloadTons,
      targetTonsHr,
      costPerTruckHr,
      isImp,
    ]
  );

  const availableImportHeaders = useMemo(() => {
    if (importMode === 'combined') return rawCombinedTable?.headers ?? [];
    return Array.from(
      new Set([...(rawCollarTable?.headers ?? []), ...(rawStrataTable?.headers ?? [])])
    );
  }, [importMode, rawCombinedTable, rawCollarTable, rawStrataTable]);

  const filteredHoles = useMemo(() => {
    if (!dataset) return [];
    const q = holeFilter.trim().toLowerCase();
    if (!q) return dataset.holes;
    return dataset.holes.filter((h) => h.holeId.toLowerCase().includes(q));
  }, [dataset, holeFilter]);

  const selectedHoleIntervals = useMemo(() => {
    if (!dataset || !selectedHoleId) return [];
    return dataset.intervals
      .filter((iv) => iv.holeId === selectedHoleId)
      .sort((a, b) => a.fromDepthM - b.fromDepthM);
  }, [dataset, selectedHoleId]);

  const tabs: Array<{ id: MiningTabId; label: string; icon: React.ReactNode }> = [
    { id: 'drillholes', label: 'Drillholes & Strata', icon: <Database className="w-3.5 h-3.5" /> },
    { id: 'grids', label: 'Strata & Attribute Grids', icon: <Grid3x3 className="w-3.5 h-3.5" /> },
    { id: 'cross-section', label: 'Cross-Section', icon: <Layers className="w-3.5 h-3.5" /> },
    { id: 'reserves', label: 'Reserves & Strip Ratio', icon: <BarChart3 className="w-3.5 h-3.5" /> },
    { id: 'planning', label: 'Mine Planning & Timing', icon: <Calculator className="w-3.5 h-3.5" /> },
  ];

  const handleLoadAreaFromPolygon = (maskId: string, target: 'pit' | 'ug') => {
    const mask = cropOptions.find((c) => c.id === maskId);
    if (!mask) return;
    let totalSqM = 0;
    for (const poly of mask.polygons) {
      if (poly[0]) totalSqM += polygonAreaSqM(poly[0]);
      for (let h = 1; h < poly.length; h++) {
        totalSqM -= polygonAreaSqM(poly[h]);
      }
    }
    const acres = Math.max(0.5, Number((totalSqM * SQM_TO_ACRES).toFixed(2)));
    if (target === 'pit') setPitAreaAcres(acres);
    else setUgPanelAcres(acres);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3">
      <div className="w-full max-w-6xl h-[90vh] rounded-md bg-white dark:bg-[#111824] border border-slate-300 dark:border-slate-700 shadow-2xl flex flex-col overflow-hidden">
        {/* Top Modal Header */}
        <div className="px-4 py-2.5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#182130] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Pickaxe className="w-4 h-4 text-amber-500 shrink-0" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              Mining &amp; Geology Workbench
            </h2>
            {dataset && (
              <span className="hidden md:inline text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                · {dataset.name} · {dataset.holes.length} holes ·{' '}
                {dataset.strataOrder.filter((s) => s.isKeyStrata).length} key seams ·{' '}
                {dataset.qualityFields.length} quality attributes
              </span>
            )}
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

        {/* Module Navigation Tabs */}
        <div className="px-4 pt-2 flex items-center gap-1 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#151d2b] overflow-x-auto shrink-0">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3 py-2 text-xs font-medium border-b-2 flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                activeTab === t.id
                  ? 'border-amber-500 text-amber-700 dark:text-amber-400 font-semibold'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        {/* Hidden file inputs */}
        <input
          ref={combinedFileRef}
          type="file"
          accept=".csv,.tsv,.txt"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFileUpload(f, 'combined');
            e.target.value = '';
          }}
        />
        <input
          ref={collarFileRef}
          type="file"
          accept=".csv,.tsv,.txt"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFileUpload(f, 'collar');
            e.target.value = '';
          }}
        />
        <input
          ref={strataFileRef}
          type="file"
          accept=".csv,.tsv,.txt"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFileUpload(f, 'strata');
            e.target.value = '';
          }}
        />

        {/* Main Scrollable Content */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 text-xs text-slate-700 dark:text-slate-200">
          {/* ================================================================ */}
          {/* TAB 1: DRILLHOLES & STRATA                                       */}
          {/* ================================================================ */}
          {activeTab === 'drillholes' && (
            <div className="space-y-4">
              {/* Action / Import Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded border border-slate-300 dark:border-slate-700 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setImportMode('combined')}
                      className={`px-2.5 py-1.5 text-xs ${
                        importMode === 'combined'
                          ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900 font-semibold'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      Combined CSV
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportMode('two-table')}
                      className={`px-2.5 py-1.5 text-xs ${
                        importMode === 'two-table'
                          ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900 font-semibold'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      Separate Collar + Strata CSV
                    </button>
                  </div>

                  {importMode === 'combined' ? (
                    <button
                      type="button"
                      onClick={() => combinedFileRef.current?.click()}
                      className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold flex items-center gap-1.5"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Import Drillhole CSV / TXT</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => collarFileRef.current?.click()}
                        className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold flex items-center gap-1.5"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>{rawCollarTable ? `Collar: ${rawCollarTable.fileName}` : 'Upload Collar CSV'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => strataFileRef.current?.click()}
                        className="px-3 py-1.5 rounded bg-sky-600 hover:bg-sky-700 text-white font-semibold flex items-center gap-1.5"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>{rawStrataTable ? `Strata: ${rawStrataTable.fileName}` : 'Upload Strata / Assay CSV'}</span>
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => downloadTextFile(buildDrillholeCsvTemplate(), 'drillholes_template.csv')}
                    className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-slate-500" />
                    <span>CSV Template</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleLoadSampleDataset}
                    className="px-2.5 py-1.5 rounded border border-amber-500/60 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 font-medium"
                  >
                    Load Sample Multi-Seam Dataset
                  </button>
                </div>

                {dataset && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handlePlotCollarsToMap}
                      className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-700 text-white font-semibold flex items-center gap-1.5"
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      <span>Plot Drillholes on Map</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onDatasetChange(null);
                        setReserveResult(null);
                        setLastGeneratedGrids([]);
                      }}
                      className="p-1.5 rounded border border-slate-300 dark:border-slate-700 text-rose-500 hover:bg-rose-500/10"
                      title="Clear drillhole dataset"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {importError && (
                <div className="rounded border border-rose-500/50 bg-rose-500/10 p-2.5 flex items-center gap-2 text-rose-700 dark:text-rose-300">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{importError}</span>
                </div>
              )}

              {/* Column Mapper Staging Panel (when CSV is uploaded) */}
              {mapping && availableImportHeaders.length > 0 && (
                <div className="rounded border border-emerald-500/50 bg-slate-50 dark:bg-slate-900/70 p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Map Drillhole Columns &amp; Coordinate System
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Verify detected columns (depths OR roof/floor elevations) and select any numeric quality attributes (Ash, Sulfur, BTU, Moisture, etc.).
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setRawCombinedTable(null);
                        setRawCollarTable(null);
                        setRawStrataTable(null);
                        setMapping(null);
                      }}
                      className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
                    >
                      Cancel
                    </button>
                  </div>

                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
                    <label className="space-y-1">
                      <span className="text-slate-500 dark:text-slate-400">Coordinate System (CRS)</span>
                      <select
                        value={importCrs}
                        onChange={(e) => setImportCrs(e.target.value)}
                        className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono text-[11px]"
                      >
                        <option value="EPSG:4326">EPSG:4326 (WGS84 Lon / Lat)</option>
                        {CRS_PICKER_OPTIONS.filter((c) => c.code !== 'EPSG:4326').map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.label}
                          </option>
                        ))}
                        {customCrsList.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.code} — {c.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-500 dark:text-slate-400">Elevation / Depth Units</span>
                      <select
                        value={importVertUnit}
                        onChange={(e) => setImportVertUnit(e.target.value as 'ft' | 'm')}
                        className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                      >
                        <option value="ft">Feet (ft)</option>
                        <option value="m">Meters (m)</option>
                      </select>
                    </label>
                    {(
                      [
                        ['holeId', 'Hole ID *'],
                        ['x', 'Easting / Lon *'],
                        ['y', 'Northing / Lat *'],
                        ['collarElev', 'Collar Elevation'],
                        ['totalDepth', 'Total Depth (opt)'],
                        ['strataName', 'Seam / Strata *'],
                        ['fromDepth', 'From Depth'],
                        ['toDepth', 'To Depth'],
                        ['topElev', 'Top Elev (opt)'],
                        ['bottomElev', 'Bottom Elev (opt)'],
                        ['thickness', 'Thickness (opt)'],
                        ['specificGravity', 'Specific Gravity (opt)'],
                      ] as Array<[keyof CsvColumnMapping, string]>
                    ).map(([field, label]) => (
                      <label key={field} className="space-y-1">
                        <span className="text-slate-500 dark:text-slate-400">{label}</span>
                        <select
                          value={(mapping[field] as string) ?? ''}
                          onChange={(e) =>
                            setMapping((prev) =>
                              prev ? { ...prev, [field]: e.target.value || undefined } : prev
                            )
                          }
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono text-[11px]"
                        >
                          <option value="">(None)</option>
                          {availableImportHeaders.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>

                  {/* Quality Attribute Checkboxes */}
                  <div className="space-y-1.5">
                    <span className="text-slate-500 dark:text-slate-400 block">
                      Quality / Assay Columns to Import (Ash, Sulfur, BTU, Moisture, Grade, etc.):
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {availableImportHeaders.map((h) => {
                        const checked = mapping.qualityColumns.includes(h);
                        return (
                          <label
                            key={h}
                            className={`px-2 py-1 rounded border cursor-pointer inline-flex items-center gap-1.5 text-[11px] font-mono ${
                              checked
                                ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                                : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setMapping((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        qualityColumns: checked
                                          ? prev.qualityColumns.filter((q) => q !== h)
                                          : [...prev.qualityColumns, h],
                                      }
                                    : prev
                                )
                              }
                              className="accent-amber-500"
                            />
                            <span>{h}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleCommitCsvImport}
                      className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                    >
                      Import Drillholes into Project
                    </button>
                  </div>
                </div>
              )}

              {/* Empty state */}
              {!dataset && !mapping && (
                <div className="rounded border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-3">
                  <Database className="w-8 h-8 text-amber-500 mx-auto opacity-80" />
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    No Drillhole Database Loaded
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-lg mx-auto">
                    Import your exploration drillholes (CSV / TXT with collar coordinates, seam depths
                    or roof/floor elevations, and quality attributes like Ash, Sulfur, BTU, or Moisture)
                    — or load the 18-hole, 3-seam sample exploration dataset to test multi-seam modeling,
                    cross-sections, and reserve calculations.
                  </p>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => combinedFileRef.current?.click()}
                      className="px-3.5 py-2 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                    >
                      Import Drillhole CSV
                    </button>
                    <button
                      type="button"
                      onClick={handleLoadSampleDataset}
                      className="px-3.5 py-2 rounded border border-amber-500/60 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 font-semibold"
                    >
                      Load Sample Multi-Seam Dataset
                    </button>
                  </div>
                </div>
              )}

              {/* Active Dataset View: QA + Stratigraphic Column + Hole Browser */}
              {dataset && (
                <div className="space-y-4">
                  {/* QA Validation Status Strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-[11.5px]">
                    <div className="flex items-center gap-2">
                      {validationIssues.length === 0 ? (
                        <>
                          <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                          <span className="font-medium text-emerald-700 dark:text-emerald-300">
                            Drillhole QA Passed — {dataset.holes.length} collars,{' '}
                            {dataset.intervals.length} intervals verified
                          </span>
                        </>
                      ) : (
                        <>
                          <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                          <span className="font-medium text-amber-700 dark:text-amber-300">
                            {validationIssues.length} QA warning/error
                            {validationIssues.length === 1 ? '' : 's'} flagged:{' '}
                            {validationIssues[0].holeId} — {validationIssues[0].message}
                          </span>
                        </>
                      )}
                    </div>
                    <span className="font-mono text-slate-500 dark:text-slate-400">
                      Quality Attributes: {dataset.qualityFields.length > 0 ? dataset.qualityFields.join(', ') : 'None'}
                    </span>
                  </div>

                  {/* Stratigraphic Column Definition Table */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Stratigraphic Column (Top-to-Bottom Order — Key Seams vs. Waste)
                      </h3>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        Order controls non-crossing conformance &amp; interburden calculation
                      </span>
                    </div>
                    <div className="rounded border border-slate-200 dark:border-slate-800 overflow-x-auto">
                      <table className="w-full text-left border-collapse text-[11.5px]">
                        <thead className="bg-slate-50 dark:bg-slate-900/80 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                          <tr>
                            <th className="py-1.5 px-2.5 w-16">Order</th>
                            <th className="py-1.5 px-2.5">Strata / Seam Name</th>
                            <th className="py-1.5 px-2.5 w-24">Key Seam</th>
                            <th className="py-1.5 px-2.5 w-16">Color</th>
                            <th className="py-1.5 px-2.5 w-24">Density (SG)</th>
                            <th className="py-1.5 px-2.5 w-24">Recovery %</th>
                            <th className="py-1.5 px-2.5 w-28">Cutoff ({lenUnit})</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono tabular-nums">
                          {dataset.strataOrder.map((s, idx) => (
                            <tr key={s.name} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                              <td className="py-1.5 px-2.5">
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={idx === 0}
                                    onClick={() => moveStrataOrder(idx, -1)}
                                    className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30"
                                    title="Move up"
                                  >
                                    <ArrowUp className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={idx === dataset.strataOrder.length - 1}
                                    onClick={() => moveStrataOrder(idx, 1)}
                                    className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30"
                                    title="Move down"
                                  >
                                    <ArrowDown className="w-3 h-3" />
                                  </button>
                                </div>
                              </td>
                              <td className="py-1.5 px-2.5 font-sans font-medium text-slate-900 dark:text-slate-100">
                                {s.name}
                              </td>
                              <td className="py-1.5 px-2.5">
                                <input
                                  type="checkbox"
                                  checked={s.isKeyStrata}
                                  onChange={(e) =>
                                    updateStrataDef(s.name, { isKeyStrata: e.target.checked })
                                  }
                                  className="accent-amber-500"
                                />
                              </td>
                              <td className="py-1.5 px-2.5">
                                <input
                                  type="color"
                                  value={s.color}
                                  onChange={(e) => updateStrataDef(s.name, { color: e.target.value })}
                                  className="w-6 h-5 rounded cursor-pointer border-0 bg-transparent"
                                />
                              </td>
                              <td className="py-1.5 px-2.5">
                                <input
                                  type="number"
                                  step="0.02"
                                  min="0.5"
                                  max="6"
                                  value={s.defaultSG}
                                  onChange={(e) =>
                                    updateStrataDef(s.name, { defaultSG: Number(e.target.value) || 1.35 })
                                  }
                                  className="w-20 px-1.5 py-0.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                                />
                              </td>
                              <td className="py-1.5 px-2.5">
                                <input
                                  type="number"
                                  step="1"
                                  min="10"
                                  max="100"
                                  value={s.defaultRecoveryPct}
                                  onChange={(e) =>
                                    updateStrataDef(s.name, {
                                      defaultRecoveryPct: Number(e.target.value) || 85,
                                    })
                                  }
                                  className="w-16 px-1.5 py-0.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                                />
                              </td>
                              <td className="py-1.5 px-2.5">
                                <input
                                  type="number"
                                  step="0.1"
                                  min="0"
                                  value={Number((s.minCutoffThicknessM * lenFactor).toFixed(2))}
                                  onChange={(e) =>
                                    updateStrataDef(s.name, {
                                      minCutoffThicknessM: (Number(e.target.value) || 0) / lenFactor,
                                    })
                                  }
                                  className="w-20 px-1.5 py-0.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                                />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Two-Column Drillhole Collar & Downhole Interval Inspector */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                    <div className="lg:col-span-5 rounded border border-slate-200 dark:border-slate-800 flex flex-col max-h-[260px]">
                      <div className="px-2.5 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80 flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">
                          Drillhole Collars ({dataset.holes.length})
                        </span>
                        <input
                          type="text"
                          value={holeFilter}
                          onChange={(e) => setHoleFilter(e.target.value)}
                          placeholder="Filter Hole ID..."
                          className="px-2 py-0.5 text-[11px] rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 w-32"
                        />
                      </div>
                      <div className="overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800/70 font-mono tabular-nums text-[11px]">
                        {filteredHoles.map((h) => (
                          <button
                            key={h.holeId}
                            type="button"
                            onClick={() => setSelectedHoleId(h.holeId)}
                            className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 transition-colors ${
                              selectedHoleId === h.holeId
                                ? 'bg-amber-500/15 text-amber-900 dark:text-amber-200 font-semibold'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <span>{h.holeId}</span>
                            <span className="text-slate-500 dark:text-slate-400">
                              El {(h.collarElevM * lenFactor).toFixed(1)}{lenUnit} · TD{' '}
                              {(h.totalDepthM * lenFactor).toFixed(1)}{lenUnit}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="lg:col-span-7 rounded border border-slate-200 dark:border-slate-800 flex flex-col max-h-[260px]">
                      <div className="px-2.5 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80 flex items-center justify-between">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">
                          Downhole Lithology &amp; Assays — {selectedHoleId ?? 'Select a hole'}
                        </span>
                        <span className="text-[11px] font-mono text-slate-500">
                          {selectedHoleIntervals.length} intervals
                        </span>
                      </div>
                      <div className="overflow-auto flex-1">
                        <table className="w-full text-left border-collapse font-mono tabular-nums text-[11px]">
                          <thead className="sticky top-0 bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                            <tr>
                              <th className="py-1 px-2">Strata</th>
                              <th className="py-1 px-2">From ({lenUnit})</th>
                              <th className="py-1 px-2">To ({lenUnit})</th>
                              <th className="py-1 px-2">Thk ({lenUnit})</th>
                              {dataset.qualityFields.map((qf) => (
                                <th key={qf} className="py-1 px-2">
                                  {qf}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/60">
                            {selectedHoleIntervals.map((iv) => (
                              <tr key={iv.id}>
                                <td className="py-1 px-2 font-sans font-medium text-slate-900 dark:text-slate-100">
                                  {iv.strataName}
                                </td>
                                <td className="py-1 px-2">{(iv.fromDepthM * lenFactor).toFixed(1)}</td>
                                <td className="py-1 px-2">{(iv.toDepthM * lenFactor).toFixed(1)}</td>
                                <td className="py-1 px-2 text-emerald-600 dark:text-emerald-400 font-semibold">
                                  {(iv.thicknessM * lenFactor).toFixed(2)}
                                </td>
                                {dataset.qualityFields.map((qf) => (
                                  <td key={qf} className="py-1 px-2">
                                    {Number.isFinite(iv.attributes[qf]) ? iv.attributes[qf] : '—'}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB 2: STRATA & ATTRIBUTE GRIDS (CARLSON STRATACALC)             */}
          {/* ================================================================ */}
          {activeTab === 'grids' && (
            <div className="space-y-4">
              {!dataset ? (
                <div className="rounded border border-amber-400/50 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>Import drillholes (or load the sample multi-seam dataset) in the Drillholes tab first.</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('drillholes')}
                    className="px-3 py-1.5 rounded bg-amber-600 text-white font-semibold shrink-0"
                  >
                    Go to Drillholes
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  {/* Left Parameter Column */}
                  <div className="lg:col-span-5 space-y-3.5">
                    {/* Seams Multi-Select */}
                    <div className="rounded border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          1. Target Seams / Strata
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedSeams(
                              selectedSeams.length === keySeamNames.length ? [] : keySeamNames
                            )
                          }
                          className="text-[11px] text-emerald-600 dark:text-emerald-400 hover:underline"
                        >
                          {selectedSeams.length === keySeamNames.length ? 'Clear' : 'Select Key Seams'}
                        </button>
                      </div>
                      <div className="space-y-1 max-h-36 overflow-y-auto">
                        {dataset.strataOrder.map((s) => {
                          const checked = selectedSeams.includes(s.name);
                          return (
                            <label
                              key={s.name}
                              className="flex items-center justify-between gap-2 px-2 py-1 rounded hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                            >
                              <span className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setSelectedSeams((prev) =>
                                      checked ? prev.filter((x) => x !== s.name) : [...prev, s.name]
                                    )
                                  }
                                  className="accent-amber-500"
                                />
                                <span
                                  className="w-2.5 h-2.5 rounded-xs shrink-0"
                                  style={{ backgroundColor: s.color }}
                                />
                                <span className="font-medium text-slate-800 dark:text-slate-100">
                                  {s.name}
                                </span>
                              </span>
                              <span className="text-[10.5px] font-mono text-slate-400">
                                {s.isKeyStrata ? 'Key Seam' : 'Waste'}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    {/* Interpolation & Conformance */}
                    <div className="rounded border border-slate-200 dark:border-slate-800 p-3 space-y-2.5">
                      <span className="font-semibold text-slate-900 dark:text-slate-100 block">
                        2. Interpolation &amp; Geological Modeling
                      </span>
                      <div className="grid grid-cols-2 gap-2.5">
                        <label className="space-y-1">
                          <span className="text-slate-500 dark:text-slate-400">Algorithm</span>
                          <select
                            value={method}
                            onChange={(e) => setMethod(e.target.value as GeologyInterpolationMethod)}
                            className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                          >
                            <option value="kriging">Ordinary Kriging (Spherical)</option>
                            <option value="tin">Triangulation (Delaunay TIN)</option>
                            <option value="idw">Inverse Distance (IDW)</option>
                            <option value="polynomial">Polynomial Trend (2nd Order)</option>
                          </select>
                        </label>
                        <label className="space-y-1">
                          <span className="text-slate-500 dark:text-slate-400">
                            Grid Spacing ({lenUnit})
                          </span>
                          <input
                            type="number"
                            min={isImp ? 10 : 3}
                            step={isImp ? 25 : 5}
                            value={Math.round(gridSpacingM * lenFactor)}
                            onChange={(e) =>
                              setGridSpacingM(
                                Math.max(3, (Number(e.target.value) || 25) / lenFactor)
                              )
                            }
                            className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono"
                          />
                        </label>
                      </div>

                      {method === 'idw' && (
                        <label className="flex items-center justify-between gap-2 text-[11.5px]">
                          <span className="text-slate-500 dark:text-slate-400">
                            IDW Power Exponent: <strong className="font-mono">{idwPower.toFixed(1)}</strong>
                          </span>
                          <input
                            type="range"
                            min={1}
                            max={4}
                            step={0.5}
                            value={idwPower}
                            onChange={(e) => setIdwPower(Number(e.target.value))}
                            className="w-32 accent-amber-500"
                          />
                        </label>
                      )}

                      <label className="block space-y-1">
                        <span className="text-slate-500 dark:text-slate-400">
                          Surface Topography DEM (for Overburden &amp; Strip Ratio)
                        </span>
                        <select
                          value={surfaceTopoLayerId}
                          onChange={(e) => setSurfaceTopoLayerId(e.target.value)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                        >
                          <option value="">Interpolate from Drillhole Collar Elevations</option>
                          {demLayers.map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.name} ({l.elevationGrid?.cols}×{l.elevationGrid?.rows})
                            </option>
                          ))}
                        </select>
                      </label>

                      <div className="space-y-1.5 pt-1">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={modelPinchOuts}
                            onChange={(e) => setModelPinchOuts(e.target.checked)}
                            className="accent-emerald-600"
                          />
                          <span>Model Pinch-Outs (deep holes missing seam = 0 thickness)</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={enforceNonCrossing}
                            onChange={(e) => setEnforceNonCrossing(e.target.checked)}
                            className="accent-emerald-600"
                          />
                          <span>Enforce Non-Crossing Strata Conformance (Surface ≥ Roof ≥ Floor)</span>
                        </label>
                      </div>
                    </div>

                    {/* Crop Polygon & Contours */}
                    <div className="rounded border border-slate-200 dark:border-slate-800 p-3 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          3. Crop Polygon &amp; Isopach Contours
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            persistCurrentSession('grids');
                            onRequestDrawCropPolygon('grids');
                          }}
                          className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-medium flex items-center gap-1"
                        >
                          <Pentagon className="w-3 h-3" />
                          <span>Draw Polygon</span>
                        </button>
                      </div>

                      <select
                        value={gridCropMaskId}
                        onChange={(e) => setGridCropMaskId(e.target.value)}
                        className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                      >
                        <option value="">Full Drillhole Extent (No Crop)</option>
                        {cropOptions.map((c) => (
                          <option key={c.id} value={c.id}>
                            Crop to: {c.label}
                          </option>
                        ))}
                      </select>

                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <label className="inline-flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={generateContours}
                            onChange={(e) => setGenerateContours(e.target.checked)}
                            className="accent-amber-500"
                          />
                          <span>Auto-Generate Contours</span>
                        </label>
                        {generateContours && (
                          <label className="inline-flex items-center gap-1.5 text-[11px]">
                            <span className="text-slate-500">Interval ({lenUnit})</span>
                            <input
                              type="number"
                              min={0.5}
                              step={0.5}
                              value={contourInterval}
                              onChange={(e) => setContourInterval(Number(e.target.value) || 2)}
                              className="w-16 px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono"
                            />
                          </label>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right Column: Structural & Quality Attribute Grids Selection + Results */}
                  <div className="lg:col-span-7 space-y-3.5">
                    {/* Structural Grids */}
                    <div className="rounded border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100 block">
                        Structural &amp; Mine Geometry Grids (Per Selected Seam)
                      </span>
                      <div className="grid grid-cols-2 gap-2">
                        {STRUCTURAL_METRIC_OPTIONS.map((opt) => {
                          const checked = structuralMetrics.includes(opt.id);
                          return (
                            <label
                              key={opt.id}
                              className={`p-2 rounded border cursor-pointer flex items-start gap-2 transition-colors ${
                                checked
                                  ? 'border-emerald-500 bg-emerald-500/10'
                                  : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setStructuralMetrics((prev) =>
                                    checked ? prev.filter((x) => x !== opt.id) : [...prev, opt.id]
                                  )
                                }
                                className="mt-0.5 accent-emerald-600"
                              />
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-900 dark:text-slate-100">
                                  {opt.label}
                                </div>
                                <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                                  {opt.desc}
                                </div>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    {/* Quality Attribute Grids (Ash, Sulfur, BTU, Moisture, etc.) */}
                    <div className="rounded border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          Quality Attribute Grids (Ash, Sulfur, BTU, Moisture, etc.)
                        </span>
                        {dataset.qualityFields.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setQualityAttributes(
                                qualityAttributes.length === dataset.qualityFields.length
                                  ? []
                                  : [...dataset.qualityFields]
                              )
                            }
                            className="text-[11px] text-amber-600 dark:text-amber-400 hover:underline"
                          >
                            {qualityAttributes.length === dataset.qualityFields.length
                              ? 'Clear All'
                              : 'Select All'}
                          </button>
                        )}
                      </div>
                      {dataset.qualityFields.length === 0 ? (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          No numeric quality columns found in the active drillhole dataset. Include columns
                          like Ash, Sulfur, BTU, or Moisture in your drillhole CSV to generate attribute grids.
                        </p>
                      ) : (
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                          {dataset.qualityFields.map((qf) => {
                            const checked = qualityAttributes.includes(qf);
                            return (
                              <label
                                key={qf}
                                className={`px-2.5 py-2 rounded border cursor-pointer flex items-center gap-2 transition-colors ${
                                  checked
                                    ? 'border-amber-500 bg-amber-500/10 font-semibold text-amber-900 dark:text-amber-200'
                                    : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setQualityAttributes((prev) =>
                                      checked ? prev.filter((x) => x !== qf) : [...prev, qf]
                                    )
                                  }
                                  className="accent-amber-500"
                                />
                                <span className="truncate font-mono text-[11.5px]">{qf}</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {gridError && (
                      <div className="rounded border border-rose-500/50 bg-rose-500/10 p-2.5 flex items-center gap-2 text-rose-700 dark:text-rose-300">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{gridError}</span>
                      </div>
                    )}

                    {/* Run Button */}
                    <div className="flex items-center justify-between gap-3 pt-1">
                      <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        Planned output: {selectedSeams.length} seam(s) ×{' '}
                        {structuralMetrics.length + qualityAttributes.length} grid type(s)
                      </span>
                      <button
                        type="button"
                        disabled={
                          isGeneratingGrids ||
                          selectedSeams.length === 0 ||
                          structuralMetrics.length + qualityAttributes.length === 0
                        }
                        onClick={() => void handleGenerateGrids()}
                        className="px-4 py-2 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold flex items-center gap-2 disabled:opacity-50"
                      >
                        {isGeneratingGrids ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Modeling Grids...</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-4 h-4" />
                            <span>Generate Geology &amp; Quality Grids to Map</span>
                          </>
                        )}
                      </button>
                    </div>

                    {/* Generated Grids Statistics Table */}
                    {lastGeneratedGrids.length > 0 && (
                      <div className="rounded border border-emerald-500/40 overflow-hidden">
                        <div className="px-3 py-1.5 bg-emerald-500/10 border-b border-emerald-500/30 font-semibold text-emerald-800 dark:text-emerald-200 flex items-center justify-between">
                          <span>Added {lastGeneratedGrids.length} Geology Grids to Map Layers</span>
                          <span className="text-[11px] font-mono">Ready for 2D/3D, Contours &amp; GeoTIFF Export</span>
                        </div>
                        <div className="max-h-48 overflow-auto">
                          <table className="w-full text-left border-collapse font-mono tabular-nums text-[11px]">
                            <thead className="bg-slate-50 dark:bg-slate-900 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                              <tr>
                                <th className="py-1.5 px-2.5">Seam</th>
                                <th className="py-1.5 px-2.5">Grid Metric</th>
                                <th className="py-1.5 px-2.5">Min</th>
                                <th className="py-1.5 px-2.5">Mean</th>
                                <th className="py-1.5 px-2.5">Max</th>
                                <th className="py-1.5 px-2.5">Cells</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                              {lastGeneratedGrids.map((g) => (
                                <tr key={g.key}>
                                  <td className="py-1 px-2.5 font-sans font-medium">{g.seamName}</td>
                                  <td className="py-1 px-2.5">{g.metricLabel}</td>
                                  <td className="py-1 px-2.5">{g.stats.minVal.toFixed(2)} {g.unitLabel}</td>
                                  <td className="py-1 px-2.5 font-semibold text-emerald-600 dark:text-emerald-400">
                                    {g.stats.meanVal.toFixed(2)} {g.unitLabel}
                                  </td>
                                  <td className="py-1 px-2.5">{g.stats.maxVal.toFixed(2)} {g.unitLabel}</td>
                                  <td className="py-1 px-2.5 text-slate-500">{g.stats.validCells.toLocaleString()}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB 3: STRATIGRAPHIC CROSS-SECTION & FENCE DIAGRAM               */}
          {/* ================================================================ */}
          {activeTab === 'cross-section' && (
            <div>
              {!dataset ? (
                <div className="rounded border border-amber-400/50 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>Load a drillhole dataset first to view multi-seam stratigraphic cross-sections.</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('drillholes')}
                    className="px-3 py-1.5 rounded bg-amber-600 text-white font-semibold shrink-0"
                  >
                    Go to Drillholes
                  </button>
                </div>
              ) : (
                <StratigraphicCrossSection
                  dataset={dataset}
                  units={units}
                  onAddSectionLineToMap={handleAddSectionLineToMap}
                />
              )}
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB 4: MULTI-SEAM RESERVES & STRIPPING RATIO                     */}
          {/* ================================================================ */}
          {activeTab === 'reserves' && (
            <div className="space-y-4">
              {!dataset ? (
                <div className="rounded border border-amber-400/50 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>Load a drillhole dataset first to run multi-seam reserve and quality calculations.</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('drillholes')}
                    className="px-3 py-1.5 rounded bg-amber-600 text-white font-semibold shrink-0"
                  >
                    Go to Drillholes
                  </button>
                </div>
              ) : (
                <>
                  {/* Boundary & Classification Bar */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3 rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50/70 dark:bg-slate-900/40">
                    <div className="md:col-span-6 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          Evaluation Boundary (Pit / Lease Polygon)
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            persistCurrentSession('reserves');
                            onRequestDrawCropPolygon('reserves');
                          }}
                          className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-medium flex items-center gap-1"
                        >
                          <Pentagon className="w-3 h-3" />
                          <span>Draw Pit / Lease Polygon</span>
                        </button>
                      </div>
                      <select
                        value={reserveCropMaskId}
                        onChange={(e) => setReserveCropMaskId(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                      >
                        <option value="">Full Drillhole Basin Extent</option>
                        {cropOptions.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="md:col-span-3 space-y-1.5">
                      <span className="text-slate-500 dark:text-slate-400 block">
                        Measured Radius ({lenUnit})
                      </span>
                      <input
                        type="number"
                        min={50}
                        value={Math.round(measuredRadiusM * lenFactor)}
                        onChange={(e) =>
                          setMeasuredRadiusM(Math.max(20, (Number(e.target.value) || 400) / lenFactor))
                        }
                        className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono"
                      />
                    </div>

                    <div className="md:col-span-3 space-y-1.5">
                      <span className="text-slate-500 dark:text-slate-400 block">
                        Indicated Radius ({lenUnit})
                      </span>
                      <input
                        type="number"
                        min={100}
                        value={Math.round(indicatedRadiusM * lenFactor)}
                        onChange={(e) =>
                          setIndicatedRadiusM(
                            Math.max(50, (Number(e.target.value) || 1200) / lenFactor)
                          )
                        }
                        className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono"
                      />
                    </div>
                  </div>

                  {/* Per-Seam Reserve Parameters Table */}
                  <div className="rounded border border-slate-200 dark:border-slate-800 overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[11.5px] font-mono tabular-nums">
                      <thead className="bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                        <tr>
                          <th className="py-1.5 px-2.5 font-sans">Key Seam</th>
                          <th className="py-1.5 px-2.5">SG (g/cm³)</th>
                          <th className="py-1.5 px-2.5">Recovery %</th>
                          <th className="py-1.5 px-2.5">Dilution %</th>
                          <th className="py-1.5 px-2.5">Wash Yield %</th>
                          <th className="py-1.5 px-2.5">Min Cutoff ({lenUnit})</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {seamReserveParams.map((sp, i) => (
                          <tr key={sp.seamName}>
                            <td className="py-1.5 px-2.5 font-sans font-semibold text-slate-900 dark:text-slate-100">
                              {sp.seamName}
                            </td>
                            <td className="py-1.5 px-2.5">
                              <input
                                type="number"
                                step="0.02"
                                value={sp.specificGravity}
                                onChange={(e) =>
                                  setSeamReserveParams((prev) =>
                                    prev.map((x, idx) =>
                                      idx === i
                                        ? { ...x, specificGravity: Number(e.target.value) || 1.35 }
                                        : x
                                    )
                                  )
                                }
                                className="w-20 px-1.5 py-0.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                              />
                            </td>
                            <td className="py-1.5 px-2.5">
                              <input
                                type="number"
                                step="1"
                                min="1"
                                max="100"
                                value={sp.recoveryPct}
                                onChange={(e) =>
                                  setSeamReserveParams((prev) =>
                                    prev.map((x, idx) =>
                                      idx === i ? { ...x, recoveryPct: Number(e.target.value) || 85 } : x
                                    )
                                  )
                                }
                                className="w-16 px-1.5 py-0.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                              />
                            </td>
                            <td className="py-1.5 px-2.5">
                              <input
                                type="number"
                                step="0.5"
                                min="0"
                                max="40"
                                value={sp.dilutionPct}
                                onChange={(e) =>
                                  setSeamReserveParams((prev) =>
                                    prev.map((x, idx) =>
                                      idx === i ? { ...x, dilutionPct: Number(e.target.value) || 0 } : x
                                    )
                                  )
                                }
                                className="w-16 px-1.5 py-0.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                              />
                            </td>
                            <td className="py-1.5 px-2.5">
                              <input
                                type="number"
                                step="1"
                                min="10"
                                max="100"
                                value={sp.washYieldPct}
                                onChange={(e) =>
                                  setSeamReserveParams((prev) =>
                                    prev.map((x, idx) =>
                                      idx === i ? { ...x, washYieldPct: Number(e.target.value) || 85 } : x
                                    )
                                  )
                                }
                                className="w-16 px-1.5 py-0.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                              />
                            </td>
                            <td className="py-1.5 px-2.5">
                              <input
                                type="number"
                                step="0.1"
                                min="0"
                                value={Number((sp.minCutoffThicknessM * lenFactor).toFixed(2))}
                                onChange={(e) =>
                                  setSeamReserveParams((prev) =>
                                    prev.map((x, idx) =>
                                      idx === i
                                        ? {
                                            ...x,
                                            minCutoffThicknessM:
                                              (Number(e.target.value) || 0) / lenFactor,
                                          }
                                        : x
                                    )
                                  )
                                }
                                className="w-20 px-1.5 py-0.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {reserveError && (
                    <div className="rounded border border-rose-500/50 bg-rose-500/10 p-2.5 flex items-center gap-2 text-rose-700 dark:text-rose-300">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{reserveError}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Uses {method.toUpperCase()} stratigraphic modeling with thickness-weighted quality blending
                    </span>
                    <div className="flex items-center gap-2">
                      {reserveResult && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              downloadTextFile(
                                exportReservesToCsv(reserveResult, units),
                                `${dataset.name.replace(/\s+/g, '_')}_reserves.csv`
                              )
                            }
                            className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Export Reserve CSV</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleSendReservesToTiming}
                            className="px-3 py-1.5 rounded border border-amber-500/60 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 font-medium"
                          >
                            Send to Production Timing →
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        disabled={isCalculatingReserves || seamReserveParams.length === 0}
                        onClick={() => void handleCalculateReserves()}
                        className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {isCalculatingReserves ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Calculating...</span>
                          </>
                        ) : (
                          <>
                            <Calculator className="w-3.5 h-3.5" />
                            <span>Calculate Multi-Seam Reserves</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Reserve Output Report */}
                  {reserveResult && (
                    <div className="space-y-3 pt-1">
                      {/* KPI Strip */}
                      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                        <div className="rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50 dark:bg-slate-900/60">
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            Clean Recoverable Tonnage
                          </div>
                          <div className="text-lg font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
                            {Math.round(
                              isImp
                                ? reserveResult.totals.totalCleanShortTons
                                : reserveResult.totals.totalCleanMetricTonnes
                            ).toLocaleString()}{' '}
                            <span className="text-xs font-normal text-slate-400">{tonUnit}</span>
                          </div>
                        </div>
                        <div className="rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50 dark:bg-slate-900/60">
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            Total Overburden / Waste
                          </div>
                          <div className="text-lg font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                            {Math.round(
                              isImp
                                ? reserveResult.totals.totalOverburdenBcy
                                : reserveResult.totals.totalOverburdenCbm
                            ).toLocaleString()}{' '}
                            <span className="text-xs font-normal text-slate-400">{volUnit}</span>
                          </div>
                        </div>
                        <div className="rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50 dark:bg-slate-900/60">
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            Overall Stripping Ratio
                          </div>
                          <div className="text-lg font-mono font-bold tabular-nums text-amber-600 dark:text-amber-400 mt-0.5">
                            {(isImp
                              ? reserveResult.totals.overallStripRatioImp
                              : reserveResult.totals.overallStripRatioMet
                            ).toFixed(2)}{' '}
                            <span className="text-xs font-normal text-slate-400">{srUnit}</span>
                          </div>
                        </div>
                        <div className="rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50 dark:bg-slate-900/60">
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            Minable Footprint Area
                          </div>
                          <div className="text-lg font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                            {(isImp
                              ? reserveResult.totals.footprintAcres
                              : reserveResult.totals.footprintHectares
                            ).toFixed(2)}{' '}
                            <span className="text-xs font-normal text-slate-400">{areaUnit}</span>
                          </div>
                        </div>
                      </div>

                      {/* Measured / Indicated / Inferred Confidence Breakdown */}
                      <div className="rounded border border-slate-200 dark:border-slate-800 p-2.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-mono tabular-nums">
                        <span className="font-sans font-semibold text-slate-800 dark:text-slate-100">
                          Resource Confidence (Clean {tonUnit}):
                        </span>
                        <div className="flex flex-wrap items-center gap-4">
                          <span className="text-emerald-600 dark:text-emerald-400">
                            Measured:{' '}
                            <strong>
                              {Math.round(
                                isImp
                                  ? reserveResult.totals.measuredShortTons
                                  : reserveResult.totals.measuredMetricTonnes
                              ).toLocaleString()}
                            </strong>
                          </span>
                          <span className="text-sky-600 dark:text-sky-400">
                            Indicated:{' '}
                            <strong>
                              {Math.round(
                                isImp
                                  ? reserveResult.totals.indicatedShortTons
                                  : reserveResult.totals.indicatedMetricTonnes
                              ).toLocaleString()}
                            </strong>
                          </span>
                          <span className="text-amber-600 dark:text-amber-400">
                            Inferred:{' '}
                            <strong>
                              {Math.round(
                                isImp
                                  ? reserveResult.totals.inferredShortTons
                                  : reserveResult.totals.inferredMetricTonnes
                              ).toLocaleString()}
                            </strong>
                          </span>
                        </div>
                      </div>

                      {/* Multi-Seam Detailed Table */}
                      <div className="rounded border border-slate-200 dark:border-slate-800 overflow-x-auto">
                        <table className="w-full text-left border-collapse font-mono tabular-nums text-[11px]">
                          <thead className="bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                            <tr>
                              <th className="py-1.5 px-2 font-sans">Seam</th>
                              <th className="py-1.5 px-2">Area ({areaUnit})</th>
                              <th className="py-1.5 px-2">Avg Thk ({lenUnit})</th>
                              <th className="py-1.5 px-2">In-Place ({tonUnit})</th>
                              <th className="py-1.5 px-2">Clean ({tonUnit})</th>
                              <th className="py-1.5 px-2">Inc. Waste ({volUnit})</th>
                              <th className="py-1.5 px-2">Inc. SR</th>
                              <th className="py-1.5 px-2">Cum. SR</th>
                              {Object.keys(reserveResult.totals.blendedQualities).map((qf) => (
                                <th key={qf} className="py-1.5 px-2">
                                  {qf}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                            {reserveResult.seams.map((s) => (
                              <tr key={s.seamName}>
                                <td className="py-1.5 px-2 font-sans font-semibold text-slate-900 dark:text-slate-100">
                                  {s.seamName}
                                </td>
                                <td className="py-1.5 px-2">
                                  {(isImp ? s.areaAcres : s.areaHectares).toFixed(1)}
                                </td>
                                <td className="py-1.5 px-2">
                                  {(s.avgThicknessM * lenFactor).toFixed(2)}
                                </td>
                                <td className="py-1.5 px-2">
                                  {Math.round(
                                    isImp ? s.inPlaceShortTons : s.inPlaceMetricTonnes
                                  ).toLocaleString()}
                                </td>
                                <td className="py-1.5 px-2 font-semibold text-emerald-600 dark:text-emerald-400">
                                  {Math.round(
                                    isImp ? s.cleanShortTons : s.cleanMetricTonnes
                                  ).toLocaleString()}
                                </td>
                                <td className="py-1.5 px-2">
                                  {Math.round(
                                    isImp
                                      ? s.incrementalOverburdenCbm * CBM_TO_BCY
                                      : s.incrementalOverburdenCbm
                                  ).toLocaleString()}
                                </td>
                                <td className="py-1.5 px-2">
                                  {(isImp
                                    ? s.incrementalStripRatioImp
                                    : s.incrementalStripRatioMet
                                  ).toFixed(2)}
                                </td>
                                <td className="py-1.5 px-2 font-semibold text-amber-600 dark:text-amber-400">
                                  {(isImp
                                    ? s.cumulativeStripRatioImp
                                    : s.cumulativeStripRatioMet
                                  ).toFixed(2)}
                                </td>
                                {Object.keys(reserveResult.totals.blendedQualities).map((qf) => (
                                  <td key={qf} className="py-1.5 px-2">
                                    {s.weightedQualities[qf] ?? '—'}
                                  </td>
                                ))}
                              </tr>
                            ))}
                            <tr className="bg-slate-50 dark:bg-slate-900/80 font-semibold">
                              <td className="py-1.5 px-2 font-sans">TOTAL / BLENDED</td>
                              <td className="py-1.5 px-2">
                                {(isImp
                                  ? reserveResult.totals.footprintAcres
                                  : reserveResult.totals.footprintHectares
                                ).toFixed(1)}
                              </td>
                              <td className="py-1.5 px-2">—</td>
                              <td className="py-1.5 px-2">
                                {Math.round(
                                  isImp
                                    ? reserveResult.totals.totalInPlaceShortTons
                                    : reserveResult.totals.totalInPlaceMetricTonnes
                                ).toLocaleString()}
                              </td>
                              <td className="py-1.5 px-2 text-emerald-600 dark:text-emerald-400">
                                {Math.round(
                                  isImp
                                    ? reserveResult.totals.totalCleanShortTons
                                    : reserveResult.totals.totalCleanMetricTonnes
                                ).toLocaleString()}
                              </td>
                              <td className="py-1.5 px-2">
                                {Math.round(
                                  isImp
                                    ? reserveResult.totals.totalOverburdenBcy
                                    : reserveResult.totals.totalOverburdenCbm
                                ).toLocaleString()}
                              </td>
                              <td className="py-1.5 px-2">—</td>
                              <td className="py-1.5 px-2 text-amber-600 dark:text-amber-400">
                                {(isImp
                                  ? reserveResult.totals.overallStripRatioImp
                                  : reserveResult.totals.overallStripRatioMet
                                ).toFixed(2)}
                              </td>
                              {Object.keys(reserveResult.totals.blendedQualities).map((qf) => (
                                <td key={qf} className="py-1.5 px-2">
                                  {reserveResult.totals.blendedQualities[qf]}
                                </td>
                              ))}
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB 5: MINE PLANNING, PIT/PILLAR DESIGN & PRODUCTION TIMING      */}
          {/* ================================================================ */}
          {activeTab === 'planning' && (
            <div className="space-y-4">
              {/* Sub-mode switcher */}
              <div className="inline-flex rounded border border-slate-300 dark:border-slate-700 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setPlanSubTab('surface-pit')}
                  className={`px-3 py-1.5 text-xs font-medium flex items-center gap-1.5 ${
                    planSubTab === 'surface-pit'
                      ? 'bg-amber-600 text-white font-semibold'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Mountain className="w-3.5 h-3.5" />
                  <span>Surface Pit &amp; Spoil Swell</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPlanSubTab('underground')}
                  className={`px-3 py-1.5 text-xs font-medium flex items-center gap-1.5 ${
                    planSubTab === 'underground'
                      ? 'bg-amber-600 text-white font-semibold'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Grid3x3 className="w-3.5 h-3.5" />
                  <span>Underground Pillar &amp; Stability</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPlanSubTab('timing')}
                  className={`px-3 py-1.5 text-xs font-medium flex items-center gap-1.5 ${
                    planSubTab === 'timing'
                      ? 'bg-amber-600 text-white font-semibold'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Truck className="w-3.5 h-3.5" />
                  <span>Production Timing &amp; Haul Cycle</span>
                </button>
              </div>

              {/* 5A. Surface Pit, Highwall Bench & Spoil Swell */}
              {planSubTab === 'surface-pit' && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-6 rounded border border-slate-200 dark:border-slate-800 p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-semibold text-slate-900 dark:text-slate-100">
                        Highwall Bench &amp; Spoil Design Parameters
                      </h3>
                      {cropOptions.length > 0 && (
                        <select
                          defaultValue=""
                          onChange={(e) => {
                            if (e.target.value) handleLoadAreaFromPolygon(e.target.value, 'pit');
                          }}
                          className="px-2 py-1 text-[11px] rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 max-w-[180px]"
                        >
                          <option value="">Pull Area from Polygon...</option>
                          {cropOptions.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2.5 font-mono">
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Pit Top Area (acres)
                        </span>
                        <input
                          type="number"
                          min={0.5}
                          step={1}
                          value={pitAreaAcres}
                          onChange={(e) => setPitAreaAcres(Number(e.target.value) || 1)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Total Pit Depth ({lenUnit})
                        </span>
                        <input
                          type="number"
                          min={5}
                          value={pitDepthDisplay}
                          onChange={(e) => setPitDepthDisplay(Number(e.target.value) || 10)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Highwall Face Angle (°)
                        </span>
                        <input
                          type="number"
                          min={20}
                          max={88}
                          value={faceAngleDeg}
                          onChange={(e) => setFaceAngleDeg(Number(e.target.value) || 65)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Bench Height ({lenUnit})
                        </span>
                        <input
                          type="number"
                          min={2}
                          value={benchHeightDisplay}
                          onChange={(e) => setBenchHeightDisplay(Number(e.target.value) || 10)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Safety Berm Width ({lenUnit})
                        </span>
                        <input
                          type="number"
                          min={0}
                          value={benchWidthDisplay}
                          onChange={(e) => setBenchWidthDisplay(Number(e.target.value) || 0)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Spoil Swell Factor (%)
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={60}
                          value={swellFactorPct}
                          onChange={(e) => setSwellFactorPct(Number(e.target.value) || 0)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Spoil Angle of Repose (°)
                        </span>
                        <input
                          type="number"
                          min={20}
                          max={45}
                          value={spoilReposeDeg}
                          onChange={(e) => setSpoilReposeDeg(Number(e.target.value) || 37)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Target Seam Thickness ({lenUnit})
                        </span>
                        <input
                          type="number"
                          step="0.2"
                          min={0.5}
                          value={pitSeamThkDisplay}
                          onChange={(e) => setPitSeamThkDisplay(Number(e.target.value) || 1)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">Seam SG</span>
                        <input
                          type="number"
                          step="0.02"
                          value={pitSeamSG}
                          onChange={(e) => setPitSeamSG(Number(e.target.value) || 1.35)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Mining Recovery (%)
                        </span>
                        <input
                          type="number"
                          min={10}
                          max={100}
                          value={pitRecoveryPct}
                          onChange={(e) => setPitRecoveryPct(Number(e.target.value) || 85)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                    </div>
                  </div>

                  {/* Live Pit Outputs */}
                  <div className="lg:col-span-6 space-y-3">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50 dark:bg-slate-900/60">
                        <div className="text-[11px] text-slate-500">Overall Pit Slope</div>
                        <div className="text-xl font-mono font-bold tabular-nums text-sky-600 dark:text-sky-400">
                          {surfacePitResult.overallSlopeDeg.toFixed(1)}°
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">
                          {surfacePitResult.benchCount} benches · Setback{' '}
                          {(surfacePitResult.horizontalSetbackM * lenFactor).toFixed(1)} {lenUnit}
                        </div>
                      </div>
                      <div className="rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50 dark:bg-slate-900/60">
                        <div className="text-[11px] text-slate-500">Bank Overburden</div>
                        <div className="text-xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                          {Math.round(
                            isImp
                              ? surfacePitResult.bankOverburdenBcy
                              : surfacePitResult.bankOverburdenCbm
                          ).toLocaleString()}{' '}
                          <span className="text-xs font-normal text-slate-400">{volUnit}</span>
                        </div>
                        <div className="text-[11px] font-mono text-amber-600 dark:text-amber-400">
                          Loose Spoil (+{swellFactorPct}%):{' '}
                          {Math.round(
                            isImp ? surfacePitResult.looseSpoilLcy : surfacePitResult.looseSpoilCbm
                          ).toLocaleString()}{' '}
                          {looseVolUnit}
                        </div>
                      </div>
                      <div className="rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50 dark:bg-slate-900/60">
                        <div className="text-[11px] text-slate-500">Recoverable Pit Tonnage</div>
                        <div className="text-xl font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                          {Math.round(
                            isImp
                              ? surfacePitResult.pitOreShortTons
                              : surfacePitResult.pitOreMetricTonnes
                          ).toLocaleString()}{' '}
                          <span className="text-xs font-normal text-slate-400">{tonUnit}</span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">
                          Pit Floor Area:{' '}
                          {(isImp
                            ? surfacePitResult.bottomAreaSqM * SQM_TO_ACRES
                            : surfacePitResult.bottomAreaSqM / 10000
                          ).toFixed(2)}{' '}
                          {areaUnit}
                        </div>
                      </div>
                      <div className="rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50 dark:bg-slate-900/60">
                        <div className="text-[11px] text-slate-500">Pit Stripping Ratio</div>
                        <div className="text-xl font-mono font-bold tabular-nums text-amber-600 dark:text-amber-400">
                          {(isImp
                            ? surfacePitResult.stripRatioImp
                            : surfacePitResult.stripRatioMet
                          ).toFixed(2)}{' '}
                          <span className="text-xs font-normal text-slate-400">{srUnit}</span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">
                          Est. Spoil Height:{' '}
                          {(surfacePitResult.estimatedSpoilHeightM * lenFactor).toFixed(1)} {lenUnit}
                        </div>
                      </div>
                    </div>

                    {/* Schematic Bench & Highwall Profile SVG */}
                    <div className="rounded border border-slate-200 dark:border-slate-800 bg-[#0f172a] p-3">
                      <div className="text-[11px] font-mono text-slate-400 mb-1.5">
                        Bench &amp; Highwall Cross-Section Profile (Face {faceAngleDeg}° · Overall{' '}
                        {surfacePitResult.overallSlopeDeg.toFixed(1)}°)
                      </div>
                      <svg viewBox="0 0 420 130" className="w-full h-32">
                        {/* Ground surface */}
                        <line x1="15" y1="24" x2="70" y2="24" stroke="#10b981" strokeWidth="2.5" />
                        <line x1="350" y1="24" x2="405" y2="24" stroke="#10b981" strokeWidth="2.5" />
                        {/* Stepped Benches */}
                        {(() => {
                          const steps = Math.min(6, surfacePitResult.benchCount);
                          const leftPts: string[] = ['70,24'];
                          const rightPts: string[] = ['350,24'];
                          const totalDrop = 78;
                          const totalRun = 75;
                          for (let i = 0; i < steps; i++) {
                            const yNext = 24 + ((i + 1) / steps) * totalDrop;
                            const xL = 70 + ((i + 0.65) / steps) * totalRun;
                            const xLBerm = 70 + ((i + 1) / steps) * totalRun;
                            leftPts.push(`${xL.toFixed(1)},${yNext.toFixed(1)}`);
                            if (i < steps - 1) leftPts.push(`${xLBerm.toFixed(1)},${yNext.toFixed(1)}`);

                            const xR = 350 - ((i + 0.65) / steps) * totalRun;
                            const xRBerm = 350 - ((i + 1) / steps) * totalRun;
                            rightPts.push(`${xR.toFixed(1)},${yNext.toFixed(1)}`);
                            if (i < steps - 1) rightPts.push(`${xRBerm.toFixed(1)},${yNext.toFixed(1)}`);
                          }
                          const pitPoly = [...leftPts, ...rightPts.reverse()].join(' ');
                          return (
                            <>
                              <polygon points={pitPoly} fill="rgba(56, 189, 248, 0.14)" stroke="#38bdf8" strokeWidth="1.8" />
                              {/* Seam along pit floor */}
                              <rect x="140" y="102" width="140" height="12" fill="#f59e0b" fillOpacity="0.85" />
                              <text x="210" y="111" textAnchor="middle" fill="#0f172a" fontSize="8.5" fontWeight="700" fontFamily="monospace">
                                TARGET SEAM ({pitSeamThkDisplay} {lenUnit})
                              </text>
                            </>
                          );
                        })()}
                        {/* Overall slope reference line */}
                        <line x1="70" y1="24" x2="145" y2="102" stroke="#facc15" strokeWidth="1.2" strokeDasharray="4 3" />
                        <text x="210" y="64" textAnchor="middle" fill="#cbd5e1" fontSize="9.5" fontFamily="monospace">
                          Depth: {pitDepthDisplay} {lenUnit} · {surfacePitResult.benchCount} Benches
                        </text>
                      </svg>
                    </div>
                  </div>
                </div>
              )}

              {/* 5B. Underground Room-and-Pillar & Mark-Bieniawski Stability */}
              {planSubTab === 'underground' && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-6 rounded border border-slate-200 dark:border-slate-800 p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-semibold text-slate-900 dark:text-slate-100">
                        Room-and-Pillar Geometry (Mark-Bieniawski)
                      </h3>
                      {cropOptions.length > 0 && (
                        <select
                          defaultValue=""
                          onChange={(e) => {
                            if (e.target.value) handleLoadAreaFromPolygon(e.target.value, 'ug');
                          }}
                          className="px-2 py-1 text-[11px] rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 max-w-[180px]"
                        >
                          <option value="">Pull Panel Area...</option>
                          {cropOptions.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2.5 font-mono">
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Overburden Cover Depth ({lenUnit})
                        </span>
                        <input
                          type="number"
                          min={20}
                          value={ugDepthDisplay}
                          onChange={(e) => setUgDepthDisplay(Number(e.target.value) || 100)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Mining Height ({lenUnit})
                        </span>
                        <input
                          type="number"
                          step="0.2"
                          min={1}
                          value={ugHeightDisplay}
                          onChange={(e) => setUgHeightDisplay(Number(e.target.value) || 4)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Entry / Crosscut Width ({lenUnit})
                        </span>
                        <input
                          type="number"
                          step="1"
                          min={4}
                          value={ugEntryDisplay}
                          onChange={(e) => setUgEntryDisplay(Number(e.target.value) || 18)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          In-Situ Coal Strength S1 (psi)
                        </span>
                        <input
                          type="number"
                          step="50"
                          min={300}
                          value={ugStrengthPsi}
                          onChange={(e) => setUgStrengthPsi(Number(e.target.value) || 900)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Entry Centers X ({lenUnit})
                        </span>
                        <input
                          type="number"
                          step="2"
                          value={ugCenterXDisplay}
                          onChange={(e) => setUgCenterXDisplay(Number(e.target.value) || 60)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Crosscut Centers Y ({lenUnit})
                        </span>
                        <input
                          type="number"
                          step="2"
                          value={ugCenterYDisplay}
                          onChange={(e) => setUgCenterYDisplay(Number(e.target.value) || 70)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">
                          Panel Area (acres)
                        </span>
                        <input
                          type="number"
                          min={1}
                          value={ugPanelAcres}
                          onChange={(e) => setUgPanelAcres(Number(e.target.value) || 50)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500 dark:text-slate-400">Seam SG</span>
                        <input
                          type="number"
                          step="0.02"
                          value={ugSeamSG}
                          onChange={(e) => setUgSeamSG(Number(e.target.value) || 1.34)}
                          className="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                    </div>
                  </div>

                  <div className="lg:col-span-6 grid grid-cols-2 gap-2.5 content-start">
                    <div className="rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50 dark:bg-slate-900/60">
                      <div className="text-[11px] text-slate-500">Pillar Safety Factor (SF)</div>
                      <div
                        className={`text-2xl font-mono font-bold tabular-nums mt-0.5 ${
                          undergroundResult.stabilityRating === 'Stable'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : undergroundResult.stabilityRating === 'Marginal'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {undergroundResult.safetyFactor.toFixed(2)}
                      </div>
                      <div className="text-[11px] font-medium mt-0.5">
                        Rating: {undergroundResult.stabilityRating} (Target ≥ 1.50)
                      </div>
                    </div>
                    <div className="rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50 dark:bg-slate-900/60">
                      <div className="text-[11px] text-slate-500">Area Extraction Ratio</div>
                      <div className="text-2xl font-mono font-bold tabular-nums text-sky-600 dark:text-sky-400 mt-0.5">
                        {undergroundResult.extractionRatioPct.toFixed(1)}%
                      </div>
                      <div className="text-[11px] font-mono text-slate-500">
                        Solid Pillar: {(undergroundResult.solidPillarWidthM * lenFactor).toFixed(1)} ×{' '}
                        {(undergroundResult.solidPillarLengthM * lenFactor).toFixed(1)} {lenUnit}
                      </div>
                    </div>
                    <div className="rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50 dark:bg-slate-900/60">
                      <div className="text-[11px] text-slate-500">Tributary Stress vs. Strength</div>
                      <div className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                        {Math.round(undergroundResult.tributaryStressPsi).toLocaleString()} /{' '}
                        {Math.round(undergroundResult.pillarStrengthPsi).toLocaleString()} psi
                      </div>
                      <div className="text-[11px] font-mono text-slate-500">
                        Width-to-Height Ratio (Wp/H): {undergroundResult.widthToHeightRatio.toFixed(2)}
                      </div>
                    </div>
                    <div className="rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50 dark:bg-slate-900/60">
                      <div className="text-[11px] text-slate-500">Recoverable Panel Tonnage</div>
                      <div className="text-xl font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
                        {Math.round(
                          isImp
                            ? undergroundResult.recoverableShortTons
                            : undergroundResult.recoverableMetricTonnes
                        ).toLocaleString()}{' '}
                        <span className="text-xs font-normal text-slate-400">{tonUnit}</span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-500">
                        Across {ugPanelAcres} acres panel
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* 5C. Production Timing Schedule & Haul Cycle */}
              {planSubTab === 'timing' && (
                <div className="space-y-4">
                  {/* Fleet Calendar & Quality Spec Row */}
                  <div className="grid grid-cols-2 md:grid-cols-6 gap-2.5 rounded border border-slate-200 dark:border-slate-800 p-3 bg-slate-50/70 dark:bg-slate-900/40 font-mono">
                    <label className="space-y-1">
                      <span className="font-sans text-slate-500">Fleet Strip (BCY/hr)</span>
                      <input
                        type="number"
                        value={fleetRateBcyPerHr}
                        onChange={(e) => setFleetRateBcyPerHr(Number(e.target.value) || 500)}
                        className="w-full px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-sans text-slate-500">Ore Cap (st/hr)</span>
                      <input
                        type="number"
                        value={oreCapTonsPerHr}
                        onChange={(e) => setOreCapTonsPerHr(Number(e.target.value) || 100)}
                        className="w-full px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-sans text-slate-500">Shifts × Hrs/Day</span>
                      <div className="flex gap-1">
                        <input
                          type="number"
                          min={1}
                          max={3}
                          value={shiftsPerDay}
                          onChange={(e) => setShiftsPerDay(Number(e.target.value) || 1)}
                          className="w-1/2 px-1.5 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                        <input
                          type="number"
                          min={4}
                          max={12}
                          value={hoursPerShift}
                          onChange={(e) => setHoursPerShift(Number(e.target.value) || 8)}
                          className="w-1/2 px-1.5 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </div>
                    </label>
                    <label className="space-y-1">
                      <span className="font-sans text-slate-500">Days/Mo · Avail %</span>
                      <div className="flex gap-1">
                        <input
                          type="number"
                          min={5}
                          max={31}
                          value={operatingDaysPerMonth}
                          onChange={(e) => setOperatingDaysPerMonth(Number(e.target.value) || 20)}
                          className="w-1/2 px-1.5 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                        <input
                          type="number"
                          min={30}
                          max={100}
                          value={availabilityPct}
                          onChange={(e) => setAvailabilityPct(Number(e.target.value) || 85)}
                          className="w-1/2 px-1.5 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </div>
                    </label>
                    <label className="space-y-1">
                      <span className="font-sans text-slate-500">Max Ash Spec (%)</span>
                      <input
                        type="number"
                        step="0.2"
                        value={maxAshSpec}
                        onChange={(e) => setMaxAshSpec(Number(e.target.value) || 10)}
                        className="w-full px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-sans text-slate-500">Max Sulfur Spec (%)</span>
                      <input
                        type="number"
                        step="0.1"
                        value={maxSulfurSpec}
                        onChange={(e) => setMaxSulfurSpec(Number(e.target.value) || 1.5)}
                        className="w-full px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                      />
                    </label>
                  </div>

                  {/* Editable Pit / Seam Sequence Table */}
                  <div className="rounded border border-slate-200 dark:border-slate-800 overflow-x-auto">
                    <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        Mine Sequence Schedule ({timingResult.totalMonths.toFixed(1)} months /{' '}
                        {timingResult.totalYears.toFixed(2)} yrs ·{' '}
                        {Math.round(timingResult.effectiveMonthlyHours)} eff. hrs/mo)
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setTimingBlocks((prev) => [
                            ...prev,
                            {
                              id: `blk-${Date.now()}`,
                              name: `Phase ${prev.length + 1}`,
                              overburdenBcy: 2000000,
                              cleanShortTons: 250000,
                              difficultyFactor: 1.0,
                              ashPct: 9.0,
                              sulfurPct: 1.1,
                            },
                          ])
                        }
                        className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Add Phase</span>
                      </button>
                    </div>
                    <table className="w-full text-left border-collapse font-mono tabular-nums text-[11px]">
                      <thead className="bg-slate-50/70 dark:bg-slate-900/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                        <tr>
                          <th className="py-1.5 px-2 font-sans">Block / Seam</th>
                          <th className="py-1.5 px-2">OB (BCY)</th>
                          <th className="py-1.5 px-2">Clean (st)</th>
                          <th className="py-1.5 px-2">Diff.</th>
                          <th className="py-1.5 px-2">Duration</th>
                          <th className="py-1.5 px-2">SR</th>
                          <th className="py-1.5 px-2">Ash / S Check</th>
                          <th className="py-1.5 px-2 w-8"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {timingBlocks.map((blk, idx) => {
                          const row = timingResult.rows[idx];
                          const ashExceed = blk.ashPct !== undefined && blk.ashPct > maxAshSpec;
                          const sulfExceed = blk.sulfurPct !== undefined && blk.sulfurPct > maxSulfurSpec;
                          return (
                            <tr key={blk.id}>
                              <td className="py-1 px-2 font-sans">
                                <input
                                  type="text"
                                  value={blk.name}
                                  onChange={(e) =>
                                    setTimingBlocks((prev) =>
                                      prev.map((b, i) => (i === idx ? { ...b, name: e.target.value } : b))
                                    )
                                  }
                                  className="w-40 px-1.5 py-0.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-medium"
                                />
                              </td>
                              <td className="py-1 px-2">
                                <input
                                  type="number"
                                  value={blk.overburdenBcy}
                                  onChange={(e) =>
                                    setTimingBlocks((prev) =>
                                      prev.map((b, i) =>
                                        i === idx ? { ...b, overburdenBcy: Number(e.target.value) || 0 } : b
                                      )
                                    )
                                  }
                                  className="w-24 px-1.5 py-0.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                                />
                              </td>
                              <td className="py-1 px-2">
                                <input
                                  type="number"
                                  value={blk.cleanShortTons}
                                  onChange={(e) =>
                                    setTimingBlocks((prev) =>
                                      prev.map((b, i) =>
                                        i === idx ? { ...b, cleanShortTons: Number(e.target.value) || 0 } : b
                                      )
                                    )
                                  }
                                  className="w-24 px-1.5 py-0.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                                />
                              </td>
                              <td className="py-1 px-2">
                                <input
                                  type="number"
                                  step="0.05"
                                  min="0.5"
                                  max="2.5"
                                  value={blk.difficultyFactor}
                                  onChange={(e) =>
                                    setTimingBlocks((prev) =>
                                      prev.map((b, i) =>
                                        i === idx
                                          ? { ...b, difficultyFactor: Number(e.target.value) || 1 }
                                          : b
                                      )
                                    )
                                  }
                                  className="w-14 px-1 py-0.5 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                                />
                              </td>
                              <td className="py-1 px-2 font-semibold text-sky-600 dark:text-sky-400">
                                {row ? `${row.durationMonths.toFixed(1)} mo` : '—'}
                              </td>
                              <td className="py-1 px-2">
                                {row ? row.stripRatioBcyPerTon.toFixed(2) : '—'}
                              </td>
                              <td className="py-1 px-2">
                                <span
                                  className={
                                    ashExceed || sulfExceed
                                      ? 'text-rose-600 dark:text-rose-400 font-semibold'
                                      : 'text-emerald-600 dark:text-emerald-400'
                                  }
                                >
                                  {blk.ashPct !== undefined ? `${blk.ashPct.toFixed(1)}%` : '—'} /{' '}
                                  {blk.sulfurPct !== undefined ? `${blk.sulfurPct.toFixed(2)}%` : '—'}
                                  {ashExceed || sulfExceed ? ' (Blend req.)' : ' OK'}
                                </span>
                              </td>
                              <td className="py-1 px-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setTimingBlocks((prev) => prev.filter((_, i) => i !== idx))
                                  }
                                  className="text-slate-400 hover:text-rose-500"
                                  title="Remove phase"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Visual Gantt Production Timeline */}
                  {timingResult.rows.length > 0 && timingResult.totalMonths > 0 && (
                    <div className="rounded border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Production Gantt Timeline (Months 0 → {timingResult.totalMonths.toFixed(1)})
                      </div>
                      <div className="space-y-1.5">
                        {timingResult.rows.map((r, i) => {
                          const leftPct = (r.startMonth / timingResult.totalMonths) * 100;
                          const widthPct = Math.max(
                            3,
                            (r.durationMonths / timingResult.totalMonths) * 100
                          );
                          const colors = ['bg-emerald-600', 'bg-sky-600', 'bg-amber-600', 'bg-purple-600', 'bg-teal-600'];
                          return (
                            <div key={r.id} className="grid grid-cols-12 items-center gap-2 text-[11px]">
                              <div className="col-span-3 truncate font-medium">{r.name}</div>
                              <div className="col-span-9 h-5 rounded bg-slate-100 dark:bg-slate-900 relative overflow-hidden">
                                <div
                                  className={`absolute top-0.5 bottom-0.5 rounded ${colors[i % colors.length]} text-white text-[10px] font-mono px-1.5 flex items-center truncate`}
                                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                                >
                                  M{r.startMonth.toFixed(1)}–M{r.endMonth.toFixed(1)} ({Math.round(r.monthlyTons).toLocaleString()} st/mo)
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Haul Truck Cycle & Fleet Sizing */}
                  <div className="rounded border border-slate-200 dark:border-slate-800 p-3.5 space-y-3">
                    <h3 className="font-semibold text-slate-900 dark:text-slate-100">
                      Haul Truck Cycle &amp; Fleet Sizing Analysis
                    </h3>
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-2 font-mono">
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500">1-Way Haul ({lenUnit})</span>
                        <input
                          type="number"
                          value={haulDistDisplay}
                          onChange={(e) => setHaulDistDisplay(Number(e.target.value) || 500)}
                          className="w-full px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500">Grade % / Roll %</span>
                        <div className="flex gap-1">
                          <input
                            type="number"
                            step="0.5"
                            value={haulGradePct}
                            onChange={(e) => setHaulGradePct(Number(e.target.value) || 0)}
                            className="w-1/2 px-1.5 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                          />
                          <input
                            type="number"
                            step="0.5"
                            value={haulRollingPct}
                            onChange={(e) => setHaulRollingPct(Number(e.target.value) || 2)}
                            className="w-1/2 px-1.5 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                          />
                        </div>
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500">Payload (st) / Target (st/hr)</span>
                        <div className="flex gap-1">
                          <input
                            type="number"
                            value={truckPayloadTons}
                            onChange={(e) => setTruckPayloadTons(Number(e.target.value) || 50)}
                            className="w-1/2 px-1.5 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                          />
                          <input
                            type="number"
                            value={targetTonsHr}
                            onChange={(e) => setTargetTonsHr(Number(e.target.value) || 400)}
                            className="w-1/2 px-1.5 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                          />
                        </div>
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500">Load / Dump (min)</span>
                        <div className="flex gap-1">
                          <input
                            type="number"
                            step="0.5"
                            value={loadTimeMin}
                            onChange={(e) => setLoadTimeMin(Number(e.target.value) || 2)}
                            className="w-1/2 px-1.5 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                          />
                          <input
                            type="number"
                            step="0.5"
                            value={spotDumpMin}
                            onChange={(e) => setSpotDumpMin(Number(e.target.value) || 1.5)}
                            className="w-1/2 px-1.5 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                          />
                        </div>
                      </label>
                      <label className="space-y-1">
                        <span className="font-sans text-slate-500">Truck Cost ($/hr)</span>
                        <input
                          type="number"
                          value={costPerTruckHr}
                          onChange={(e) => setCostPerTruckHr(Number(e.target.value) || 180)}
                          className="w-full px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                        />
                      </label>
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 font-mono tabular-nums text-[11.5px]">
                      <div className="px-2.5 py-2 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                        <div className="font-sans text-[10.5px] text-slate-500">Total Cycle Time</div>
                        <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                          {haulResult.totalCycleMin.toFixed(1)} min
                        </div>
                      </div>
                      <div className="px-2.5 py-2 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                        <div className="font-sans text-[10.5px] text-slate-500">Truck Productivity</div>
                        <div className="text-sm font-bold text-sky-600 dark:text-sky-400">
                          {Math.round(haulResult.tonsPerHourPerTruck).toLocaleString()} st/hr ({haulResult.tripsPerHourPerTruck.toFixed(1)} trips)
                        </div>
                      </div>
                      <div className="px-2.5 py-2 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                        <div className="font-sans text-[10.5px] text-slate-500">Required Fleet Size</div>
                        <div className="text-sm font-bold text-amber-600 dark:text-amber-400">
                          {haulResult.trucksRequired} Trucks
                        </div>
                      </div>
                      <div className="px-2.5 py-2 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                        <div className="font-sans text-[10.5px] text-slate-500">Estimated Haul Cost</div>
                        <div className="text-sm font-bold text-emerald-600 dark:text-emerald-400">
                          ${haulResult.estimatedCostPerTonUsd.toFixed(2)} / st
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#182130] flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
          <span>
            Geology &amp; quality grids are added as native GIS layers — supporting 2D shaders, 3D terrain drape, contours, cropping, and GeoTIFF export.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
