/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PanelLeftOpen, PanelRightOpen } from 'lucide-react';
import type {
  AppSettings,
  BBox,
  Bookmark,
  CRSDefinition,
  GeoFeature,
  GISLayer,
  LonLat,
  MapTool,
  ProfilePoint,
  ProfileSample,
  ViewportMode,
  WebProjectManifest,
} from './gis/types';
import {
  DEFAULT_MAP_CENTER,
  DEFAULT_MAP_ZOOM,
  DEFAULT_SETTINGS,
} from './gis/sampleProject';
import { formatCoordinate, zoomToScaleDenominator } from './gis/crs';
import {
  computeElevationProfileLive,
  sampleSyntheticElevationM,
  sampleUSGS1mElevationAtPoint,
} from './gis/elevation';
import {
  areaAttributeForUnits,
  clipFeaturesToBBox,
  computeFeaturesBBox,
  dissolveFeatures,
  distanceAttributeForUnits,
  elevationAttributeForUnits,
  mergeFeatures,
  polygonAreaSqM,
  polylineLengthM,
  simplifyFeature,
  splitLineFeatureAtPoint,
} from './gis/geoprocessing';
import {
  buildWebProjectManifest,
  layerToCSVWKT,
  layerToGeoJSON,
  parseImportedKMZFile,
  parseImportedVectorFile,
  triggerBrowserDownload,
} from './gis/formats';
import {
  exportLayersToGeoPackageBlob,
  exportMergedLayersToCSVWKT,
  exportMergedLayersToGeoJSON,
  exportMergedLayersToKML,
  exportMergedLayersToKMZBlob,
} from './gis/geopackage';
import { MenuBar, type MenuGroupSpec } from './components/MenuBar';
import { Toolbar } from './components/Toolbar';
import { LayerPanel, type LayerExportFormat } from './components/LayerPanel';
import { InspectorPanel, type InspectorTab } from './components/InspectorPanel';
import { AttributeTableDock } from './components/AttributeTableDock';
import { MapCanvas2D } from './components/MapCanvas2D';
import { TerrainViewport3D } from './components/TerrainViewport3D';
import { ContourModal } from './components/ContourModal';
import { OnlineLayersModal } from './components/OnlineLayersModal';
import { PrintComposerModal } from './components/PrintComposerModal';
import { ExportDialogModal, type ExportFormatId } from './components/ExportDialogModal';
import { SettingsModal } from './components/SettingsModal';
import { WebViewerModal } from './components/WebViewerModal';
import { LayerPropertiesModal } from './components/LayerPropertiesModal';
import { TerrainProfileModal } from './components/TerrainProfileModal';
import { FeatureIdentifyPopup } from './components/FeatureIdentifyPopup';
import { TerrainCompareModal, type CompareSessionEntry } from './components/TerrainCompareModal';
import {
  RasterCalculatorModal,
  type RasterCalcSessionState,
} from './components/RasterCalculatorModal';
import {
  createDEMLayerFromGrid,
  elevationGridToASCIIGrid,
  elevationGridToGeoTIFFBlob,
  parseDEMFile,
  sampleElevationGridAt,
} from './gis/demCompare';
import {
  importMBTilesFile,
  releaseAllLocalMBTilesArchives,
  releaseLocalMBTilesArchive,
} from './gis/mbtilesStore';
import {
  applyWorldFileToImageLayer,
  loadGeoreferencedImageLayer,
} from './gis/worldFile';
import { exportLayersToDXFAsync } from './gis/dxfExporter';
import { TiffImportModal } from './components/TiffImportModal';
import { inspectTiffFile, type TiffInspectionResult } from './gis/tiffImporter';
import {
  VectorElevationGridModal,
  type VectorGridSessionState,
} from './components/VectorElevationGridModal';
import {
  CropRasterModal,
  type CropRasterSessionState,
} from './components/CropRasterModal';
import {
  MiningGeologyModal,
  type MiningModalSessionState,
  type MiningTabId,
} from './components/MiningGeologyModal';
import { BufferModal, type BufferApplyResult } from './components/BufferModal';
import { HelpManualModal } from './components/HelpManualModal';
import type { DrillholeDataset } from './gis/miningGeology';

const SETTINGS_STORAGE_KEY = 'topopress-gis-settings-v1';

function loadSavedSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      toolbars: { ...DEFAULT_SETTINGS.toolbars, ...(parsed.toolbars ?? {}) },
      docks: { ...DEFAULT_SETTINGS.docks, ...(parsed.docks ?? {}) },
      shortcuts:
        Array.isArray(parsed.shortcuts) && parsed.shortcuts.length > 0
          ? parsed.shortcuts
          : DEFAULT_SETTINGS.shortcuts,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export default function App() {
  const [projectName, setProjectName] = useState('Untitled Project');
  const [projectHasCustomName, setProjectHasCustomName] = useState(false);
  const [showSaveProjectModal, setShowSaveProjectModal] = useState(false);
  const [saveProjectNameDraft, setSaveProjectNameDraft] = useState('');
  const [settings, setSettings] = useState<AppSettings>(loadSavedSettings);
  const [customCrsList, setCustomCrsList] = useState<CRSDefinition[]>([]);

  // Layer stack + Undo/Redo history (starts clean with no preloaded datasets)
  const [layers, setLayers] = useState<GISLayer[]>([]);
  const [undoStack, setUndoStack] = useState<GISLayer[][]>([]);
  const [redoStack, setRedoStack] = useState<GISLayer[][]>([]);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);

  const [activeLayerId, setActiveLayerId] = useState<string | null>(null);
  const [selectedLayerIds, setSelectedLayerIds] = useState<Set<string>>(new Set());
  const [attributeLayerId, setAttributeLayerId] = useState<string | null>(null);
  const [selectedFeatureIds, setSelectedFeatureIds] = useState<Set<string>>(new Set());

  // Viewport & 3D state
  const [center, setCenter] = useState<LonLat>(DEFAULT_MAP_CENTER);
  const [zoom, setZoom] = useState<number>(DEFAULT_MAP_ZOOM);
  const [viewportMode, setViewportMode] = useState<ViewportMode>('2d');
  const [verticalExaggeration, setVerticalExaggeration] = useState<number>(1.0);
  const [activeTool, setActiveTool] = useState<MapTool>('pan');
  const [activeBookmark, setActiveBookmark] = useState<Bookmark | null>(null);

  // Cursor & Terrain Analysis state
  const [cursorCoord, setCursorCoord] = useState<LonLat>(DEFAULT_MAP_CENTER);
  const [cursorElevM, setCursorElevM] = useState<number | null>(null);
  const [profileLine, setProfileLine] = useState<[LonLat, LonLat] | null>(null);
  const [profileSamples, setProfileSamples] = useState<ProfileSample[]>([]);
  const [profilePoints, setProfilePoints] = useState<ProfilePoint[]>([]);
  const [hoveredProfilePoint, setHoveredProfilePoint] = useState<ProfileSample | null>(null);
  const [profileSourceLabel, setProfileSourceLabel] = useState<string>('USGS 3DEP 1m DEM');
  const [profileLoading, setProfileLoading] = useState(false);
  const [showProfileWindow, setShowProfileWindow] = useState(false);
  const [contourDrawnBBox, setContourDrawnBBox] = useState<BBox | null>(null);
  const [failedTilesCount, setFailedTilesCount] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [inspectorTabRequest, setInspectorTabRequest] = useState<{
    tab: InspectorTab;
    nonce: number;
  } | null>(null);
  const [showIdentifyPopup, setShowIdentifyPopup] = useState(false);

  // Modals
  const [propertiesLayerId, setPropertiesLayerId] = useState<string | null>(null);
  const [showContourModal, setShowContourModal] = useState(false);
  const [contourSourceLayerId, setContourSourceLayerId] = useState<string | null>(null);
  const [showTerrainCompareModal, setShowTerrainCompareModal] = useState(false);
  const [compareSessionEntries, setCompareSessionEntries] = useState<CompareSessionEntry[]>([]);
  const [showRasterCalcModal, setShowRasterCalcModal] = useState(false);
  const [rasterCalcSession, setRasterCalcSession] = useState<RasterCalcSessionState | null>(null);
  const [showVectorGridModal, setShowVectorGridModal] = useState(false);
  const [vectorGridInitialIds, setVectorGridInitialIds] = useState<string[] | null>(null);
  const [vectorGridSession, setVectorGridSession] = useState<VectorGridSessionState | null>(null);
  const [showCropRasterModal, setShowCropRasterModal] = useState(false);
  const [cropRasterInitialLayerId, setCropRasterInitialLayerId] = useState<string | null>(null);
  const [cropRasterSession, setCropRasterSession] = useState<CropRasterSessionState | null>(null);
  const [miningDataset, setMiningDataset] = useState<DrillholeDataset | null>(null);
  const [showMiningModal, setShowMiningModal] = useState(false);
  const [miningInitialTab, setMiningInitialTab] = useState<MiningTabId>('drillholes');
  const [miningSession, setMiningSession] = useState<MiningModalSessionState | null>(null);
  const [showBufferModal, setShowBufferModal] = useState(false);
  const [cropDrawReturnTo, setCropDrawReturnTo] = useState<
    'compare' | 'contour' | 'export' | 'raster-calc' | 'vector-grid' | 'crop-raster' | 'mining-geology' | null
  >(null);
  const [exportReturnFormat, setExportReturnFormat] = useState<ExportFormatId>('jpg-jgw');
  const [pendingCropMaskId, setPendingCropMaskId] = useState<string | null>(null);
  const [showOnlineModal, setShowOnlineModal] = useState(false);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [exportModalTab, setExportModalTab] = useState<'formats' | 'web' | null>(null);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [webViewerManifest, setWebViewerManifest] = useState<WebProjectManifest | null>(null);
  const [helpManualChapter, setHelpManualChapter] = useState<string | null>(null);
  const [showAboutModal, setShowAboutModal] = useState(false);
  const [tiffImportQueue, setTiffImportQueue] = useState<TiffInspectionResult[]>([]);
  const [tiffQueueIndex, setTiffQueueIndex] = useState(0);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const canvasExportRef = useRef<HTMLCanvasElement | null>(null);
  const profileAbortRef = useRef<AbortController | null>(null);
  const pendingWorldFilesRef = useRef<Map<string, { text: string; fileName: string }>>(new Map());
  const pendingPrjFilesRef = useRef<Map<string, string>>(new Map());
  const [isWorkspaceFileDrag, setIsWorkspaceFileDrag] = useState(false);
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | null>(null);

  const startPanelResize = useCallback(
    (side: 'left' | 'right', e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startWidth =
        side === 'left'
          ? settings.docks.leftLayersWidth
          : settings.docks.rightInspectorWidth;
      setResizingSide(side);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const onMove = (ev: MouseEvent) => {
        const delta = ev.clientX - startX;
        if (side === 'left') {
          const nextW = Math.max(190, Math.min(480, Math.round(startWidth + delta)));
          setSettings((s) => ({
            ...s,
            docks: { ...s.docks, leftLayersWidth: nextW },
          }));
        } else {
          const nextW = Math.max(220, Math.min(520, Math.round(startWidth - delta)));
          setSettings((s) => ({
            ...s,
            docks: { ...s.docks, rightInspectorWidth: nextW },
          }));
        }
      };

      const onUp = () => {
        setResizingSide(null);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [settings.docks.leftLayersWidth, settings.docks.rightInspectorWidth]
  );

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 4000);
  }, []);

  // Persist theme & settings to localStorage and sync <html>.dark class
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // Ignore storage quota errors
    }
  }, [settings]);

  // History-aware layer mutation helper
  const commitLayers = useCallback((updater: (prev: GISLayer[]) => GISLayer[]) => {
    setLayers((prev) => {
      const next = updater(prev);
      setUndoStack((u) => [...u.slice(-24), prev]);
      setRedoStack([]);
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((u) => {
      if (u.length === 0) return u;
      const previous = u[u.length - 1];
      setLayers((curr) => {
        setRedoStack((r) => [...r, curr]);
        return previous;
      });
      notify('Undid last edit');
      return u.slice(0, -1);
    });
  }, [notify]);

  const handleRedo = useCallback(() => {
    setRedoStack((r) => {
      if (r.length === 0) return r;
      const next = r[r.length - 1];
      setLayers((curr) => {
        setUndoStack((u) => [...u, curr]);
        return next;
      });
      notify('Redid edit');
      return r.slice(0, -1);
    });
  }, [notify]);

  // Compute approximate active view BBox for contour generator & export
  const currentViewBBox: BBox = useMemo(() => {
    const spanLon = 0.08 * Math.pow(2, 13.4 - zoom);
    const spanLat = spanLon * 0.62;
    return {
      minLon: center[0] - spanLon / 2,
      maxLon: center[0] + spanLon / 2,
      minLat: center[1] - spanLat / 2,
      maxLat: center[1] + spanLat / 2,
    };
  }, [center, zoom]);

  const activeLayer = useMemo(
    () => layers.find((l) => l.id === activeLayerId) ?? null,
    [layers, activeLayerId]
  );

  const attributeLayer = useMemo(
    () => layers.find((l) => l.id === (attributeLayerId ?? activeLayerId) && l.kind === 'vector') ?? null,
    [layers, attributeLayerId, activeLayerId]
  );

  const selectedFeatureInfo = useMemo(() => {
    if (selectedFeatureIds.size === 0) return null;
    const firstId = Array.from(selectedFeatureIds)[0];
    for (const l of layers) {
      const f = l.features?.find((feat) => feat.id === firstId);
      if (f) return { layer: l, feature: f };
    }
    return null;
  }, [layers, selectedFeatureIds]);

  // Layer operations
  const handleToggleVisibility = (id: string) => {
    setLayers((prev) => prev.map((l) => (l.id === id ? { ...l, visible: !l.visible } : l)));
  };

  const handleUpdateLayer = (id: string, patch: Partial<GISLayer>) => {
    setLayers((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const handleReorderLayers = (fromIndex: number, toIndex: number) => {
    commitLayers((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(fromIndex, 1);
      copy.splice(toIndex, 0, moved);
      return copy;
    });
  };

  // Layer multi-selection (Click = single, Ctrl/Cmd+Click = toggle, Shift+Click = range)
  const handleSelectLayer = useCallback(
    (id: string, modifiers?: { ctrlOrMeta?: boolean; shift?: boolean }) => {
      if (modifiers?.ctrlOrMeta) {
        setSelectedLayerIds((prev) => {
          const next = new Set(prev);
          if (activeLayerId && next.size === 0 && layers.some((l) => l.id === activeLayerId)) {
            next.add(activeLayerId);
          }
          if (next.has(id)) {
            next.delete(id);
          } else {
            next.add(id);
          }
          return next;
        });
        setActiveLayerId(id);
        return;
      }

      if (modifiers?.shift && activeLayerId) {
        const startIdx = layers.findIndex((l) => l.id === activeLayerId);
        const endIdx = layers.findIndex((l) => l.id === id);
        if (startIdx !== -1 && endIdx !== -1) {
          const lo = Math.min(startIdx, endIdx);
          const hi = Math.max(startIdx, endIdx);
          setSelectedLayerIds(new Set(layers.slice(lo, hi + 1).map((l) => l.id)));
          setActiveLayerId(id);
          return;
        }
      }

      setActiveLayerId(id);
      setSelectedLayerIds(new Set([id]));
    },
    [activeLayerId, layers]
  );

  const handleClearLayerSelection = useCallback(() => {
    setSelectedLayerIds(activeLayerId ? new Set([activeLayerId]) : new Set());
  }, [activeLayerId]);

  const handleDeleteLayer = (id: string) => {
    const doomed = layers.find((l) => l.id === id);
    if (
      doomed?.mbtiles &&
      !layers.some((l) => l.id !== id && l.mbtiles?.archiveId === doomed.mbtiles!.archiveId)
    ) {
      releaseLocalMBTilesArchive(doomed.mbtiles.archiveId);
    }
    if (
      doomed?.georeferencedImage?.imageUrl &&
      !layers.some(
        (l) => l.id !== id && l.georeferencedImage?.imageUrl === doomed.georeferencedImage!.imageUrl
      )
    ) {
      URL.revokeObjectURL(doomed.georeferencedImage.imageUrl);
    }
    commitLayers((prev) => prev.filter((l) => l.id !== id));
    if (activeLayerId === id) setActiveLayerId(null);
    setSelectedLayerIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    notify('Removed layer');
  };

  const handleClearLayerCropMask = (id: string) => {
    const target = layers.find((l) => l.id === id);
    if (!target || !target.cropMask) return;
    let restoredBounds: BBox | undefined;
    if (target.metadata?.['Uncropped Bounds']) {
      try {
        restoredBounds = JSON.parse(target.metadata['Uncropped Bounds']) as BBox;
      } catch {
        restoredBounds = undefined;
      }
    } else if (target.elevationGrid) {
      restoredBounds = target.elevationGrid.bbox;
    } else if (target.georeferencedImage) {
      restoredBounds = target.georeferencedImage.bbox;
    } else if (target.mbtiles) {
      restoredBounds = target.mbtiles.bounds;
    }

    const nextMeta = { ...(target.metadata ?? {}) };
    delete nextMeta['Crop Polygon'];
    delete nextMeta['Crop Mode'];
    delete nextMeta['Uncropped Bounds'];

    commitLayers((prev) =>
      prev.map((l) =>
        l.id === id
          ? {
              ...l,
              cropMask: undefined,
              cropInvert: undefined,
              bounds: restoredBounds,
              metadata: nextMeta,
            }
          : l
      )
    );
    notify(`Cleared crop mask from "${target.name}"`);
  };

  const fitToBBox = useCallback((bb: BBox) => {
    setCenter([(bb.minLon + bb.maxLon) / 2, (bb.minLat + bb.maxLat) / 2]);
    const span = Math.max(bb.maxLon - bb.minLon, bb.maxLat - bb.minLat, 0.01);
    setZoom(Math.max(2.5, Math.min(16, Number((13.4 - Math.log2(span / 0.06)).toFixed(2)))));
  }, []);

  const handleZoomToLayer = (id: string) => {
    const l = layers.find((x) => x.id === id);
    if (!l) return;
    if (l.kind === 'vector' && l.features && l.features.length > 0) {
      const bb = computeFeaturesBBox(l.features);
      if (bb) {
        fitToBBox(bb);
        return;
      }
    }
    if (l.bounds) {
      fitToBBox(l.bounds);
      return;
    }
    setCenter(DEFAULT_MAP_CENTER);
    setZoom(DEFAULT_MAP_ZOOM);
  };

  const handleZoomFullExtent = () => {
    const allFeatures = layers.flatMap((l) => (l.kind === 'vector' ? l.features ?? [] : []));
    const featBBox = allFeatures.length > 0 ? computeFeaturesBBox(allFeatures) : null;
    const bounded = layers.map((l) => l.bounds).filter((b): b is BBox => Boolean(b));
    if (!featBBox && bounded.length === 0) {
      setCenter(DEFAULT_MAP_CENTER);
      setZoom(DEFAULT_MAP_ZOOM);
      return;
    }
    const boxes = [...(featBBox ? [featBBox] : []), ...bounded];
    fitToBBox({
      minLon: Math.min(...boxes.map((b) => b.minLon)),
      maxLon: Math.max(...boxes.map((b) => b.maxLon)),
      minLat: Math.min(...boxes.map((b) => b.minLat)),
      maxLat: Math.max(...boxes.map((b) => b.maxLat)),
    });
  };

  const handleAddBookmark = () => {
    const bm: Bookmark = {
      id: `bm-${Date.now()}`,
      name: `Bookmark ${bookmarks.length + 1}`,
      center: [...center] as LonLat,
      zoom,
      pitch3D: 48,
      heading3D: 315,
      description: `${center[1].toFixed(4)}°, ${center[0].toFixed(4)}° · z${zoom.toFixed(1)}`,
    };
    setBookmarks((prev) => [bm, ...prev]);
    notify(`Saved bookmark "${bm.name}"`);
  };

  const handleDeleteBookmark = (id: string) => {
    setBookmarks((prev) => prev.filter((b) => b.id !== id));
    if (activeBookmark?.id === id) setActiveBookmark(null);
  };

  // Sample exact elevation from USGS 3DEP 1m DEM for a digitized or moved Point feature
  const hydratePointElevationFromUSGS1m = useCallback(
    (targetLayerId: string, featureId: string, coord: LonLat, featureLabel: string) => {
      const activeUnits = settings.units;
      const applyElevation = (elevM: number, sourceLabel: string) => {
        const elevAttr = elevationAttributeForUnits(elevM, activeUnits);
        setLayers((prev) =>
          prev.map((l) => {
            if (l.id !== targetLayerId || !l.features) return l;
            return {
              ...l,
              features: l.features.map((f) => {
                if (f.id !== featureId) return f;
                const nextProps = { ...f.properties };
                delete nextProps.elevation_m;
                delete nextProps.elevation_ft;
                nextProps[elevAttr.key] = elevAttr.value;
                nextProps.elevation_source = sourceLabel;
                return { ...f, properties: nextProps };
              }),
            };
          })
        );
        notify(`${featureLabel}: ${elevAttr.value.toLocaleString()} ${elevAttr.unitLabel} (${sourceLabel})`);
      };

      const fallbackSampleLocal = () => {
        let sampledElev = Number.NaN;
        for (const l of layers) {
          if (l.visible && l.elevationGrid) {
            const v = sampleElevationGridAt(l.elevationGrid, coord[0], coord[1], 'bilinear');
            if (Number.isFinite(v)) {
              sampledElev = v;
              break;
            }
          }
        }
        if (Number.isFinite(sampledElev)) {
          applyElevation(sampledElev, 'Loaded DEM Layer');
        } else {
          applyElevation(sampleSyntheticElevationM(coord[0], coord[1]), 'Offline Fallback');
        }
      };

      if (settings.offlineMode) {
        fallbackSampleLocal();
        return;
      }

      void sampleUSGS1mElevationAtPoint(coord[0], coord[1]).then((live) => {
        if (live) {
          applyElevation(live.elevationM, live.source);
        } else {
          fallbackSampleLocal();
        }
      });
    },
    [layers, notify, settings.offlineMode, settings.units]
  );

  const handleAddFeature = (layerId: string, feature: GeoFeature) => {
    // If the user is drawing a polygon crop boundary for Terrain Compare or Contours, save it
    // to a dedicated "Crop Boundaries" layer and bounce right back into the terrain dialog.
    if (cropDrawReturnTo && feature.geometry.type === 'Polygon') {
      const returnTarget = cropDrawReturnTo;
      const existingCropLayer = layers.find(
        (l) => l.kind === 'vector' && l.geometryType === 'Polygon' && l.name === 'Crop Boundaries'
      );
      const count = (existingCropLayer?.features?.length ?? 0) + 1;
      const cropFeature: GeoFeature = {
        ...feature,
        properties: {
          ...feature.properties,
          name: `Crop Boundary ${count}`,
        },
      };

      if (existingCropLayer) {
        commitLayers((prev) =>
          prev.map((l) =>
            l.id === existingCropLayer.id
              ? { ...l, visible: true, features: [...(l.features ?? []), cropFeature] }
              : l
          )
        );
        setActiveLayerId(existingCropLayer.id);
      } else {
        const cropLayer: GISLayer = {
          id: `crop-bounds-${Date.now()}`,
          name: 'Crop Boundaries',
          kind: 'vector',
          group: 'Analysis Outputs',
          visible: true,
          opacity: 0.95,
          blendMode: 'source-over',
          crs: settings.defaultCrs,
          format: 'Crop Polygon',
          geometryType: 'Polygon',
          features: [cropFeature],
          symbology: {
            mode: 'single',
            strokeColor: '#10b981',
            fillColor: '#10b981',
            fillOpacity: 0.12,
            strokeWidth: 2.5,
            pointRadius: 5,
            lineDash: [7, 4],
            labelField: 'name',
            showLabels: true,
            rules: [],
          },
        };
        commitLayers((prev) => [cropLayer, ...prev]);
        setActiveLayerId(cropLayer.id);
      }

      setSelectedFeatureIds(new Set([cropFeature.id]));
      setPendingCropMaskId('selected-polygons');
      setCropDrawReturnTo(null);
      setActiveTool('pan');
      if (returnTarget === 'compare') {
        setShowTerrainCompareModal(true);
      } else if (returnTarget === 'contour') {
        setShowContourModal(true);
      } else if (returnTarget === 'raster-calc') {
        setShowRasterCalcModal(true);
      } else if (returnTarget === 'vector-grid') {
        setShowVectorGridModal(true);
      } else if (returnTarget === 'crop-raster') {
        setShowCropRasterModal(true);
      } else if (returnTarget === 'mining-geology') {
        setShowMiningModal(true);
      } else {
        setExportModalTab('formats');
      }
      notify(`Created "${String(cropFeature.properties.name)}" and applied as crop line`);
      return;
    }

    const hasExisting = layerId !== '' && layers.some((l) => l.id === layerId);
    if (hasExisting) {
      commitLayers((prev) =>
        prev.map((l) =>
          l.id === layerId ? { ...l, features: [...(l.features ?? []), feature] } : l
        )
      );
      setSelectedFeatureIds(new Set([feature.id]));
      if (feature.geometry.type === 'Point' && !settings.offlineMode) {
        hydratePointElevationFromUSGS1m(
          layerId,
          feature.id,
          feature.geometry.coordinates as LonLat,
          String(feature.properties.name ?? 'Point')
        );
      } else {
        notify(`Added ${feature.geometry.type} to layer`);
      }
      return;
    }

    const gType = feature.geometry.type;
    const color = gType === 'Point' ? '#f59e0b' : gType === 'LineString' ? '#38bdf8' : '#10b981';
    const newLayerId = `digitized-${Date.now()}`;
    const newLayer: GISLayer = {
      id: newLayerId,
      name: gType === 'Point' ? 'Digitized Points' : gType === 'LineString' ? 'Digitized Lines' : 'Digitized Polygons',
      kind: 'vector',
      group: 'Digitizing',
      visible: true,
      opacity: 0.9,
      blendMode: 'source-over',
      crs: settings.defaultCrs,
      format: 'Memory Vector',
      geometryType: gType,
      features: [feature],
      symbology: {
        mode: 'single',
        strokeColor: gType === 'Point' ? '#0f172a' : color,
        fillColor: color,
        fillOpacity: gType === 'Polygon' ? 0.24 : 1,
        strokeWidth: 2,
        pointRadius: 5,
        labelField: 'name',
        showLabels: false,
        rules: [],
      },
    };
    commitLayers((prev) => [newLayer, ...prev]);
    setActiveLayerId(newLayer.id);
    setSelectedFeatureIds(new Set([feature.id]));
    if (gType === 'Point' && !settings.offlineMode) {
      hydratePointElevationFromUSGS1m(
        newLayerId,
        feature.id,
        feature.geometry.coordinates as LonLat,
        String(feature.properties.name ?? 'Point')
      );
    } else {
      notify(`Created "${newLayer.name}" and added ${gType}`);
    }
  };

  const handleStartVertexEdit = useCallback(() => {
    setUndoStack((u) => [...u.slice(-24), layers]);
    setRedoStack([]);
  }, [layers]);

  const handleUpdateFeatureVertex = (
    layerId: string,
    featureId: string,
    vertexIdx: number,
    newCoord: LonLat
  ) => {
    setLayers((prev) =>
      prev.map((l) => {
        if (l.id !== layerId || !l.features) return l;
        return {
          ...l,
          features: l.features.map((f) => {
            if (f.id !== featureId) return f;
            if (f.geometry.type === 'Point') {
              return { ...f, geometry: { type: 'Point', coordinates: newCoord } };
            }
            if (f.geometry.type === 'LineString') {
              const coords = [...(f.geometry.coordinates as LonLat[])];
              coords[vertexIdx] = newCoord;
              const lenAttr = distanceAttributeForUnits(polylineLengthM(coords), settings.units, 'length');
              const nextProps = { ...f.properties };
              if ('length_m' in nextProps || 'length_ft' in nextProps) {
                delete nextProps.length_m;
                delete nextProps.length_ft;
                nextProps[lenAttr.key] = lenAttr.value;
              }
              return { ...f, geometry: { type: 'LineString', coordinates: coords }, properties: nextProps };
            }
            const rings = (f.geometry.coordinates as LonLat[][]).map((r) => [...r]);
            if (rings[0]) {
              rings[0][vertexIdx] = newCoord;
              if (vertexIdx === 0 && rings[0].length > 1) rings[0][rings[0].length - 1] = newCoord;
            }
            const outer = rings[0] ?? [];
            const nextProps = { ...f.properties };
            if ('area_acres' in nextProps || 'area_ha' in nextProps || 'acreage' in nextProps) {
              const areaAttr = areaAttributeForUnits(polygonAreaSqM(outer), settings.units);
              delete nextProps.area_acres;
              delete nextProps.area_ha;
              delete nextProps.acreage;
              nextProps[areaAttr.key] = areaAttr.value;
            }
            if ('perimeter_m' in nextProps || 'perimeter_ft' in nextProps) {
              const perimAttr = distanceAttributeForUnits(polylineLengthM(outer), settings.units, 'perimeter');
              delete nextProps.perimeter_m;
              delete nextProps.perimeter_ft;
              nextProps[perimAttr.key] = perimAttr.value;
            }
            return { ...f, geometry: { type: 'Polygon', coordinates: rings }, properties: nextProps };
          }),
        };
      })
    );
  };

  const handleInsertFeatureVertex = (
    layerId: string,
    featureId: string,
    insertAfterIdx: number,
    newCoord: LonLat
  ) => {
    let featureLabel = 'feature';
    commitLayers((prev) =>
      prev.map((l) => {
        if (l.id !== layerId || !l.features) return l;
        return {
          ...l,
          features: l.features.map((f) => {
            if (f.id !== featureId) return f;
            featureLabel = String(f.properties.name ?? f.id);
            if (f.geometry.type === 'LineString') {
              const coords = [...(f.geometry.coordinates as LonLat[])];
              const insertAt = Math.max(1, Math.min(coords.length, insertAfterIdx + 1));
              coords.splice(insertAt, 0, newCoord);
              const nextProps = { ...f.properties };
              if ('length_m' in nextProps || 'length_ft' in nextProps) {
                const lenAttr = distanceAttributeForUnits(polylineLengthM(coords), settings.units, 'length');
                delete nextProps.length_m;
                delete nextProps.length_ft;
                nextProps[lenAttr.key] = lenAttr.value;
              }
              return { ...f, geometry: { type: 'LineString', coordinates: coords }, properties: nextProps };
            }
            if (f.geometry.type === 'Polygon') {
              const rings = (f.geometry.coordinates as LonLat[][]).map((r) => [...r]);
              if (rings[0] && rings[0].length >= 3) {
                const outer = rings[0];
                const isClosed =
                  outer.length > 1 &&
                  outer[0][0] === outer[outer.length - 1][0] &&
                  outer[0][1] === outer[outer.length - 1][1];
                const unique = isClosed ? outer.slice(0, -1) : outer;
                const insertAt = Math.max(1, Math.min(unique.length, insertAfterIdx + 1));
                unique.splice(insertAt, 0, newCoord);
                const nextOuter = [...unique, unique[0]];
                rings[0] = nextOuter;
                const nextProps = { ...f.properties };
                if ('area_acres' in nextProps || 'area_ha' in nextProps || 'acreage' in nextProps) {
                  const areaAttr = areaAttributeForUnits(polygonAreaSqM(nextOuter), settings.units);
                  delete nextProps.area_acres;
                  delete nextProps.area_ha;
                  delete nextProps.acreage;
                  nextProps[areaAttr.key] = areaAttr.value;
                }
                if ('perimeter_m' in nextProps || 'perimeter_ft' in nextProps) {
                  const perimAttr = distanceAttributeForUnits(
                    polylineLengthM(nextOuter),
                    settings.units,
                    'perimeter'
                  );
                  delete nextProps.perimeter_m;
                  delete nextProps.perimeter_ft;
                  nextProps[perimAttr.key] = perimAttr.value;
                }
                return { ...f, geometry: { type: 'Polygon', coordinates: rings }, properties: nextProps };
              }
            }
            return f;
          }),
        };
      })
    );
    notify(`Added vertex to "${featureLabel}"`);
  };

  const handleDeleteFeatureVertex = (
    layerId: string,
    featureId: string,
    vertexIdx: number
  ) => {
    const targetLayer = layers.find((l) => l.id === layerId);
    const feat = targetLayer?.features?.find((f) => f.id === featureId);
    if (!feat) return;

    if (feat.geometry.type === 'LineString') {
      const coords = feat.geometry.coordinates as LonLat[];
      if (coords.length <= 2) {
        notify('A line requires at least 2 vertices');
        return;
      }
    } else if (feat.geometry.type === 'Polygon') {
      const outer = (feat.geometry.coordinates as LonLat[][])[0] ?? [];
      const isClosed =
        outer.length > 1 &&
        outer[0][0] === outer[outer.length - 1][0] &&
        outer[0][1] === outer[outer.length - 1][1];
      const uniqueCount = isClosed ? outer.length - 1 : outer.length;
      if (uniqueCount <= 3) {
        notify('A polygon requires at least 3 vertices');
        return;
      }
    } else {
      return;
    }

    const featureLabel = String(feat.properties.name ?? feat.id);
    commitLayers((prev) =>
      prev.map((l) => {
        if (l.id !== layerId || !l.features) return l;
        return {
          ...l,
          features: l.features.map((f) => {
            if (f.id !== featureId) return f;
            if (f.geometry.type === 'LineString') {
              const coords = [...(f.geometry.coordinates as LonLat[])];
              if (vertexIdx < 0 || vertexIdx >= coords.length || coords.length <= 2) return f;
              coords.splice(vertexIdx, 1);
              const nextProps = { ...f.properties };
              if ('length_m' in nextProps || 'length_ft' in nextProps) {
                const lenAttr = distanceAttributeForUnits(polylineLengthM(coords), settings.units, 'length');
                delete nextProps.length_m;
                delete nextProps.length_ft;
                nextProps[lenAttr.key] = lenAttr.value;
              }
              return { ...f, geometry: { type: 'LineString', coordinates: coords }, properties: nextProps };
            }
            if (f.geometry.type === 'Polygon') {
              const rings = (f.geometry.coordinates as LonLat[][]).map((r) => [...r]);
              const outer = rings[0] ?? [];
              const isClosed =
                outer.length > 1 &&
                outer[0][0] === outer[outer.length - 1][0] &&
                outer[0][1] === outer[outer.length - 1][1];
              const unique = isClosed ? outer.slice(0, -1) : [...outer];
              if (vertexIdx < 0 || vertexIdx >= unique.length || unique.length <= 3) return f;
              unique.splice(vertexIdx, 1);
              const nextOuter = [...unique, unique[0]];
              rings[0] = nextOuter;
              const nextProps = { ...f.properties };
              if ('area_acres' in nextProps || 'area_ha' in nextProps || 'acreage' in nextProps) {
                const areaAttr = areaAttributeForUnits(polygonAreaSqM(nextOuter), settings.units);
                delete nextProps.area_acres;
                delete nextProps.area_ha;
                delete nextProps.acreage;
                nextProps[areaAttr.key] = areaAttr.value;
              }
              if ('perimeter_m' in nextProps || 'perimeter_ft' in nextProps) {
                const perimAttr = distanceAttributeForUnits(
                  polylineLengthM(nextOuter),
                  settings.units,
                  'perimeter'
                );
                delete nextProps.perimeter_m;
                delete nextProps.perimeter_ft;
                nextProps[perimAttr.key] = perimAttr.value;
              }
              return { ...f, geometry: { type: 'Polygon', coordinates: rings }, properties: nextProps };
            }
            return f;
          }),
        };
      })
    );
    notify(`Deleted vertex from "${featureLabel}"`);
  };

  const handleDeleteSelectedFeatures = useCallback(() => {
    if (selectedFeatureIds.size === 0) {
      notify('Select one or more vector features first to delete.');
      return;
    }
    let deletedCount = 0;
    for (const l of layers) {
      if (l.kind !== 'vector' || !l.features) continue;
      for (const f of l.features) {
        if (selectedFeatureIds.has(f.id)) deletedCount++;
      }
    }
    if (deletedCount === 0) {
      setSelectedFeatureIds(new Set());
      return;
    }
    commitLayers((prev) =>
      prev.map((l) => {
        if (l.kind !== 'vector' || !l.features) return l;
        const remaining = l.features.filter((f) => !selectedFeatureIds.has(f.id));
        if (remaining.length === l.features.length) return l;
        return { ...l, features: remaining };
      })
    );
    setSelectedFeatureIds(new Set());
    setShowIdentifyPopup(false);
    notify(`Deleted ${deletedCount} selected ${deletedCount === 1 ? 'feature' : 'features'}`);
  }, [commitLayers, layers, notify, selectedFeatureIds]);

  const handleFinishVertexEdit = (layerId: string, featureId: string) => {
    const targetLayer = layers.find((l) => l.id === layerId);
    const feat = targetLayer?.features?.find((f) => f.id === featureId);
    if (!feat || feat.geometry.type !== 'Point') return;
    hydratePointElevationFromUSGS1m(
      layerId,
      featureId,
      feat.geometry.coordinates as LonLat,
      String(feat.properties.name ?? 'Point')
    );
  };

  const handleSplitLineAt = (layerId: string, featureId: string, clickCoord: LonLat) => {
    const targetLayer = layers.find((l) => l.id === layerId);
    const feat = targetLayer?.features?.find((f) => f.id === featureId);
    if (!feat) return;
    const split = splitLineFeatureAtPoint(feat, clickCoord, settings.units);
    if (!split) {
      notify('Line needs at least 3 vertices to split');
      return;
    }
    commitLayers((prev) =>
      prev.map((l) => {
        if (l.id !== layerId) return l;
        return {
          ...l,
          features: (l.features ?? []).flatMap((f) => (f.id === featureId ? split : [f])),
        };
      })
    );
    notify(`Split line "${String(feat.properties.name ?? feat.id)}" into 2 segments`);
  };

  const handleUpdateFeatureProperty = (
    layerId: string,
    featureId: string,
    key: string,
    value: string | number
  ) => {
    setLayers((prev) =>
      prev.map((l) => {
        if (l.id !== layerId || !l.features) return l;
        return {
          ...l,
          features: l.features.map((f) =>
            f.id === featureId ? { ...f, properties: { ...f.properties, [key]: value } } : f
          ),
        };
      })
    );
  };

  const handleAddFeatureProperty = (
    layerId: string,
    key: string,
    value: string | number,
    targetFeatureIds?: string[]
  ) => {
    const cleanKey = key.trim();
    if (!cleanKey) return;
    const idSet = targetFeatureIds && targetFeatureIds.length > 0 ? new Set(targetFeatureIds) : null;
    commitLayers((prev) =>
      prev.map((l) => {
        if (l.id !== layerId || !l.features) return l;
        return {
          ...l,
          features: l.features.map((f) => {
            if (idSet && !idSet.has(f.id)) return f;
            return {
              ...f,
              properties: { ...f.properties, [cleanKey]: value },
            };
          }),
        };
      })
    );
    notify(
      idSet
        ? `Added attribute "${cleanKey}" to ${idSet.size} ${idSet.size === 1 ? 'feature' : 'features'}`
        : `Added attribute "${cleanKey}" to layer`
    );
  };

  const handleDeleteFeatureProperty = (
    layerId: string,
    key: string,
    targetFeatureIds?: string[]
  ) => {
    const idSet = targetFeatureIds && targetFeatureIds.length > 0 ? new Set(targetFeatureIds) : null;
    commitLayers((prev) =>
      prev.map((l) => {
        if (l.id !== layerId || !l.features) return l;
        return {
          ...l,
          features: l.features.map((f) => {
            if (idSet && !idSet.has(f.id)) return f;
            if (!(key in f.properties)) return f;
            const nextProps = { ...f.properties };
            delete nextProps[key];
            return { ...f, properties: nextProps };
          }),
        };
      })
    );
    notify(idSet ? `Removed attribute "${key}"` : `Removed attribute column "${key}"`);
  };

  // Vector Geoprocessing Suite (Buffer, Simplify, Merge, Dissolve, Clip)
  const handleVectorOp = (op: 'buffer' | 'simplify' | 'merge' | 'dissolve' | 'clip') => {
    if (op === 'buffer') {
      const hasAnyVector = layers.some((l) => l.kind === 'vector' && (l.features?.length ?? 0) > 0);
      if (!hasAnyVector) {
        notify('Select or load a vector layer with features first.');
        return;
      }
      setShowBufferModal(true);
      return;
    }

    const target =
      (activeLayer?.kind === 'vector' ? activeLayer : null) ??
      layers.find((l) => l.kind === 'vector' && l.visible);
    if (!target || !target.features || target.features.length === 0) {
      notify('Select a vector layer with features first.');
      return;
    }

    const selectedSubset = target.features.filter((f) => selectedFeatureIds.has(f.id));
    const workingSet = selectedSubset.length > 0 ? selectedSubset : target.features;

    if (op === 'simplify') {
      commitLayers((prev) =>
        prev.map((l) =>
          l.id === target.id
            ? { ...l, features: (l.features ?? []).map((f) => simplifyFeature(f, 45)) }
            : l
        )
      );
      notify(
        `Simplified vertices on "${target.name}" (Douglas-Peucker ${settings.units === 'imperial' ? '150ft' : '45m'})`
      );
    } else if (op === 'dissolve') {
      const groupField = target.symbology?.field;
      const dissolved = dissolveFeatures(workingSet, groupField, settings.units);
      const newLayer: GISLayer = {
        id: `dissolve-${Date.now()}`,
        name: `${target.name} (Dissolved)`,
        kind: 'vector',
        group: 'Analysis Outputs',
        visible: true,
        opacity: 0.72,
        blendMode: 'source-over',
        crs: target.crs,
        format: 'Derived Dissolve',
        geometryType: 'Polygon',
        features: dissolved,
        symbology: {
          mode: 'single',
          strokeColor: '#a855f7',
          fillColor: '#a855f7',
          fillOpacity: 0.25,
          strokeWidth: 2,
          pointRadius: 4,
          labelField: 'group',
          showLabels: true,
          rules: [],
        },
      };
      commitLayers((prev) => [newLayer, ...prev]);
      setActiveLayerId(newLayer.id);
      notify(`Dissolved into ${dissolved.length} composite regions`);
    } else if (op === 'clip') {
      const clipped = clipFeaturesToBBox(workingSet, currentViewBBox);
      const newLayer: GISLayer = {
        id: `clip-${Date.now()}`,
        name: `${target.name} (Clipped View)`,
        kind: 'vector',
        group: 'Analysis Outputs',
        visible: true,
        opacity: 0.88,
        blendMode: 'source-over',
        crs: target.crs,
        format: 'Clipped Vector',
        geometryType: target.geometryType,
        features: clipped,
        symbology: target.symbology,
      };
      commitLayers((prev) => [newLayer, ...prev]);
      setActiveLayerId(newLayer.id);
      notify(`Clipped ${clipped.length} features to current map extent`);
    } else if (op === 'merge') {
      const merged = mergeFeatures(workingSet, settings.units);
      if (!merged) {
        notify('Select 2 or more LineString/Polygon features to merge.');
        return;
      }
      commitLayers((prev) =>
        prev.map((l) =>
          l.id === target.id
            ? {
                ...l,
                features: [
                  ...(l.features ?? []).filter((f) => !workingSet.some((w) => w.id === f.id)),
                  merged,
                ],
              }
            : l
        )
      );
      setSelectedFeatureIds(new Set([merged.id]));
      notify(`Merged ${workingSet.length} features`);
    }
  };

  const handleApplyBuffer = (result: BufferApplyResult) => {
    const sourceLayer = layers.find((l) => l.id === result.sourceLayerId);
    if (result.outputMode === 'new-layer') {
      const newLayer: GISLayer = {
        id: `buf-${Date.now()}`,
        name: result.newLayerName,
        kind: 'vector',
        group: 'Analysis Outputs',
        visible: true,
        opacity: 0.85,
        blendMode: 'source-over',
        crs: sourceLayer?.crs ?? settings.defaultCrs,
        format: 'Exact Offset Buffer',
        geometryType: 'Polygon',
        features: result.bufferedFeatures,
        symbology: {
          mode: 'single',
          strokeColor: result.newLayerColor,
          fillColor: result.newLayerColor,
          fillOpacity: 0.2,
          strokeWidth: 2,
          pointRadius: 4,
          rules: [],
        },
      };
      commitLayers((prev) => [newLayer, ...prev]);
      setActiveLayerId(newLayer.id);
    } else if (result.targetLayerId) {
      const replaceSet = result.replaceSourceFeatures ? new Set(result.sourceFeatureIds) : null;
      commitLayers((prev) =>
        prev.map((l) => {
          if (l.id !== result.targetLayerId) return l;
          const existing = l.features ?? [];
          const base = replaceSet ? existing.filter((f) => !replaceSet.has(f.id)) : existing;
          return {
            ...l,
            visible: true,
            features: [...base, ...result.bufferedFeatures],
          };
        })
      );
      setActiveLayerId(result.targetLayerId);
    }
    setSelectedFeatureIds(new Set(result.bufferedFeatures.map((f) => f.id)));
    setShowBufferModal(false);
    notify(result.summary);
  };

  // Unified Local File Importer (Vector, DEM, MBTiles, and JPG/PNG + JGW/PGW/WLD World Files)
  const importLocalFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;

      const importedLayers: GISLayer[] = [];
      const errors: string[] = [];
      const notices: string[] = [];

      const tiffExts = new Set(['tif', 'tiff', 'geotiff']);
      const demExts = new Set(['asc', 'grd', 'dem', 'xyz', 'txt']);
      const imageExts = new Set(['jpg', 'jpeg', 'png']);
      const worldExts = new Set(['jgw', 'jpgw', 'jpegw', 'pgw', 'pngw', 'tfw', 'tifw', 'wld']);

      const getStem = (name: string) => name.replace(/\.[^.]+$/, '').toLowerCase();
      const getExt = (name: string) => (name.toLowerCase().split('.').pop() ?? '');

      // Pass 1: Read all world files (.jgw/.jpgw/.pgw/.tfw/.tifw/.wld) and .prj sidecars in this batch
      const batchWorldFiles = new Map<string, { text: string; fileName: string }>();
      const batchPrjFiles = new Map<string, string>();
      const imageFiles: File[] = [];
      const tiffFiles: File[] = [];
      const otherFiles: File[] = [];

      for (const file of files) {
        const ext = getExt(file.name);
        if (worldExts.has(ext)) {
          try {
            const text = await file.text();
            batchWorldFiles.set(getStem(file.name), { text, fileName: file.name });
          } catch (err) {
            errors.push(`${file.name}: ${err instanceof Error ? err.message : 'Failed to read world file'}`);
          }
        } else if (ext === 'prj') {
          try {
            batchPrjFiles.set(getStem(file.name), await file.text());
          } catch {
            // Ignore unreadable .prj
          }
        } else if (imageExts.has(ext)) {
          imageFiles.push(file);
        } else if (tiffExts.has(ext)) {
          tiffFiles.push(file);
        } else {
          otherFiles.push(file);
        }
      }

      const consumedWorldStems = new Set<string>();
      const consumedPrjStems = new Set<string>();

      // Pass 2: Load JPG/JPEG/PNG files paired with matching JGW/PGW/WLD (+ optional PRJ)
      for (const imgFile of imageFiles) {
        const stem = getStem(imgFile.name);
        let wfEntry = batchWorldFiles.get(stem) ?? pendingWorldFilesRef.current.get(stem) ?? null;
        // Convenience fallback: if user selected exactly 1 image and 1 world file with slightly different names, pair them!
        if (!wfEntry && imageFiles.length === 1 && tiffFiles.length === 0 && batchWorldFiles.size === 1) {
          const [onlyStem, onlyWf] = Array.from(batchWorldFiles.entries())[0];
          wfEntry = onlyWf;
          consumedWorldStems.add(onlyStem);
        } else if (batchWorldFiles.has(stem)) {
          consumedWorldStems.add(stem);
        } else if (pendingWorldFilesRef.current.has(stem)) {
          pendingWorldFilesRef.current.delete(stem);
        }

        let prjText = batchPrjFiles.get(stem) ?? pendingPrjFilesRef.current.get(stem) ?? null;
        if (!prjText && imageFiles.length === 1 && tiffFiles.length === 0 && batchPrjFiles.size === 1) {
          const [onlyStem, onlyPrj] = Array.from(batchPrjFiles.entries())[0];
          prjText = onlyPrj;
          consumedPrjStems.add(onlyStem);
        } else if (batchPrjFiles.has(stem)) {
          consumedPrjStems.add(stem);
        } else if (pendingPrjFilesRef.current.has(stem)) {
          pendingPrjFilesRef.current.delete(stem);
        }

        try {
          const imgLayer = await loadGeoreferencedImageLayer(
            imgFile,
            wfEntry?.text ?? null,
            wfEntry?.fileName ?? null,
            prjText,
            settings.defaultCrs,
            currentViewBBox,
            customCrsList
          );
          importedLayers.push(imgLayer);
          if (!wfEntry) {
            notices.push(
              `Imported "${imgFile.name}" without a .jgw world file (placed in view). Import its matching .jgw anytime to georeference it.`
            );
          }
        } catch (err) {
          errors.push(`${imgFile.name}: ${err instanceof Error ? err.message : 'Failed to load image'}`);
        }
      }

      // Pass 2b: Inspect GeoTIFF / TIFF files paired with optional .tfw/.tifw/.wld + .prj
      // so the user can choose RGB Image vs Elevation DEM and verify/adjust CRS geolocation.
      const inspectedTiffs: TiffInspectionResult[] = [];
      for (const tiffFile of tiffFiles) {
        const stem = getStem(tiffFile.name);
        let wfEntry = batchWorldFiles.get(stem) ?? pendingWorldFilesRef.current.get(stem) ?? null;
        if (!wfEntry && tiffFiles.length === 1 && imageFiles.length === 0 && batchWorldFiles.size === 1) {
          const [onlyStem, onlyWf] = Array.from(batchWorldFiles.entries())[0];
          wfEntry = onlyWf;
          consumedWorldStems.add(onlyStem);
        } else if (batchWorldFiles.has(stem)) {
          consumedWorldStems.add(stem);
        } else if (pendingWorldFilesRef.current.has(stem)) {
          pendingWorldFilesRef.current.delete(stem);
        }

        let prjText = batchPrjFiles.get(stem) ?? pendingPrjFilesRef.current.get(stem) ?? null;
        if (!prjText && tiffFiles.length === 1 && imageFiles.length === 0 && batchPrjFiles.size === 1) {
          const [onlyStem, onlyPrj] = Array.from(batchPrjFiles.entries())[0];
          prjText = onlyPrj;
          consumedPrjStems.add(onlyStem);
        } else if (batchPrjFiles.has(stem)) {
          consumedPrjStems.add(stem);
        } else if (pendingPrjFilesRef.current.has(stem)) {
          pendingPrjFilesRef.current.delete(stem);
        }

        try {
          const inspection = await inspectTiffFile(
            tiffFile,
            wfEntry,
            prjText,
            settings.defaultCrs,
            customCrsList
          );
          inspectedTiffs.push(inspection);
        } catch (err) {
          errors.push(`${tiffFile.name}: ${err instanceof Error ? err.message : 'Failed to inspect TIFF'}`);
        }
      }

      // Pass 3: Handle standalone .jgw/.pgw/.tfw/.wld files (either pair to an existing image layer or queue for next import)
      const updatedExistingBBoxes: BBox[] = [];
      for (const [stem, wfEntry] of batchWorldFiles.entries()) {
        if (consumedWorldStems.has(stem)) continue;
        const prjText = batchPrjFiles.get(stem) ?? pendingPrjFilesRef.current.get(stem) ?? null;
        if (batchPrjFiles.has(stem)) consumedPrjStems.add(stem);

        const matchingExisting =
          layers.find(
            (l) => l.georeferencedImage && getStem(l.georeferencedImage.sourceFileName) === stem
          ) ??
          (() => {
            const unrefImages = layers.filter(
              (l) => l.georeferencedImage && !l.georeferencedImage.georeferenced
            );
            return unrefImages.length === 1 ? unrefImages[0] : undefined;
          })();

        if (matchingExisting) {
          try {
            const updated = applyWorldFileToImageLayer(
              matchingExisting,
              wfEntry.text,
              wfEntry.fileName,
              prjText,
              settings.defaultCrs,
              currentViewBBox,
              customCrsList
            );
            commitLayers((prev) => prev.map((l) => (l.id === matchingExisting.id ? updated : l)));
            setActiveLayerId(updated.id);
            if (updated.bounds) updatedExistingBBoxes.push(updated.bounds);
            notices.push(
              `Applied "${wfEntry.fileName}" to "${matchingExisting.name}" (${updated.crs})`
            );
          } catch (err) {
            errors.push(`${wfEntry.fileName}: ${err instanceof Error ? err.message : 'Invalid world file'}`);
          }
        } else {
          pendingWorldFilesRef.current.set(stem, wfEntry);
          if (prjText) pendingPrjFilesRef.current.set(stem, prjText);
          notices.push(
            `Saved world file "${wfEntry.fileName}" — now import the matching .jpg/.png/.tif image to place it on the map`
          );
        }
      }

      // Queue any remaining standalone .prj files
      for (const [stem, prjText] of batchPrjFiles.entries()) {
        if (!consumedPrjStems.has(stem)) {
          pendingPrjFilesRef.current.set(stem, prjText);
        }
      }

      // Pass 4: Load MBTiles, ASCII/XYZ DEM rasters, and Vector files
      for (const file of otherFiles) {
        try {
          const ext = getExt(file.name);
          if (ext === 'mbtiles') {
            const mbLayer = await importMBTilesFile(file);
            importedLayers.push(mbLayer);
          } else if (demExts.has(ext)) {
            const grid = await parseDEMFile(file, 'auto', currentViewBBox);
            const cleanName = file.name.replace(/\.[^.]+$/, '');
            importedLayers.push(
              createDEMLayerFromGrid(cleanName, `${ext.toUpperCase()} DEM`, grid, 'hypsometric', 'Imported DEMs')
            );
          } else {
            const layer = ext === 'kmz'
              ? await parseImportedKMZFile(file.name, await file.arrayBuffer(), settings.units)
              : parseImportedVectorFile(file.name, await file.text(), settings.units);
            importedLayers.push(layer);
          }
        } catch (err) {
          errors.push(`${file.name}: ${err instanceof Error ? err.message : 'Unsupported syntax'}`);
        }
      }

      if (inspectedTiffs.length > 0) {
        setTiffImportQueue((prev) => {
          if (prev.length === 0) {
            setTiffQueueIndex(0);
            return inspectedTiffs;
          }
          return [...prev, ...inspectedTiffs];
        });
      }

      if (importedLayers.length > 0) {
        commitLayers((prev) => [...importedLayers, ...prev]);
        const first = importedLayers[0];
        setActiveLayerId(first.id);

        // Zoom cleanly to newly imported georeferenced layer (MBTiles, JPG+JGW, GeoTIFF DEM, or Vector)
        const zoomTargetLayer =
          importedLayers.find((l) => l.mbtiles?.bounds) ??
          importedLayers.find((l) => l.georeferencedImage?.georeferenced && l.bounds) ??
          importedLayers.find((l) => l.elevationGrid?.georeferenced && l.bounds);

        if (zoomTargetLayer?.bounds) {
          fitToBBox(zoomTargetLayer.bounds);
        }

        if (importedLayers.length === 1) {
          if (first.mbtiles) {
            notify(
              `Imported MBTiles "${first.name}" (${first.mbtiles.tileCount.toLocaleString()} ${first.mbtiles.format} tiles, z${first.mbtiles.minZoom}–z${first.mbtiles.maxZoom})`
            );
          } else if (first.georeferencedImage) {
            const gi = first.georeferencedImage;
            notify(
              gi.georeferenced
                ? `Imported georeferenced "${first.name}" (${gi.width}×${gi.height}px, ${first.format}, ${first.crs})`
                : notices[0] || `Imported "${first.name}" (${gi.width}×${gi.height}px)`
            );
          } else if (first.elevationGrid) {
            notify(
              `Imported DEM "${first.name}" (${first.elevationGrid.cols}×${first.elevationGrid.rows} cells, ${first.format})`
            );
          } else {
            const fieldSet = new Set<string>();
            (first.features ?? []).forEach((f) => {
              Object.keys(f.properties).forEach((k) => fieldSet.add(k));
            });
            const featCount = first.features?.length ?? 0;
            const attrNote =
              fieldSet.size > 0 ? `, ${fieldSet.size} attribute${fieldSet.size === 1 ? '' : 's'}` : '';
            notify(
              `Imported "${first.name}" (${featCount} feature${featCount === 1 ? '' : 's'}${attrNote}, ${first.format})`
            );
          }
        } else {
          notify(`Imported ${importedLayers.length} layers (${importedLayers.map((l) => l.name).join(', ')})`);
        }
      } else if (updatedExistingBBoxes.length > 0) {
        fitToBBox(updatedExistingBBoxes[0]);
        if (notices[0]) notify(notices[0]);
      } else if (notices.length > 0) {
        notify(notices[0]);
      }

      if (errors.length > 0) {
        notify(`Import error: ${errors[0]}`);
      }
    },
    [commitLayers, currentViewBBox, customCrsList, fitToBBox, layers, notify, settings.defaultCrs, settings.units]
  );

  const handleLocalFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;
    await importLocalFiles(files);
  };

  // Save/Open TopoPress Project JSON
  const projectSlugFromName = (name: string): string =>
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'topopress-project';

  const performSaveProjectFile = useCallback(
    (nameToSave: string) => {
      const cleanName = nameToSave.trim() || 'Untitled Project';
      const filename = `${projectSlugFromName(cleanName)}.topopress-project.json`;
      const payload = {
        app: 'TopoPress GIS',
        version: '1.1',
        projectName: cleanName,
        crs: settings.defaultCrs,
        center,
        zoom,
        layers,
        bookmarks,
        miningDataset,
      };
      setProjectName(cleanName);
      if (cleanName.toLowerCase() !== 'untitled project') {
        setProjectHasCustomName(true);
      }
      triggerBrowserDownload(
        new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
        filename
      );
      notify(`Saved project "${cleanName}" (${filename})`);
    },
    [bookmarks, center, layers, miningDataset, notify, settings.defaultCrs, zoom]
  );

  const openMiningTab = useCallback((tab: MiningTabId) => {
    setMiningInitialTab(tab);
    setMiningSession((prev) => (prev ? { ...prev, activeTab: tab } : null));
    setShowMiningModal(true);
  }, []);

  const handleSaveProjectClick = useCallback(
    (forcePrompt = false) => {
      const isUntitled =
        !projectHasCustomName || projectName.trim().toLowerCase() === 'untitled project';
      if (forcePrompt || isUntitled) {
        setSaveProjectNameDraft(
          projectName.trim().toLowerCase() === 'untitled project' ? '' : projectName
        );
        setShowSaveProjectModal(true);
        return;
      }
      performSaveProjectFile(projectName);
    },
    [performSaveProjectFile, projectHasCustomName, projectName]
  );

  const handleRenameProject = useCallback(
    (nextName: string) => {
      const clean = nextName.trim();
      if (!clean) return;
      setProjectName(clean);
      setProjectHasCustomName(clean.toLowerCase() !== 'untitled project');
      notify(`Renamed project to "${clean}"`);
    },
    [notify]
  );

  const handleOpenProjectFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        if (Array.isArray(data.layers)) {
          setLayers(data.layers);
          setActiveLayerId(data.layers[0]?.id ?? null);
          if (data.projectName) {
            setProjectName(data.projectName);
            setProjectHasCustomName(
              String(data.projectName).trim().toLowerCase() !== 'untitled project'
            );
          }
          if (Array.isArray(data.center)) setCenter(data.center);
          if (typeof data.zoom === 'number') setZoom(data.zoom);
          if (Array.isArray(data.bookmarks)) setBookmarks(data.bookmarks);
          if (data.miningDataset && Array.isArray(data.miningDataset.collars)) {
            setMiningDataset(data.miningDataset as DrillholeDataset);
          } else {
            setMiningDataset(null);
          }
          setMiningSession(null);
          notify(`Opened project "${data.projectName ?? file.name}"`);
        }
      } catch {
        notify('Invalid TopoPress project JSON');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Single-layer export triggered from LayerPanel right-click menu
  const handleExportSingleLayer = useCallback(
    async (id: string, format: LayerExportFormat) => {
      const layer = layers.find((l) => l.id === id);
      if (!layer) return;
      const slug =
        layer.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'layer';

      if (format === 'dialog') {
        setExportModalTab('formats');
        return;
      }
      if (format === 'layer-json') {
        triggerBrowserDownload(
          new Blob([JSON.stringify(layer, null, 2)], { type: 'application/json' }),
          `${slug}.layer.json`
        );
        notify(`Exported layer definition "${slug}.layer.json"`);
        return;
      }
      if (format === 'geojson') {
        const fc = layerToGeoJSON(layer);
        triggerBrowserDownload(
          new Blob([JSON.stringify(fc, null, 2)], { type: 'application/geo+json' }),
          `${slug}.geojson`
        );
        notify(`Exported "${layer.name}" as GeoJSON (${fc.features.length} features)`);
      } else if (format === 'gpkg') {
        try {
          const res = await exportLayersToGeoPackageBlob([layer], layer.name);
          triggerBrowserDownload(res.blob, `${slug}.gpkg`);
          notify(`Exported "${layer.name}" as OGC GeoPackage (${res.featureCount} features)`);
        } catch (err) {
          notify(`GeoPackage export failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
        }
      } else if (format === 'dxf') {
        try {
          if ((layer.features?.length ?? 0) >= 1000) {
            notify(`Streaming "${layer.name}" to AutoCAD DXF...`);
          }
          const res = await exportLayersToDXFAsync([layer], {
            crs: settings.defaultCrs,
            units: settings.units,
            include3DElevation: true,
            includeLabels: true,
            includeContourLabels: false,
          });
          const sizeLabel =
            res.byteLength >= 1024 * 1024
              ? `${(res.byteLength / (1024 * 1024)).toFixed(1)} MB`
              : `${Math.max(1, Math.round(res.byteLength / 1024))} KB`;
          triggerBrowserDownload(res.blob, `${slug}.dxf`);
          notify(
            `Exported "${layer.name}" as AutoCAD DXF (${sizeLabel} · ${res.entityCount.toLocaleString()} CAD entities · ${res.crs} · 3D Z in ${res.zUnit} · Contour labels off)`
          );
        } catch (err) {
          notify(`DXF export failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
        }
      } else if (format === 'kml') {
        const kml = exportMergedLayersToKML([layer], layer.name);
        triggerBrowserDownload(
          new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' }),
          `${slug}.kml`
        );
        notify(`Exported "${layer.name}" as KML`);
      } else if (format === 'kmz') {
        const res = await exportMergedLayersToKMZBlob([layer], layer.name);
        triggerBrowserDownload(res.blob, `${slug}.kmz`);
        notify(`Exported "${layer.name}" as KMZ`);
      } else if (format === 'csv-wkt') {
        const csv = layerToCSVWKT(layer);
        triggerBrowserDownload(
          new Blob([csv], { type: 'text/csv;charset=utf-8' }),
          `${slug}.csv`
        );
        notify(`Exported "${layer.name}" as CSV / WKT`);
      } else if (format === 'geotiff-dem' && layer.elevationGrid) {
        const outUnit = settings.units === 'imperial' ? 'ft' : 'm';
        const blob = elevationGridToGeoTIFFBlob(layer.elevationGrid, outUnit);
        triggerBrowserDownload(blob, `${slug}_${outUnit}.tif`);
        notify(`Exported "${layer.name}" as 32-bit Float GeoTIFF (${outUnit})`);
      } else if (format === 'ascii-dem' && layer.elevationGrid) {
        const outUnit = settings.units === 'imperial' ? 'ft' : 'm';
        const ascii = elevationGridToASCIIGrid(layer.elevationGrid, outUnit);
        triggerBrowserDownload(new Blob([ascii], { type: 'text/plain;charset=utf-8' }), `${slug}_${outUnit}.asc`);
        notify(`Exported "${layer.name}" as ESRI ASCII Grid (${outUnit})`);
      }
    },
    [layers, notify, settings.defaultCrs, settings.units]
  );

  // Combined multi-layer vector export (supports mixed Points/Lines/Polygons/Contours + merged attribute tables)
  const handleExportMultipleLayers = useCallback(
    async (ids: string[], format: 'kmz' | 'gpkg' | 'dxf' | 'kml' | 'geojson' | 'csv-wkt' | 'dialog') => {
      if (format === 'dialog') {
        setExportReturnFormat('gpkg');
        setExportModalTab('formats');
        return;
      }
      const idSet = new Set(ids);
      const targetLayers = layers.filter(
        (l) => idSet.has(l.id) && l.kind === 'vector' && (l.features?.length ?? 0) > 0
      );
      if (targetLayers.length === 0) {
        notify('Select at least one vector layer with features to export.');
        return;
      }

      const baseName =
        projectName.trim().toLowerCase() !== 'untitled project'
          ? `${projectName} Combined`
          : `Combined_${targetLayers.length}_Layers`;
      const slug =
        baseName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') ||
        'combined-layers';

      try {
        if (format === 'kmz') {
          const res = await exportMergedLayersToKMZBlob(targetLayers, baseName);
          triggerBrowserDownload(res.blob, `${slug}.kmz`);
          notify(
            `Exported ${res.layerCount} layers (${res.featureCount} features · ${res.geometryTypes.join(' + ')} · ${res.fieldCount} merged fields) to ${slug}.kmz`
          );
        } else if (format === 'gpkg') {
          const res = await exportLayersToGeoPackageBlob(targetLayers, baseName);
          triggerBrowserDownload(res.blob, `${slug}.gpkg`);
          notify(
            `Exported ${res.layerCount} layers (${res.featureCount} features · ${res.geometryTypes.join(' + ')} · ${res.fieldCount} merged columns) to ${slug}.gpkg`
          );
        } else if (format === 'dxf') {
          const totalFeat = targetLayers.reduce((s, l) => s + (l.features?.length ?? 0), 0);
          if (totalFeat >= 1000) {
            notify(`Streaming ${totalFeat.toLocaleString()} features to AutoCAD DXF...`);
          }
          const res = await exportLayersToDXFAsync(targetLayers, {
            crs: settings.defaultCrs,
            units: settings.units,
            include3DElevation: true,
            includeLabels: true,
            includeContourLabels: false,
          });
          const sizeLabel =
            res.byteLength >= 1024 * 1024
              ? `${(res.byteLength / (1024 * 1024)).toFixed(1)} MB`
              : `${Math.max(1, Math.round(res.byteLength / 1024))} KB`;
          triggerBrowserDownload(res.blob, `${slug}.dxf`);
          notify(
            `Exported ${res.layerCount} layers (${sizeLabel} · ${res.entityCount.toLocaleString()} CAD entities across ${res.cadLayerNames.length} CAD layers · ${res.crs} · 3D Z in ${res.zUnit} · Contour labels off) to ${slug}.dxf`
          );
        } else if (format === 'kml') {
          const kml = exportMergedLayersToKML(targetLayers, baseName);
          triggerBrowserDownload(
            new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' }),
            `${slug}.kml`
          );
          notify(`Exported ${targetLayers.length} combined vector layers to ${slug}.kml`);
        } else if (format === 'geojson') {
          const res = exportMergedLayersToGeoJSON(targetLayers, baseName, settings.defaultCrs);
          triggerBrowserDownload(
            new Blob([JSON.stringify(res.geojson, null, 2)], { type: 'application/geo+json' }),
            `${slug}.geojson`
          );
          notify(
            `Exported ${res.layerCount} layers (${res.featureCount} features · ${res.fieldCount} merged fields) to ${slug}.geojson`
          );
        } else if (format === 'csv-wkt') {
          const res = exportMergedLayersToCSVWKT(targetLayers);
          triggerBrowserDownload(
            new Blob([res.csv], { type: 'text/csv;charset=utf-8' }),
            `${slug}.csv`
          );
          notify(
            `Exported ${res.layerCount} layers (${res.featureCount} features · ${res.fieldCount} merged columns) to ${slug}.csv`
          );
        }
      } catch (err) {
        notify(`Combined export failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
      }
    },
    [layers, notify, projectName, settings.defaultCrs, settings.units]
  );

  // Save Terrain Profile stations (Start, Placed Points, End) as a permanent Point vector layer
  const handleSaveProfilePointsAsLayer = useCallback(() => {
    if (profileSamples.length < 2) return;
    const first = profileSamples[0];
    const last = profileSamples[profileSamples.length - 1];
    const sorted = [...profilePoints].sort((a, b) => a.distanceM - b.distanceM);

    const firstDist = distanceAttributeForUnits(0, settings.units, 'distance');
    const firstElev = elevationAttributeForUnits(first.elevationM, settings.units);
    const lastDist = distanceAttributeForUnits(last.distanceM, settings.units, 'distance');
    const lastElev = elevationAttributeForUnits(last.elevationM, settings.units);

    const features: GeoFeature[] = [
      {
        id: `prof-start-${Date.now()}`,
        geometry: { type: 'Point', coordinates: [first.lon, first.lat] },
        properties: {
          station: 'A (Start)',
          name: 'Profile Start',
          [firstDist.key]: firstDist.value,
          [firstElev.key]: firstElev.value,
        },
      },
      ...sorted.map((pt, idx) => {
        const ptDist = distanceAttributeForUnits(pt.distanceM, settings.units, 'distance');
        const ptElev = elevationAttributeForUnits(pt.elevationM, settings.units);
        return {
          id: `prof-pt-${idx}-${Date.now()}`,
          geometry: { type: 'Point' as const, coordinates: [pt.lon, pt.lat] as LonLat },
          properties: {
            station: `P${idx + 1}`,
            name: pt.name || `Point ${idx + 1}`,
            [ptDist.key]: ptDist.value,
            [ptElev.key]: ptElev.value,
          },
        };
      }),
      {
        id: `prof-end-${Date.now()}`,
        geometry: { type: 'Point', coordinates: [last.lon, last.lat] },
        properties: {
          station: 'B (End)',
          name: 'Profile End',
          [lastDist.key]: lastDist.value,
          [lastElev.key]: lastElev.value,
        },
      },
    ];

    const newLayer: GISLayer = {
      id: `profile-pts-${Date.now()}`,
      name: `Profile Points (${features.length})`,
      kind: 'vector',
      group: 'Analysis Outputs',
      visible: true,
      opacity: 1,
      blendMode: 'source-over',
      crs: settings.defaultCrs,
      format: 'Profile Stations',
      geometryType: 'Point',
      features,
      symbology: {
        mode: 'single',
        strokeColor: '#0284c7',
        fillColor: '#38bdf8',
        fillOpacity: 0.9,
        strokeWidth: 2,
        pointRadius: 5,
        labelField: 'name',
        showLabels: true,
        rules: [],
      },
    };
    commitLayers((prev) => [newLayer, ...prev]);
    setActiveLayerId(newLayer.id);
    notify(`Saved ${features.length} profile points to layer "${newLayer.name}"`);
  }, [profileSamples, profilePoints, settings.defaultCrs, settings.units, commitLayers, notify]);

  const handleClearProfile = useCallback(() => {
    profileAbortRef.current?.abort();
    profileAbortRef.current = null;
    setProfileLoading(false);
    setProfileLine(null);
    setProfileSamples([]);
    setProfilePoints([]);
    setHoveredProfilePoint(null);
    setShowProfileWindow(false);
    setActiveTool((prev) => (prev === 'elevation-profile' ? 'pan' : prev));
  }, []);

  // Global keyboard shortcuts honoring user Settings
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if (e.key === 'F1') {
        e.preventDefault();
        setHelpManualChapter('getting-started');
        return;
      }

      if (e.key === 'Escape') {
        setShowIdentifyPopup(false);
        setShowSaveProjectModal(false);
        setShowBufferModal(false);
        setHelpManualChapter(null);
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedFeatureIds.size > 0) {
        e.preventDefault();
        handleDeleteSelectedFeatures();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSaveProjectClick(e.shiftKey);
        return;
      }

      const parts: string[] = [];
      if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
      if (e.shiftKey) parts.push('Shift');
      if (e.altKey) parts.push('Alt');
      parts.push(e.key.length === 1 ? e.key.toUpperCase() : e.key);
      const combo = parts.join('+');

      const matched = settings.shortcuts.find(
        (s) => s.keys.trim().toUpperCase() === combo.toUpperCase()
      );
      if (!matched) return;

      e.preventDefault();
      switch (matched.id) {
        case 'tool-pan': setActiveTool('pan'); break;
        case 'tool-select': setActiveTool('select'); break;
        case 'tool-identify': setActiveTool('identify'); break;
        case 'tool-measure-dist': setActiveTool('measure-distance'); break;
        case 'tool-measure-area': setActiveTool('measure-area'); break;
        case 'tool-profile': setActiveTool('elevation-profile'); break;
        case 'tool-draw-point': setActiveTool('draw-point'); break;
        case 'tool-draw-line': setActiveTool('draw-line'); break;
        case 'tool-draw-poly': setActiveTool('draw-polygon'); break;
        case 'tool-draw-rect': setActiveTool('draw-rectangle'); break;
        case 'edit-undo': handleUndo(); break;
        case 'edit-redo': handleRedo(); break;
        case 'view-3d':
          setViewportMode((m) => (m === '2d' ? 'split' : m === 'split' ? '3d' : '2d'));
          break;
        case 'open-contours': setShowContourModal(true); break;
        case 'open-print': setShowPrintModal(true); break;
        case 'open-settings': setShowSettingsModal(true); break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    settings.shortcuts,
    handleUndo,
    handleRedo,
    handleSaveProjectClick,
    handleDeleteSelectedFeatures,
    selectedFeatureIds.size,
  ]);

  // Windows-style 11-Menu GIS Menu Bar
  const menus: MenuGroupSpec[] = [
    {
      id: 'file',
      label: 'File',
      items: [
        {
          id: 'new-empty',
          label: 'New Empty Project',
          onClick: () => {
            releaseAllLocalMBTilesArchives();
            layers.forEach((l) => {
              if (l.georeferencedImage?.imageUrl) {
                URL.revokeObjectURL(l.georeferencedImage.imageUrl);
              }
            });
            pendingWorldFilesRef.current.clear();
            pendingPrjFilesRef.current.clear();
            setProjectName('Untitled Project');
            setProjectHasCustomName(false);
            setLayers([]);
            setBookmarks([]);
            setUndoStack([]);
            setRedoStack([]);
            setActiveLayerId(null);
            setSelectedLayerIds(new Set());
            setAttributeLayerId(null);
            setActiveBookmark(null);
            setProfileLine(null);
            setProfileSamples([]);
            setContourDrawnBBox(null);
            setCenter(DEFAULT_MAP_CENTER);
            setZoom(DEFAULT_MAP_ZOOM);
            setSelectedFeatureIds(new Set());
            setMiningDataset(null);
            setMiningSession(null);
            notify('Started new empty project');
          },
        },
        { id: 'open-proj', label: 'Open Project (.json)...', onClick: () => projectInputRef.current?.click() },
        { id: 'save-proj', label: 'Save Project (.json)...', shortcut: 'Ctrl+S', onClick: () => handleSaveProjectClick(false) },
        { id: 'save-proj-as', label: 'Save Project As...', shortcut: 'Ctrl+Shift+S', onClick: () => handleSaveProjectClick(true) },
        { id: 'div-f1', label: '', divider: true },
        { id: 'import-file', label: 'Import Vector / Raster / MBTiles / JPG+JGW...', onClick: () => fileInputRef.current?.click() },
        { id: 'print-layout', label: 'Quick Map Layout / Print Composer...', shortcut: 'Ctrl+P', onClick: () => setShowPrintModal(true) },
        { id: 'save-web', label: 'Save Project for Web (Dropbox)...', onClick: () => setExportModalTab('web') },
      ],
    },
    {
      id: 'edit',
      label: 'Edit',
      items: [
        { id: 'undo', label: 'Undo', shortcut: 'Ctrl+Z', disabled: undoStack.length === 0, onClick: handleUndo },
        { id: 'redo', label: 'Redo', shortcut: 'Ctrl+Y', disabled: redoStack.length === 0, onClick: handleRedo },
        { id: 'div-e1', label: '', divider: true },
        { id: 'edit-vertex', label: 'Move Vertices (Vertex Editor)', checked: activeTool === 'edit-vertex', onClick: () => setActiveTool('edit-vertex') },
        { id: 'add-vertex', label: 'Add Vertex to Edge', checked: activeTool === 'add-vertex', onClick: () => setActiveTool('add-vertex') },
        { id: 'delete-vertex', label: 'Delete Vertex', checked: activeTool === 'delete-vertex', onClick: () => setActiveTool('delete-vertex') },
        { id: 'split-line', label: 'Split LineString', checked: activeTool === 'split-line', onClick: () => setActiveTool('split-line') },
        { id: 'div-e2', label: '', divider: true },
        {
          id: 'delete-selected',
          label:
            selectedFeatureIds.size > 0
              ? `Delete Selected Feature${selectedFeatureIds.size === 1 ? '' : `s (${selectedFeatureIds.size})`}`
              : 'Delete Selected Feature',
          shortcut: 'Delete',
          disabled: selectedFeatureIds.size === 0,
          onClick: handleDeleteSelectedFeatures,
        },
        {
          id: 'snap-toggle',
          label: 'Snap to Vertex / Grid',
          checked: settings.snapEnabled,
          onClick: () => setSettings((s) => ({ ...s, snapEnabled: !s.snapEnabled })),
        },
        { id: 'clear-sel', label: 'Clear Selection', onClick: () => setSelectedFeatureIds(new Set()) },
      ],
    },
    {
      id: 'view',
      label: 'View',
      items: [
        { id: 'mode-2d', label: '2D Map Canvas', checked: viewportMode === '2d', onClick: () => setViewportMode('2d') },
        { id: 'mode-split', label: '2D / 3D Split View', checked: viewportMode === 'split', onClick: () => setViewportMode('split') },
        { id: 'mode-3d', label: '3D Terrain', shortcut: '3', checked: viewportMode === '3d', onClick: () => setViewportMode('3d') },
        { id: 'div-v1', label: '', divider: true },
        {
          id: 'dock-layers',
          label: 'Layers Panel',
          checked: settings.docks.leftLayers,
          onClick: () => setSettings((s) => ({ ...s, docks: { ...s.docks, leftLayers: !s.docks.leftLayers } })),
        },
        {
          id: 'dock-insp',
          label: 'Inspector & Terrain Dock',
          checked: settings.docks.rightInspector,
          onClick: () => setSettings((s) => ({ ...s, docks: { ...s.docks, rightInspector: !s.docks.rightInspector } })),
        },
        {
          id: 'dock-attr',
          label: 'Attribute Table Dock',
          checked: settings.docks.bottomAttributes,
          onClick: () =>
            setSettings((s) => ({ ...s, docks: { ...s.docks, bottomAttributes: !s.docks.bottomAttributes } })),
        },
        { id: 'div-v2', label: '', divider: true },
        {
          id: 'toggle-grat',
          label: 'Coordinate Graticule',
          checked: settings.showGraticule,
          onClick: () => setSettings((s) => ({ ...s, showGraticule: !s.showGraticule })),
        },
        {
          id: 'toggle-theme',
          label: settings.theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode',
          onClick: () => setSettings((s) => ({ ...s, theme: s.theme === 'dark' ? 'light' : 'dark' })),
        },
      ],
    },
    {
      id: 'layer',
      label: 'Layer',
      items: [
        { id: 'add-online', label: 'Add Online Layer (USGS / 3DEP / NAIP / WMS)...', onClick: () => setShowOnlineModal(true) },
        { id: 'add-local', label: 'Add Layer from File (Vector / DEM / MBTiles / JPG+JGW)...', onClick: () => fileInputRef.current?.click() },
        {
          id: 'new-scratch',
          label: 'New Scratch Polygon Layer',
          onClick: () => {
            const nl: GISLayer = {
              id: `scratch-${Date.now()}`,
              name: `Scratch Layer ${layers.length + 1}`,
              kind: 'vector',
              group: 'Digitizing',
              visible: true,
              opacity: 0.85,
              blendMode: 'source-over',
              crs: settings.defaultCrs,
              format: 'Memory Vector',
              geometryType: 'Polygon',
              features: [],
              symbology: {
                mode: 'single',
                strokeColor: '#14b8a6',
                fillColor: '#14b8a6',
                fillOpacity: 0.25,
                strokeWidth: 2,
                pointRadius: 5,
                rules: [],
              },
            };
            commitLayers((prev) => [nl, ...prev]);
            setActiveLayerId(nl.id);
            setActiveTool('draw-polygon');
            notify('Created scratch polygon layer — click map to digitize');
          },
        },
        { id: 'div-l1', label: '', divider: true },
        {
          id: 'open-attr',
          label: 'Open Attribute Table',
          onClick: () => {
            setSettings((s) => ({ ...s, docks: { ...s.docks, bottomAttributes: true } }));
          },
        },
      ],
    },
    {
      id: 'vector',
      label: 'Vector',
      items: [
        { id: 'v-point', label: 'Digitize Point', shortcut: 'P', onClick: () => setActiveTool('draw-point') },
        { id: 'v-line', label: 'Digitize LineString', shortcut: 'E', onClick: () => setActiveTool('draw-line') },
        { id: 'v-poly', label: 'Digitize Polygon', shortcut: 'G', onClick: () => setActiveTool('draw-polygon') },
        {
          id: 'v-rect',
          label: 'Digitize Rectangle / Square (Shift)',
          shortcut: 'R',
          onClick: () => setActiveTool('draw-rectangle'),
        },
        { id: 'div-vec1', label: '', divider: true },
        {
          id: 'v-buf',
          label: 'Buffer / Exact Polygon Offset (Inside or Outside)...',
          onClick: () => handleVectorOp('buffer'),
        },
        { id: 'v-clip', label: 'Clip to Current View Extent', onClick: () => handleVectorOp('clip') },
        { id: 'v-diss', label: 'Dissolve by Attribute', onClick: () => handleVectorOp('dissolve') },
        { id: 'v-simp', label: 'Simplify Geometry (Douglas-Peucker)', onClick: () => handleVectorOp('simplify') },
        { id: 'v-merge', label: 'Merge Selected Features', onClick: () => handleVectorOp('merge') },
      ],
    },
    {
      id: 'raster',
      label: 'Raster',
      items: [
        {
          id: 'r-calculator',
          label: 'Raster Calculator...',
          onClick: () => setShowRasterCalcModal(true),
        },
        {
          id: 'r-crop-polygon',
          label: 'Crop Raster Layer by Polygon...',
          onClick: () => {
            setCropRasterSession(null);
            setCropRasterInitialLayerId(
              activeLayer && activeLayer.kind !== 'vector' ? activeLayer.id : null
            );
            setShowCropRasterModal(true);
          },
        },
        { id: 'div-r0', label: '', divider: true },
        {
          id: 'r-hillshade',
          label: 'Apply Hillshade Shader',
          onClick: () => {
            const dem =
              (activeLayer?.kind === 'raster' && activeLayer.rasterShader ? activeLayer : null) ??
              layers.find((l) => l.kind === 'raster' && Boolean(l.rasterShader));
            if (dem?.rasterShader) {
              handleUpdateLayer(dem.id, { rasterShader: { ...dem.rasterShader, mode: 'hillshade' } });
              setActiveLayerId(dem.id);
              notify('Terrain shader set to Multidirectional Hillshade');
            } else {
              notify('Load a DEM or add a raster elevation layer first');
            }
          },
        },
        {
          id: 'r-hypso',
          label: 'Apply Hypsometric Relief Tint',
          onClick: () => {
            const dem =
              (activeLayer?.kind === 'raster' && activeLayer.rasterShader ? activeLayer : null) ??
              layers.find((l) => l.kind === 'raster' && Boolean(l.rasterShader));
            if (dem?.rasterShader) {
              handleUpdateLayer(dem.id, { rasterShader: { ...dem.rasterShader, mode: 'hypsometric' } });
              setActiveLayerId(dem.id);
              notify('Terrain shader set to Hypsometric Relief');
            } else {
              notify('Load a DEM or add a raster elevation layer first');
            }
          },
        },
        {
          id: 'r-slope',
          label: 'Compute Slope Gradient (Degrees)',
          onClick: () => {
            const dem =
              (activeLayer?.kind === 'raster' && activeLayer.rasterShader ? activeLayer : null) ??
              layers.find((l) => l.kind === 'raster' && Boolean(l.rasterShader));
            if (dem?.rasterShader) {
              handleUpdateLayer(dem.id, { rasterShader: { ...dem.rasterShader, mode: 'slope' } });
              setActiveLayerId(dem.id);
              notify('Terrain shader set to Slope Analysis');
            } else {
              notify('Load a DEM or add a raster elevation layer first');
            }
          },
        },
        {
          id: 'r-aspect',
          label: 'Compute Aspect Compass Orientation',
          onClick: () => {
            const dem =
              (activeLayer?.kind === 'raster' && activeLayer.rasterShader ? activeLayer : null) ??
              layers.find((l) => l.kind === 'raster' && Boolean(l.rasterShader));
            if (dem?.rasterShader) {
              handleUpdateLayer(dem.id, { rasterShader: { ...dem.rasterShader, mode: 'aspect' } });
              setActiveLayerId(dem.id);
              notify('Terrain shader set to Aspect Orientation');
            } else {
              notify('Load a DEM or add a raster elevation layer first');
            }
          },
        },
        { id: 'div-r1', label: '', divider: true },
        {
          id: 'r-vector-grid',
          label: 'Create Elevation Grid from 3D Vectors...',
          onClick: () => {
            setVectorGridInitialIds(null);
            setShowVectorGridModal(true);
          },
        },
        {
          id: 'r-compare-dems',
          label: 'Terrain Comparison (Multi-DEM Min / Max / Diff)...',
          onClick: () => setShowTerrainCompareModal(true),
        },
        {
          id: 'r-dem-contours',
          label: 'Generate Contours from Elevation Grid...',
          onClick: () => {
            const preferredDem =
              (activeLayer?.elevationGrid ? activeLayer : null) ??
              layers.find((l) => l.kind === 'raster' && Boolean(l.elevationGrid)) ??
              null;
            setContourSourceLayerId(preferredDem?.id ?? null);
            setShowContourModal(true);
          },
        },
      ],
    },
    {
      id: 'terrain',
      label: 'Terrain',
      items: [
        {
          id: 't-vector-grid',
          label: 'Create Elevation Grid from 3D Vectors...',
          onClick: () => {
            setVectorGridInitialIds(null);
            setShowVectorGridModal(true);
          },
        },
        {
          id: 't-compare-dems',
          label: 'Terrain Comparison (Multi-DEM Min / Max Grid)...',
          onClick: () => setShowTerrainCompareModal(true),
        },
        {
          id: 't-contours',
          label: 'Contour Generator (Elevation Grids & USGS 3DEP)...',
          shortcut: 'Ctrl+Shift+C',
          onClick: () => {
            setContourSourceLayerId(activeLayer?.elevationGrid ? activeLayer.id : null);
            setShowContourModal(true);
          },
        },
        {
          id: 't-profile',
          label:
            activeTool === 'elevation-profile' || Boolean(profileLine) || profileLoading
              ? 'Clear Terrain Profile Line'
              : 'Terrain Elevation Profile Tool',
          shortcut: 'L',
          onClick: () => {
            if (activeTool === 'elevation-profile' || Boolean(profileLine) || profileLoading) {
              handleClearProfile();
            } else {
              setActiveTool('elevation-profile');
            }
          },
        },
        { id: 'div-t1', label: '', divider: true },
        { id: 't-3d', label: 'Open 3D Terrain View', shortcut: '3', onClick: () => setViewportMode('3d') },
        { id: 't-split', label: 'Open 2D + 3D Split View', onClick: () => setViewportMode('split') },
      ],
    },
    {
      id: 'mining',
      label: 'Mining',
      items: [
        {
          id: 'mn-drillholes',
          label: 'Drillhole Manager & Import (CSV / Collars / Assays)...',
          onClick: () => openMiningTab('drillholes'),
        },
        {
          id: 'mn-grids',
          label: 'Strata & Quality Attribute Grids (StrataCalc)...',
          onClick: () => openMiningTab('grids'),
        },
        {
          id: 'mn-xsec',
          label: 'Stratigraphic Cross-Section & Fence Diagram...',
          onClick: () => openMiningTab('cross-section'),
        },
        { id: 'div-mn1', label: '', divider: true },
        {
          id: 'mn-reserves',
          label: 'Multi-Seam Reserves & Strip Ratio Calculator...',
          onClick: () => openMiningTab('reserves'),
        },
        {
          id: 'mn-planning',
          label: 'Surface Pit, Underground Pillars & Timing Schedule...',
          onClick: () => openMiningTab('planning'),
        },
      ],
    },
    {
      id: 'export',
      label: 'Export',
      items: [
        { id: 'ex-print', label: 'Quick Map Layout / Print to PDF...', shortcut: 'Ctrl+P', onClick: () => setShowPrintModal(true) },
        { id: 'ex-formats', label: 'Export DXF / KMZ / GeoPackage / MBTiles / GeoTIFF / JGW...', onClick: () => setExportModalTab('formats') },
        { id: 'div-ex1', label: '', divider: true },
        { id: 'ex-web', label: 'Save Project for Web (Dropbox Manifest)...', onClick: () => setExportModalTab('web') },
        {
          id: 'ex-viewer',
          label: 'Preview in GitHub Pages Dropbox Viewer',
          onClick: () =>
            setWebViewerManifest(
              buildWebProjectManifest(projectName, settings.defaultCrs, center, zoom, currentViewBBox, layers)
            ),
        },
      ],
    },
    {
      id: 'tools',
      label: 'Tools',
      items: [
        { id: 'tl-dist', label: 'Measure Distance', shortcut: 'M', onClick: () => setActiveTool('measure-distance') },
        { id: 'tl-area', label: 'Measure Area', shortcut: 'Shift+M', onClick: () => setActiveTool('measure-area') },
        { id: 'tl-ident', label: 'Identify Feature Attributes', shortcut: 'I', onClick: () => setActiveTool('identify') },
        { id: 'div-tl1', label: '', divider: true },
        {
          id: 'tl-offline',
          label: 'Offline Mode (Local Tile Fallback)',
          checked: settings.offlineMode,
          onClick: () => setSettings((s) => ({ ...s, offlineMode: !s.offlineMode })),
        },
      ],
    },
    {
      id: 'settings',
      label: 'Settings',
      items: [
        { id: 'st-all', label: 'Preferences, CRS & Keyboard Shortcuts...', shortcut: 'Ctrl+,', onClick: () => setShowSettingsModal(true) },
        {
          id: 'st-units',
          label: `Switch Units to ${settings.units === 'imperial' ? 'Metric (m/ha)' : 'Imperial (ft/ac)'}`,
          onClick: () =>
            setSettings((s) => ({ ...s, units: s.units === 'imperial' ? 'metric' : 'imperial' })),
        },
      ],
    },
    {
      id: 'help',
      label: 'Help',
      items: [
        {
          id: 'hp-manual',
          label: 'User Manual & Reference Guide...',
          shortcut: 'F1',
          onClick: () => setHelpManualChapter('getting-started'),
        },
        {
          id: 'hp-dem-math',
          label: 'DEM Compare & Volume Calculations...',
          onClick: () => setHelpManualChapter('dem-compare'),
        },
        {
          id: 'hp-mining-geo',
          label: 'Mining Geology & Drillhole Formulas...',
          onClick: () => setHelpManualChapter('mining-geology'),
        },
        {
          id: 'hp-mining-calc',
          label: 'Mining Reserves, Pit & Pillar Math...',
          onClick: () => setHelpManualChapter('mining-reserves-planning'),
        },
        {
          id: 'hp-shortcuts',
          label: 'Keyboard Shortcuts & Revision Log...',
          onClick: () => setHelpManualChapter('shortcuts-reference'),
        },
        { id: 'div-hp1', label: '', divider: true },
        { id: 'hp-about', label: 'About TopoPress GIS & Windows Portable Builds', onClick: () => setShowAboutModal(true) },
      ],
    },
  ];

  const currentScale = zoomToScaleDenominator(center[1], zoom);
  const hasElevationGridLayer = useMemo(
    () => layers.some((l) => Boolean(l.elevationGrid)),
    [layers]
  );
  const elevDisplay =
    cursorElevM !== null && Number.isFinite(cursorElevM)
      ? settings.units === 'imperial'
        ? `${Math.round(cursorElevM * 3.28084).toLocaleString()} ft`
        : `${cursorElevM.toFixed(1)} m`
      : '—';

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-100 dark:bg-[#0c1015] text-slate-900 dark:text-slate-100">
      {/* Hidden native file inputs for local vector, DEM, MBTiles, JPG+JGW & project imports */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".geojson,.json,.kml,.kmz,.gpx,.csv,.tsv,.tif,.tiff,.geotiff,.tfw,.tifw,.asc,.grd,.dem,.xyz,.txt,.mbtiles,.jpg,.jpeg,.jgw,.jpgw,.jpegw,.png,.pgw,.pngw,.wld,.prj"
        onChange={handleLocalFileChange}
        className="hidden"
      />
      <input
        ref={projectInputRef}
        type="file"
        accept=".json"
        onChange={handleOpenProjectFile}
        className="hidden"
      />

      {/* 1. Windows-Style Desktop Menu Bar */}
      <MenuBar
        projectName={projectName}
        onRenameProject={handleRenameProject}
        theme={settings.theme}
        onToggleTheme={() =>
          setSettings((s) => ({ ...s, theme: s.theme === 'dark' ? 'light' : 'dark' }))
        }
        menus={menus}
      />

      {/* 2. Customizable GIS Toolbars */}
      <Toolbar
        activeTool={activeTool}
        viewportMode={viewportMode}
        settings={settings}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        selectedCount={selectedFeatureIds.size}
        hasProfile={Boolean(profileLine) || profileSamples.length > 0 || profileLoading}
        onSelectTool={setActiveTool}
        onClearProfile={handleClearProfile}
        onViewportModeChange={setViewportMode}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onImportFile={() => fileInputRef.current?.click()}
        onOpenOnlineCatalog={() => setShowOnlineModal(true)}
        onOpenContourModal={() => {
          setContourSourceLayerId(activeLayer?.elevationGrid ? activeLayer.id : null);
          setShowContourModal(true);
        }}
        onOpenTerrainCompare={() => setShowTerrainCompareModal(true)}
        onOpenMiningWorkbench={() => openMiningTab('drillholes')}
        onOpenPrintComposer={() => setShowPrintModal(true)}
        onOpenExportDialog={() => setExportModalTab('formats')}
        onOpenWebViewer={() =>
          setWebViewerManifest(
            buildWebProjectManifest(projectName, settings.defaultCrs, center, zoom, currentViewBBox, layers)
          )
        }
        onOpenSettings={() => setShowSettingsModal(true)}
        onOpenHelpManual={() => setHelpManualChapter('getting-started')}
        onToggleSnap={() => setSettings((s) => ({ ...s, snapEnabled: !s.snapEnabled }))}
        onToggleOffline={() => setSettings((s) => ({ ...s, offlineMode: !s.offlineMode }))}
        onZoomFullExtent={handleZoomFullExtent}
        onDeleteSelected={handleDeleteSelectedFeatures}
        onVectorOp={handleVectorOp}
      />

      {/* 3. Main Dockable GIS Workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Dock: Hierarchical Layer Manager (Collapsible & Resizable) */}
        {settings.docks.leftLayers ? (
          <>
            <LayerPanel
              width={settings.docks.leftLayersWidth}
              layers={layers}
              activeLayerId={activeLayerId}
              selectedLayerIds={selectedLayerIds}
              onSelectLayer={handleSelectLayer}
              onClearLayerSelection={handleClearLayerSelection}
              onToggleVisibility={handleToggleVisibility}
              onUpdateLayer={handleUpdateLayer}
              onReorderLayers={handleReorderLayers}
              onDeleteLayer={handleDeleteLayer}
              onZoomToLayer={handleZoomToLayer}
              onEditLayerProperties={(id) => {
                setActiveLayerId(id);
                setPropertiesLayerId(id);
              }}
              onExportLayer={handleExportSingleLayer}
              onExportMultipleLayers={handleExportMultipleLayers}
              onGenerateContoursFromDEM={(id) => {
                setContourSourceLayerId(id);
                setShowContourModal(true);
              }}
              onCreateElevationGridFromLayers={(ids) => {
                setVectorGridSession(null);
                setVectorGridInitialIds(ids);
                setShowVectorGridModal(true);
              }}
              onCropRasterLayer={(id) => {
                setCropRasterSession(null);
                setCropRasterInitialLayerId(id);
                setShowCropRasterModal(true);
              }}
              onClearLayerCropMask={handleClearLayerCropMask}
              onOpenAttributeTable={(id) => {
                setAttributeLayerId(id);
                setActiveLayerId(id);
                setSettings((s) => ({ ...s, docks: { ...s.docks, bottomAttributes: true } }));
              }}
              onOpenOnlineCatalog={() => setShowOnlineModal(true)}
              onImportFile={() => fileInputRef.current?.click()}
              onCollapse={() =>
                setSettings((s) => ({ ...s, docks: { ...s.docks, leftLayers: false } }))
              }
            />
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize Layers Panel"
              title="Drag to resize Layers panel"
              onMouseDown={(e) => startPanelResize('left', e)}
              className={`w-1.5 shrink-0 cursor-col-resize border-r border-slate-300 dark:border-slate-800 transition-colors ${
                resizingSide === 'left'
                  ? 'bg-emerald-500/60'
                  : 'bg-transparent hover:bg-emerald-500/40'
              }`}
            />
          </>
        ) : (
          <div className="w-7 shrink-0 flex flex-col items-center py-2 bg-slate-50 dark:bg-[#131922] border-r border-slate-300 dark:border-slate-800 select-none">
            <button
              type="button"
              onClick={() =>
                setSettings((s) => ({ ...s, docks: { ...s.docks, leftLayers: true } }))
              }
              title="Expand Layers Panel"
              className="p-1 rounded text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-200 dark:hover:bg-slate-800"
            >
              <PanelLeftOpen className="w-3.5 h-3.5" />
            </button>
            <span
              className="mt-3 text-[10px] font-semibold tracking-wider text-slate-500 dark:text-slate-400"
              style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}
            >
              Layers
            </span>
          </div>
        )}

        {/* Center Viewport + Bottom Attribute Dock (Supports Drag-and-Drop of MBTiles, JPG+JGW, DEMs, Vectors) */}
        <main
          className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden relative"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              if (!isWorkspaceFileDrag) setIsWorkspaceFileDrag(true);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsWorkspaceFileDrag(false);
            }
          }}
          onDrop={(e) => {
            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
              e.preventDefault();
              setIsWorkspaceFileDrag(false);
              void importLocalFiles(Array.from(e.dataTransfer.files));
            }
          }}
        >
          {isWorkspaceFileDrag && (
            <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-slate-950/75 backdrop-blur-[2px] border-2 border-dashed border-emerald-400 m-2 rounded-lg">
              <div className="rounded-md bg-slate-900/95 border border-emerald-500/60 px-6 py-4 text-center shadow-2xl">
                <div className="text-sm font-semibold text-emerald-300">
                  Drop GIS Files to Import
                </div>
                <div className="mt-1 text-xs text-slate-300">
                  GeoTIFF RGB / DEM (.tif, .tiff, .tfw, .prj) · MBTiles (.mbtiles) · Georeferenced Imagery (.jpg + .jgw, .png + .pgw) · ASCII DEM (.asc) · Vectors (.geojson, .kml, .kmz, .gpx)
                </div>
              </div>
            </div>
          )}
          <div className="flex-1 flex min-h-0 relative overflow-hidden">
            {/* 2D Map Viewport */}
            {(viewportMode === '2d' || viewportMode === 'split') && (
              <div
                className={`${
                  viewportMode === 'split'
                    ? 'w-1/2 border-r border-slate-300 dark:border-slate-700'
                    : 'w-full'
                } h-full relative`}
              >
                <MapCanvas2D
                  layers={layers}
                  activeLayerId={activeLayerId}
                  selectedFeatureIds={selectedFeatureIds}
                  center={center}
                  zoom={zoom}
                  crs={settings.defaultCrs}
                  units={settings.units}
                  activeTool={activeTool}
                  isDarkTheme={settings.theme === 'dark'}
                  offlineMode={settings.offlineMode}
                  snapEnabled={settings.snapEnabled}
                  snapTolerancePx={settings.snapTolerancePx}
                  showGraticule={settings.showGraticule}
                  showScaleBar={settings.showScaleBar}
                  showNorthArrow={settings.showNorthArrow}
                  profileLine={profileLine}
                  profilePoints={profilePoints}
                  hoveredProfilePoint={hoveredProfilePoint}
                  contourBBoxPreview={contourDrawnBBox}
                  canvasExportRef={canvasExportRef}
                  onCenterZoomChange={(c, z) => {
                    setCenter(c);
                    setZoom(z);
                  }}
                  onCursorMove={(c, elev) => {
                    setCursorCoord(c);
                    setCursorElevM(elev);
                  }}
                  onSelectFeatures={(ids, lyrId) => {
                    setSelectedFeatureIds(new Set(ids));
                    if (lyrId) setActiveLayerId(lyrId);
                    if (activeTool === 'identify') {
                      setShowIdentifyPopup(ids.length > 0);
                      if (ids.length > 0 && settings.docks.rightInspector) {
                        setInspectorTabRequest((prev) => ({
                          tab: 'feature',
                          nonce: (prev?.nonce ?? 0) + 1,
                        }));
                      }
                    } else if (ids.length > 0 && activeTool === 'select' && settings.docks.rightInspector) {
                      setInspectorTabRequest((prev) => ({
                        tab: 'feature',
                        nonce: (prev?.nonce ?? 0) + 1,
                      }));
                    }
                  }}
                  onAddFeature={handleAddFeature}
                  onStartVertexEdit={handleStartVertexEdit}
                  onUpdateFeatureVertex={handleUpdateFeatureVertex}
                  onInsertFeatureVertex={handleInsertFeatureVertex}
                  onDeleteFeatureVertex={handleDeleteFeatureVertex}
                  onFinishVertexEdit={handleFinishVertexEdit}
                  onSplitLineAt={handleSplitLineAt}
                  onProfileLineComplete={(start, end) => {
                    profileAbortRef.current?.abort();
                    const controller = new AbortController();
                    profileAbortRef.current = controller;

                    setProfileLine([start, end]);
                    setProfilePoints([]);
                    setHoveredProfilePoint(null);
                    setShowProfileWindow(false);
                    setProfileLoading(true);
                    setActiveTool('pan');

                    computeElevationProfileLive(
                      start,
                      end,
                      80,
                      settings.offlineMode,
                      controller.signal
                    ).then(({ samples, source, resolutionLabel }) => {
                      if (controller.signal.aborted) return;
                      setProfileLoading(false);
                      setProfileSamples(samples);
                      setProfileSourceLabel(resolutionLabel);
                      setShowProfileWindow(true);
                      notify(
                        source === 'USGS-3DEP-1m-Live'
                          ? `Loaded live ${resolutionLabel} terrain profile`
                          : 'Loaded terrain profile (offline fallback)'
                      );
                    });
                  }}
                  onContourBBoxComplete={(bbox) => {
                    setContourDrawnBBox(bbox);
                    setActiveTool('pan');
                    setShowContourModal(true);
                  }}
                  onOfflineTileFallbackNotice={setFailedTilesCount}
                />
              </div>
            )}

            {/* 3D Terrain & Globe Viewport */}
            {(viewportMode === '3d' || viewportMode === 'split') && (
              <div className={`${viewportMode === 'split' ? 'w-1/2' : 'w-full'} h-full relative`}>
                <TerrainViewport3D
                  projectName={projectName}
                  layers={layers}
                  center={center}
                  zoom={zoom}
                  isDarkTheme={settings.theme === 'dark'}
                  offlineMode={settings.offlineMode}
                  verticalExaggeration={verticalExaggeration}
                  onVerticalExaggerationChange={setVerticalExaggeration}
                  bookmarks={bookmarks}
                  activeBookmark={activeBookmark}
                  profileLine={profileLine}
                  profilePoints={profilePoints}
                  hoveredProfilePoint={hoveredProfilePoint}
                  onSelectBookmark={(bm) => {
                    setActiveBookmark(bm);
                    setCenter(bm.center);
                    setZoom(bm.zoom);
                  }}
                  onNotify={notify}
                />
              </div>
            )}

            {/* Subtle Action Toast / Profile Sampling Indicator */}
            {profileLoading ? (
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 px-3.5 py-1.5 rounded bg-slate-900/95 text-slate-100 border border-sky-500/60 text-xs font-medium shadow-lg flex items-center gap-2">
                <span>Sampling live USGS 3DEP 1m DEM along profile line...</span>
              </div>
            ) : (
              toast && (
                <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 px-3.5 py-1.5 rounded bg-slate-900/95 text-slate-100 border border-emerald-500/60 text-xs font-medium shadow-lg">
                  {toast}
                </div>
              )
            )}
          </div>

          {/* Bottom Dock: Attribute Table */}
          {settings.docks.bottomAttributes && (
            <AttributeTableDock
              layer={attributeLayer}
              units={settings.units}
              selectedFeatureIds={selectedFeatureIds}
              onSelectFeature={(id) => setSelectedFeatureIds(new Set([id]))}
              onUpdateFeatureProperty={handleUpdateFeatureProperty}
              onAddFeatureProperty={handleAddFeatureProperty}
              onDeleteFeatureProperty={handleDeleteFeatureProperty}
              onClose={() =>
                setSettings((s) => ({ ...s, docks: { ...s.docks, bottomAttributes: false } }))
              }
            />
          )}
        </main>

        {/* Right Dock: Symbology, Shaders, Feature Inspector, Terrain Profile & Offline Cache (Collapsible & Resizable) */}
        {settings.docks.rightInspector ? (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize Inspector Panel"
              title="Drag to resize Inspector panel"
              onMouseDown={(e) => startPanelResize('right', e)}
              className={`w-1.5 shrink-0 cursor-col-resize border-l border-slate-300 dark:border-slate-800 transition-colors ${
                resizingSide === 'right'
                  ? 'bg-emerald-500/60'
                  : 'bg-transparent hover:bg-emerald-500/40'
              }`}
            />
            <InspectorPanel
              width={settings.docks.rightInspectorWidth}
              activeLayer={activeLayer}
              selectedFeature={selectedFeatureInfo}
              requestedTab={inspectorTabRequest}
              bookmarks={bookmarks}
              profileSamples={profileSamples}
              units={settings.units}
              offlineMode={settings.offlineMode}
              cacheDirectory={settings.cacheDirectory}
              onUpdateLayer={handleUpdateLayer}
              onSelectBookmark={(bm) => {
                setActiveBookmark(bm);
                setCenter(bm.center);
                setZoom(bm.zoom);
              }}
              onAddBookmark={handleAddBookmark}
              onDeleteBookmark={handleDeleteBookmark}
              onStartProfileTool={() => setActiveTool('elevation-profile')}
              onOpenProfileWindow={() => setShowProfileWindow(true)}
              onClearProfile={handleClearProfile}
              onOpenAttributeTable={() => {
                if (selectedFeatureInfo?.layer.id) {
                  setAttributeLayerId(selectedFeatureInfo.layer.id);
                  setActiveLayerId(selectedFeatureInfo.layer.id);
                }
                setSettings((s) => ({ ...s, docks: { ...s.docks, bottomAttributes: true } }));
              }}
              onUpdateFeatureProperty={handleUpdateFeatureProperty}
              onAddFeatureProperty={handleAddFeatureProperty}
              onDeleteFeatureProperty={handleDeleteFeatureProperty}
              activeTool={activeTool}
              onSelectTool={setActiveTool}
              onDeleteSelected={handleDeleteSelectedFeatures}
              onVectorOp={handleVectorOp}
              onToggleOffline={() => setSettings((s) => ({ ...s, offlineMode: !s.offlineMode }))}
              onCollapse={() =>
                setSettings((s) => ({ ...s, docks: { ...s.docks, rightInspector: false } }))
              }
            />
          </>
        ) : (
          <div className="w-7 shrink-0 flex flex-col items-center py-2 bg-slate-50 dark:bg-[#131922] border-l border-slate-300 dark:border-slate-800 select-none">
            <button
              type="button"
              onClick={() =>
                setSettings((s) => ({ ...s, docks: { ...s.docks, rightInspector: true } }))
              }
              title="Expand Inspector Panel (Style / Inspect / Terrain / Offline)"
              className="p-1 rounded text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-200 dark:hover:bg-slate-800"
            >
              <PanelRightOpen className="w-3.5 h-3.5" />
            </button>
            <span
              className="mt-3 text-[10px] font-semibold tracking-wider text-slate-500 dark:text-slate-400"
              style={{ writingMode: 'vertical-rl' }}
            >
              Inspector
            </span>
          </div>
        )}
      </div>

      {/* 4. Functional GIS Coordinate & CRS Footer Bar */}
      <footer className="h-7 px-3 flex items-center justify-between gap-4 bg-slate-100 dark:bg-[#10151d] border-t border-slate-300 dark:border-slate-800 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300 select-none shrink-0">
        <div className="flex items-center gap-4 min-w-0">
          <span className="truncate">
            Coord: {formatCoordinate(cursorCoord, settings.defaultCrs)}
          </span>
          {hasElevationGridLayer && (
            <>
              <span aria-hidden="true" className="text-slate-400">
                ·
              </span>
              <span className="whitespace-nowrap">Elev: {elevDisplay}</span>
            </>
          )}
          <span aria-hidden="true" className="text-slate-400">
            ·
          </span>
          <span className="whitespace-nowrap">Zoom: {zoom.toFixed(2)}</span>
          <span aria-hidden="true" className="text-slate-400 hidden md:inline">
            ·
          </span>
          <span className="hidden md:inline whitespace-nowrap">
            Scale 1:{currentScale.toLocaleString()}
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {(settings.offlineMode || failedTilesCount > 0) && (
            <span className="text-amber-600 dark:text-amber-400 whitespace-nowrap">
              {settings.offlineMode
                ? 'Offline Fallback Active'
                : `Fallback Terrain (${failedTilesCount} tiles unavailable)`}
            </span>
          )}
          <button
            type="button"
            onClick={() => setShowSettingsModal(true)}
            title="Change Project CRS / Projection"
            className="text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap font-semibold"
          >
            {settings.defaultCrs}
          </button>
        </div>
      </footer>

      {/* Floating Draggable Terrain Elevation Profile Popup Window */}
      {showProfileWindow && profileSamples.length >= 2 && (
        <TerrainProfileModal
          projectName={projectName}
          samples={profileSamples}
          points={profilePoints}
          hoveredPoint={hoveredProfilePoint}
          units={settings.units}
          crs={settings.defaultCrs}
          sourceLabel={profileSourceLabel}
          onHoverPointChange={setHoveredProfilePoint}
          onAddPoint={(pt) => setProfilePoints((prev) => [...prev, pt])}
          onRenamePoint={(id, name) =>
            setProfilePoints((prev) => prev.map((p) => (p.id === id ? { ...p, name } : p)))
          }
          onDeletePoint={(id) => setProfilePoints((prev) => prev.filter((p) => p.id !== id))}
          onClearPoints={() => setProfilePoints([])}
          onSavePointsAsLayer={handleSaveProfilePointsAsLayer}
          onStartNewProfile={() => {
            setShowProfileWindow(false);
            setActiveTool('elevation-profile');
            notify('Click two points on the 2D map to draw a new terrain profile');
          }}
          onClearProfile={handleClearProfile}
          onClose={() => {
            setHoveredProfilePoint(null);
            setShowProfileWindow(false);
          }}
        />
      )}

      {/* Floating Draggable Feature Identify Popup (works even when Inspector is collapsed) */}
      {showIdentifyPopup && selectedFeatureInfo && (
        <FeatureIdentifyPopup
          layer={selectedFeatureInfo.layer}
          feature={selectedFeatureInfo.feature}
          units={settings.units}
          crs={settings.defaultCrs}
          onUpdateFeatureProperty={handleUpdateFeatureProperty}
          onAddFeatureProperty={handleAddFeatureProperty}
          onDeleteFeatureProperty={handleDeleteFeatureProperty}
          onOpenAttributeTable={() => {
            setAttributeLayerId(selectedFeatureInfo.layer.id);
            setActiveLayerId(selectedFeatureInfo.layer.id);
            setSettings((s) => ({ ...s, docks: { ...s.docks, bottomAttributes: true } }));
          }}
          onClose={() => setShowIdentifyPopup(false)}
        />
      )}

      {/* Layer Properties Modal (opened via Layer Right-Click Menu) */}
      {propertiesLayerId &&
        (() => {
          const targetLayer = layers.find((l) => l.id === propertiesLayerId);
          if (!targetLayer) return null;
          return (
            <LayerPropertiesModal
              layer={targetLayer}
              onSave={(id, patch) => {
                handleUpdateLayer(id, patch);
                notify(`Updated properties for "${patch.name ?? targetLayer.name}"`);
              }}
              onOpenAttributeTable={(id) => {
                setAttributeLayerId(id);
                setActiveLayerId(id);
                setSettings((s) => ({ ...s, docks: { ...s.docks, bottomAttributes: true } }));
              }}
              onClose={() => setPropertiesLayerId(null)}
            />
          );
        })()}

      {/* Modals */}
      {tiffImportQueue[tiffQueueIndex] && (
        <TiffImportModal
          key={`${tiffImportQueue[tiffQueueIndex].fileName}-${tiffQueueIndex}`}
          inspection={tiffImportQueue[tiffQueueIndex]}
          queueIndex={tiffQueueIndex}
          queueTotal={tiffImportQueue.length}
          projectCrs={settings.defaultCrs}
          units={settings.units}
          currentViewBBox={currentViewBBox}
          customCrsList={customCrsList}
          onImported={(layer, zoomToBounds, summary) => {
            commitLayers((prev) => [layer, ...prev]);
            setActiveLayerId(layer.id);
            if (zoomToBounds) {
              fitToBBox(zoomToBounds);
            }
            notify(summary);
            if (tiffQueueIndex + 1 < tiffImportQueue.length) {
              setTiffQueueIndex((idx) => idx + 1);
            } else {
              setTiffImportQueue([]);
              setTiffQueueIndex(0);
            }
          }}
          onSkipOrClose={() => {
            if (tiffQueueIndex + 1 < tiffImportQueue.length) {
              setTiffQueueIndex((idx) => idx + 1);
            } else {
              setTiffImportQueue([]);
              setTiffQueueIndex(0);
            }
          }}
        />
      )}

      {showContourModal && (
        <ContourModal
          layers={layers}
          selectedFeatureIds={selectedFeatureIds}
          currentViewBBox={currentViewBBox}
          drawnBBox={contourDrawnBBox}
          offlineMode={settings.offlineMode}
          defaultUnit={settings.units === 'imperial' ? 'ft' : 'm'}
          initialCropMaskId={pendingCropMaskId}
          initialSourceLayerId={contourSourceLayerId}
          onChangeSourceLayerId={setContourSourceLayerId}
          onRequestDrawBBox={() => {
            setShowContourModal(false);
            setActiveTool('contour-bbox');
            notify('Drag a rectangle on the 2D map to set the contour extraction area');
          }}
          onRequestDrawCropPolygon={() => {
            setShowContourModal(false);
            setCropDrawReturnTo('contour');
            setViewportMode((m) => (m === '3d' ? '2d' : m));
            setActiveTool('draw-polygon');
            notify('Click vertices on the 2D map to draw your crop polygon, then double-click to finish');
          }}
          onAddContourLayer={(layer, summary) => {
            commitLayers((prev) => [layer, ...prev]);
            setActiveLayerId(layer.id);
            setContourDrawnBBox(null);
            setPendingCropMaskId(null);
            setContourSourceLayerId(null);
            notify(summary);
          }}
          onClose={() => {
            setShowContourModal(false);
            setPendingCropMaskId(null);
            setContourSourceLayerId(null);
          }}
        />
      )}

      {showTerrainCompareModal && (
        <TerrainCompareModal
          layers={layers}
          selectedFeatureIds={selectedFeatureIds}
          currentViewBBox={currentViewBBox}
          units={settings.units}
          offlineMode={settings.offlineMode}
          initialCropMaskId={pendingCropMaskId}
          persistedEntries={compareSessionEntries}
          onPersistEntries={setCompareSessionEntries}
          onRequestDrawCropPolygon={() => {
            setShowTerrainCompareModal(false);
            setCropDrawReturnTo('compare');
            setViewportMode((m) => (m === '3d' ? '2d' : m));
            setActiveTool('draw-polygon');
            notify('Click vertices on the 2D map to draw your crop polygon, then double-click to finish');
          }}
          onAddLayers={(newLayers, zoomToBBox, toastMsg) => {
            if (newLayers.length === 0) return;
            commitLayers((prev) => [...newLayers, ...prev]);
            setActiveLayerId(newLayers[0].id);
            if (zoomToBBox) {
              fitToBBox(zoomToBBox);
            }
            if (toastMsg) notify(toastMsg);
          }}
          onClose={() => {
            setShowTerrainCompareModal(false);
            setPendingCropMaskId(null);
          }}
        />
      )}

      {showRasterCalcModal && (
        <RasterCalculatorModal
          layers={layers}
          selectedFeatureIds={selectedFeatureIds}
          currentViewBBox={currentViewBBox}
          units={settings.units}
          offlineMode={settings.offlineMode}
          initialCropMaskId={pendingCropMaskId}
          persistedSession={rasterCalcSession}
          onPersistSession={setRasterCalcSession}
          onRequestDrawCropPolygon={() => {
            setShowRasterCalcModal(false);
            setCropDrawReturnTo('raster-calc');
            setViewportMode((m) => (m === '3d' ? '2d' : m));
            setActiveTool('draw-polygon');
            notify(
              'Click vertices on the 2D map to draw your Raster Calculator crop polygon, then double-click to finish'
            );
          }}
          onAddLayers={(newLayers, zoomToBBox, toastMsg) => {
            if (newLayers.length === 0) return;
            commitLayers((prev) => [...newLayers, ...prev]);
            setActiveLayerId(newLayers[0].id);
            if (zoomToBBox) {
              fitToBBox(zoomToBBox);
            }
            if (toastMsg) notify(toastMsg);
          }}
          onClose={() => {
            setShowRasterCalcModal(false);
            setPendingCropMaskId(null);
          }}
        />
      )}

      {showVectorGridModal && (
        <VectorElevationGridModal
          layers={layers}
          panelSelectedLayerIds={selectedLayerIds}
          selectedFeatureIds={selectedFeatureIds}
          currentViewBBox={currentViewBBox}
          units={settings.units}
          initialLayerIds={vectorGridInitialIds}
          initialCropMaskId={pendingCropMaskId}
          persistedSession={vectorGridSession}
          onPersistSession={setVectorGridSession}
          onRequestDrawCropPolygon={() => {
            setShowVectorGridModal(false);
            setCropDrawReturnTo('vector-grid');
            setViewportMode((m) => (m === '3d' ? '2d' : m));
            setActiveTool('draw-polygon');
            notify(
              'Click vertices on the 2D map to draw your Elevation Grid crop polygon, then double-click to finish'
            );
          }}
          onCreatedLayers={(newLayers, zoomBBox, summary) => {
            if (newLayers.length === 0) return;
            commitLayers((prev) => [...newLayers, ...prev]);
            setActiveLayerId(newLayers[newLayers.length - 1].id);
            if (zoomBBox) {
              fitToBBox(zoomBBox);
            }
            notify(summary);
            setShowVectorGridModal(false);
            setPendingCropMaskId(null);
            setVectorGridInitialIds(null);
          }}
          onClose={() => {
            setShowVectorGridModal(false);
            setPendingCropMaskId(null);
            setVectorGridInitialIds(null);
          }}
        />
      )}

      {showCropRasterModal && (
        <CropRasterModal
          layers={layers}
          activeLayerId={activeLayerId}
          selectedFeatureIds={selectedFeatureIds}
          units={settings.units}
          initialSourceLayerId={cropRasterInitialLayerId}
          initialCropMaskId={pendingCropMaskId}
          persistedSession={cropRasterSession}
          onPersistSession={setCropRasterSession}
          onRequestDrawCropPolygon={() => {
            setShowCropRasterModal(false);
            setCropDrawReturnTo('crop-raster');
            setViewportMode((m) => (m === '3d' ? '2d' : m));
            setActiveTool('draw-polygon');
            notify(
              'Click vertices on the 2D map to draw your raster crop polygon, then double-click to finish'
            );
          }}
          onApplyCroppedLayer={(result, opts) => {
            if (opts.outputMode === 'in-place') {
              commitLayers((prev) =>
                prev.map((l) => (l.id === opts.sourceLayerId ? result.layer : l))
              );
            } else {
              commitLayers((prev) => {
                const idx = prev.findIndex((l) => l.id === opts.sourceLayerId);
                const updated = opts.hideOriginal
                  ? prev.map((l) => (l.id === opts.sourceLayerId ? { ...l, visible: false } : l))
                  : [...prev];
                if (idx >= 0) {
                  updated.splice(idx, 0, result.layer);
                  return updated;
                }
                return [result.layer, ...updated];
              });
            }
            setActiveLayerId(result.layer.id);
            if (opts.zoomToCropped && result.zoomBBox) {
              fitToBBox(result.zoomBBox);
            }
            notify(result.summary);
            setShowCropRasterModal(false);
            setPendingCropMaskId(null);
            setCropRasterInitialLayerId(null);
            setCropRasterSession(null);
          }}
          onClose={() => {
            setShowCropRasterModal(false);
            setPendingCropMaskId(null);
            setCropRasterInitialLayerId(null);
          }}
        />
      )}

      {showBufferModal && (
        <BufferModal
          layers={layers}
          activeLayerId={activeLayerId}
          selectedFeatureIds={selectedFeatureIds}
          units={settings.units}
          onApply={handleApplyBuffer}
          onClose={() => setShowBufferModal(false)}
        />
      )}

      {showMiningModal && (
        <MiningGeologyModal
          layers={layers}
          selectedFeatureIds={selectedFeatureIds}
          mapCenter={center}
          projectCrs={settings.defaultCrs}
          customCrsList={customCrsList}
          units={settings.units}
          dataset={miningDataset}
          initialTab={miningInitialTab}
          initialCropMaskId={pendingCropMaskId}
          persistedSession={miningSession}
          onPersistSession={setMiningSession}
          onDatasetChange={(next) => {
            setMiningDataset(next);
          }}
          onRequestDrawCropPolygon={(returnTab) => {
            setMiningInitialTab(returnTab);
            setMiningSession((prev) => (prev ? { ...prev, activeTab: returnTab } : null));
            setShowMiningModal(false);
            setCropDrawReturnTo('mining-geology');
            setViewportMode((m) => (m === '3d' ? '2d' : m));
            setActiveTool('draw-polygon');
            notify(
              'Click vertices on the 2D map to draw your mine permit / reserve boundary polygon, then double-click to finish'
            );
          }}
          onAddLayers={(newLayers, zoomBBox, summary) => {
            if (newLayers.length === 0) return;
            commitLayers((prev) => [...newLayers, ...prev]);
            setActiveLayerId(newLayers[0].id);
            if (zoomBBox) {
              fitToBBox(zoomBBox);
            }
            if (summary) {
              notify(summary);
            }
          }}
          onClose={() => {
            setShowMiningModal(false);
            setPendingCropMaskId(null);
          }}
        />
      )}

      {showOnlineModal && (
        <OnlineLayersModal
          onAddLayer={(layer) => {
            const isTransparentOverlay =
              layer.metadata?.fallbackStyle === 'labels-overlay' ||
              layer.metadata?.fallbackStyle === 'contours-overlay';
            commitLayers((prev) =>
              isTransparentOverlay
                ? [layer, ...prev]
                : [...prev.slice(0, Math.max(0, prev.length - 1)), layer, ...prev.slice(-1)]
            );
            setActiveLayerId(layer.id);
            notify(`Added online layer "${layer.name}"`);
          }}
          onClose={() => setShowOnlineModal(false)}
        />
      )}

      {showPrintModal && (
        <PrintComposerModal
          projectName={projectName}
          layers={layers}
          center={center}
          zoom={zoom}
          crs={settings.defaultCrs}
          units={settings.units}
          offlineMode={settings.offlineMode}
          onClose={() => setShowPrintModal(false)}
        />
      )}

      {exportModalTab && (
        <ExportDialogModal
          projectName={projectName}
          layers={layers}
          selectedLayerIds={selectedLayerIds}
          selectedFeatureIds={selectedFeatureIds}
          center={center}
          zoom={zoom}
          bbox={currentViewBBox}
          crs={settings.defaultCrs}
          units={settings.units}
          isDarkTheme={settings.theme === 'dark'}
          offlineMode={settings.offlineMode}
          canvasExportRef={canvasExportRef}
          initialTab={exportModalTab}
          initialFormat={exportReturnFormat}
          initialCropMaskId={pendingCropMaskId}
          onRequestDrawCropPolygon={(currentFormat) => {
            setExportReturnFormat(currentFormat);
            setExportModalTab(null);
            setCropDrawReturnTo('export');
            setViewportMode((m) => (m === '3d' ? '2d' : m));
            setActiveTool('draw-polygon');
            notify('Click vertices on the 2D map to draw your raster export crop polygon, then double-click to finish');
          }}
          onPreviewInWebViewer={(manifest) => {
            setExportModalTab(null);
            setPendingCropMaskId(null);
            setWebViewerManifest(manifest);
          }}
          onClose={() => {
            setExportModalTab(null);
            setPendingCropMaskId(null);
          }}
        />
      )}

      {showSettingsModal && (
        <SettingsModal
          settings={settings}
          customCrsList={customCrsList}
          onSaveSettings={(next) => {
            setSettings(next);
            notify('Saved application settings & CRS preferences');
          }}
          onAddCustomCrs={(crs) => {
            setCustomCrsList((prev) => [...prev, crs]);
            notify(`Registered custom CRS ${crs.code}`);
          }}
          onClose={() => setShowSettingsModal(false)}
        />
      )}

      {webViewerManifest && (
        <WebViewerModal
          initialManifest={webViewerManifest}
          onClose={() => setWebViewerManifest(null)}
        />
      )}

      {showSaveProjectModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowSaveProjectModal(false);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const finalName = saveProjectNameDraft.trim() || projectName;
              setShowSaveProjectModal(false);
              performSaveProjectFile(finalName);
            }}
            className="w-full max-w-md rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 p-5 space-y-4 text-xs shadow-2xl"
          >
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Save TopoPress Project
              </h2>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Name your project before downloading the project file.
              </p>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="save-project-name-input"
                className="block text-[11px] font-semibold text-slate-700 dark:text-slate-200"
              >
                Project Name
              </label>
              <input
                id="save-project-name-input"
                type="text"
                autoFocus
                value={saveProjectNameDraft}
                onChange={(e) => setSaveProjectNameDraft(e.target.value)}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setShowSaveProjectModal(false);
                }}
                placeholder="e.g. North Ridge Survey 2026"
                className="w-full px-2.5 py-2 text-xs rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500"
              />
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                File:{' '}
                <span className="text-emerald-700 dark:text-emerald-400">
                  {projectSlugFromName(saveProjectNameDraft.trim() || projectName)}.topopress-project.json
                </span>
              </div>
            </div>

            <div className="rounded bg-slate-100 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 px-3 py-2 text-[11px] font-mono text-slate-600 dark:text-slate-400">
              {layers.length} {layers.length === 1 ? 'layer' : 'layers'} · {bookmarks.length}{' '}
              {bookmarks.length === 1 ? 'bookmark' : 'bookmarks'} · {settings.defaultCrs}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowSaveProjectModal(false)}
                className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
              >
                Save Project
              </button>
            </div>
          </form>
        </div>
      )}

      {helpManualChapter && (
        <HelpManualModal
          initialChapterId={helpManualChapter}
          onClose={() => setHelpManualChapter(null)}
        />
      )}

      {showAboutModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 p-5 space-y-3 text-xs shadow-2xl">
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              TopoPress GIS — Cross-Platform Desktop Cartography
            </h2>
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              Modeled after QGIS and Global Mapper with a modular TypeScript desktop architecture
              (Electron + React + Three.js), pluggable GDAL/OGR/PROJ/MBTiles adapters, USGS 1m 3DEP
              contour generation, print-ready PDF composer, and a companion GitHub Pages Dropbox web viewer.
            </p>
            <div className="p-3 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[11px] space-y-1 text-slate-700 dark:text-slate-300">
              <div>Windows Portable Workflow: .github/workflows/build-windows.yml</div>
              <div>Packaging Target: User-space NSIS .exe + Portable .exe + Extracted ZIP (asInvoker, no admin)</div>
              <div>Companion Viewer Workflow: .github/workflows/deploy-viewer.yml (/web-viewer)</div>
            </div>
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setShowAboutModal(false)}
                className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
