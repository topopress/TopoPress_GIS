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
import { computeElevationProfileLive, sampleSyntheticElevationM } from './gis/elevation';
import {
  bufferFeature,
  clipFeaturesToBBox,
  computeFeaturesBBox,
  dissolveFeatures,
  mergeFeatures,
  simplifyFeature,
  splitLineFeatureAtPoint,
} from './gis/geoprocessing';
import {
  buildWebProjectManifest,
  exportKMZBlob,
  layersToKML,
  layerToCSVWKT,
  layerToGeoJSON,
  parseImportedKMZFile,
  parseImportedVectorFile,
  triggerBrowserDownload,
} from './gis/formats';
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
  createDEMLayerFromGrid,
  elevationGridToASCIIGrid,
  elevationGridToGeoTIFFBlob,
  parseDEMFile,
} from './gis/demCompare';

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
  const [settings, setSettings] = useState<AppSettings>(loadSavedSettings);
  const [customCrsList, setCustomCrsList] = useState<CRSDefinition[]>([]);

  // Layer stack + Undo/Redo history (starts clean with no preloaded datasets)
  const [layers, setLayers] = useState<GISLayer[]>([]);
  const [undoStack, setUndoStack] = useState<GISLayer[][]>([]);
  const [redoStack, setRedoStack] = useState<GISLayer[][]>([]);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);

  const [activeLayerId, setActiveLayerId] = useState<string | null>(null);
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
  const [cursorElevM, setCursorElevM] = useState<number>(() =>
    sampleSyntheticElevationM(DEFAULT_MAP_CENTER[0], DEFAULT_MAP_CENTER[1])
  );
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
  const [showTerrainCompareModal, setShowTerrainCompareModal] = useState(false);
  const [compareSessionEntries, setCompareSessionEntries] = useState<CompareSessionEntry[]>([]);
  const [cropDrawReturnTo, setCropDrawReturnTo] = useState<'compare' | 'contour' | 'export' | null>(null);
  const [exportReturnFormat, setExportReturnFormat] = useState<ExportFormatId>('jpg-jgw');
  const [pendingCropMaskId, setPendingCropMaskId] = useState<string | null>(null);
  const [showOnlineModal, setShowOnlineModal] = useState(false);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [exportModalTab, setExportModalTab] = useState<'formats' | 'web' | null>(null);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [webViewerManifest, setWebViewerManifest] = useState<WebProjectManifest | null>(null);
  const [showAboutModal, setShowAboutModal] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const canvasExportRef = useRef<HTMLCanvasElement | null>(null);
  const profileAbortRef = useRef<AbortController | null>(null);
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

  const handleDeleteLayer = (id: string) => {
    commitLayers((prev) => prev.filter((l) => l.id !== id));
    if (activeLayerId === id) setActiveLayerId(null);
    notify('Removed layer');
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
      notify(`Added ${feature.geometry.type} to layer`);
      return;
    }

    const gType = feature.geometry.type;
    const color = gType === 'Point' ? '#f59e0b' : gType === 'LineString' ? '#38bdf8' : '#10b981';
    const newLayer: GISLayer = {
      id: `digitized-${Date.now()}`,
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
    notify(`Created "${newLayer.name}" and added ${gType}`);
  };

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
              return { ...f, geometry: { type: 'LineString', coordinates: coords } };
            }
            const rings = (f.geometry.coordinates as LonLat[][]).map((r) => [...r]);
            if (rings[0]) {
              rings[0][vertexIdx] = newCoord;
              if (vertexIdx === 0 && rings[0].length > 1) rings[0][rings[0].length - 1] = newCoord;
            }
            return { ...f, geometry: { type: 'Polygon', coordinates: rings } };
          }),
        };
      })
    );
  };

  const handleSplitLineAt = (layerId: string, featureId: string, clickCoord: LonLat) => {
    const targetLayer = layers.find((l) => l.id === layerId);
    const feat = targetLayer?.features?.find((f) => f.id === featureId);
    if (!feat) return;
    const split = splitLineFeatureAtPoint(feat, clickCoord);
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

  // Vector Geoprocessing Suite (Buffer, Simplify, Merge, Dissolve, Clip)
  const handleVectorOp = (op: 'buffer' | 'simplify' | 'merge' | 'dissolve' | 'clip') => {
    const target =
      (activeLayer?.kind === 'vector' ? activeLayer : null) ??
      layers.find((l) => l.kind === 'vector' && l.visible);
    if (!target || !target.features || target.features.length === 0) {
      notify('Select a vector layer with features first.');
      return;
    }

    const selectedSubset = target.features.filter((f) => selectedFeatureIds.has(f.id));
    const workingSet = selectedSubset.length > 0 ? selectedSubset : target.features;

    if (op === 'buffer') {
      const buffered = workingSet.map((f) => bufferFeature(f, 150));
      const newLayer: GISLayer = {
        id: `buf-${Date.now()}`,
        name: `${target.name} (150m Buffer)`,
        kind: 'vector',
        group: 'Analysis Outputs',
        visible: true,
        opacity: 0.7,
        blendMode: 'source-over',
        crs: target.crs,
        format: 'Derived Buffer',
        geometryType: 'Polygon',
        features: buffered,
        symbology: {
          mode: 'single',
          strokeColor: '#06b6d4',
          fillColor: '#06b6d4',
          fillOpacity: 0.22,
          strokeWidth: 1.8,
          pointRadius: 4,
          rules: [],
        },
      };
      commitLayers((prev) => [newLayer, ...prev]);
      setActiveLayerId(newLayer.id);
      notify(`Created 150m buffer layer (${buffered.length} polygons)`);
    } else if (op === 'simplify') {
      commitLayers((prev) =>
        prev.map((l) =>
          l.id === target.id
            ? { ...l, features: (l.features ?? []).map((f) => simplifyFeature(f, 45)) }
            : l
        )
      );
      notify(`Simplified vertices on "${target.name}" (Douglas-Peucker 45m)`);
    } else if (op === 'dissolve') {
      const groupField = target.symbology?.field;
      const dissolved = dissolveFeatures(workingSet, groupField);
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
      const merged = mergeFeatures(workingSet);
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

  // File Import handler (Vector: GeoJSON, KML, KMZ, GPX, CSV/WKT + DEM Rasters: GeoTIFF, ASC, DEM, XYZ)
  const handleLocalFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;

    const importedLayers: GISLayer[] = [];
    const errors: string[] = [];
    const demExts = new Set(['tif', 'tiff', 'geotiff', 'asc', 'grd', 'dem', 'xyz', 'txt']);

    for (const file of files) {
      try {
        const lower = file.name.toLowerCase();
        const ext = lower.split('.').pop() ?? '';
        if (demExts.has(ext)) {
          const grid = await parseDEMFile(file, 'auto', currentViewBBox);
          const cleanName = file.name.replace(/\.[^.]+$/, '');
          importedLayers.push(
            createDEMLayerFromGrid(cleanName, `${ext.toUpperCase()} DEM`, grid, 'hypsometric', 'Imported DEMs')
          );
        } else {
          const layer = lower.endsWith('.kmz')
            ? await parseImportedKMZFile(file.name, await file.arrayBuffer())
            : parseImportedVectorFile(file.name, await file.text());
          importedLayers.push(layer);
        }
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : 'Unsupported syntax'}`);
      }
    }

    if (importedLayers.length > 0) {
      commitLayers((prev) => [...importedLayers, ...prev]);
      const first = importedLayers[0];
      setActiveLayerId(first.id);

      // Zoom cleanly if georeferenced DEM(s) were imported
      const geoDem = importedLayers.find((l) => l.elevationGrid?.georeferenced && l.bounds);
      if (geoDem?.bounds) {
        fitToBBox(geoDem.bounds);
      }

      if (importedLayers.length === 1) {
        if (first.elevationGrid) {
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
    }

    if (errors.length > 0) {
      notify(`Import error: ${errors[0]}`);
    }
  };

  // Save/Open TopoPress Project JSON
  const handleSaveProjectFile = () => {
    const payload = {
      app: 'TopoPress GIS',
      version: '1.0',
      projectName,
      crs: settings.defaultCrs,
      center,
      zoom,
      layers,
      bookmarks,
    };
    triggerBrowserDownload(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      `${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.topopress-project.json`
    );
    notify('Saved TopoPress project file');
  };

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
          if (data.projectName) setProjectName(data.projectName);
          if (Array.isArray(data.center)) setCenter(data.center);
          if (typeof data.zoom === 'number') setZoom(data.zoom);
          if (Array.isArray(data.bookmarks)) setBookmarks(data.bookmarks);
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
      } else if (format === 'kml') {
        const kml = layersToKML([layer], layer.name);
        triggerBrowserDownload(
          new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' }),
          `${slug}.kml`
        );
        notify(`Exported "${layer.name}" as KML`);
      } else if (format === 'kmz') {
        const blob = await exportKMZBlob([layer], layer.name);
        triggerBrowserDownload(blob, `${slug}.kmz`);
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
    [layers, notify, settings.units]
  );

  // Save Terrain Profile stations (Start, Placed Points, End) as a permanent Point vector layer
  const handleSaveProfilePointsAsLayer = useCallback(() => {
    if (profileSamples.length < 2) return;
    const first = profileSamples[0];
    const last = profileSamples[profileSamples.length - 1];
    const sorted = [...profilePoints].sort((a, b) => a.distanceM - b.distanceM);

    const features: GeoFeature[] = [
      {
        id: `prof-start-${Date.now()}`,
        geometry: { type: 'Point', coordinates: [first.lon, first.lat] },
        properties: {
          station: 'A (Start)',
          name: 'Profile Start',
          distance_m: 0,
          elevation_m: Number(first.elevationM.toFixed(2)),
        },
      },
      ...sorted.map((pt, idx) => ({
        id: `prof-pt-${idx}-${Date.now()}`,
        geometry: { type: 'Point' as const, coordinates: [pt.lon, pt.lat] as LonLat },
        properties: {
          station: `P${idx + 1}`,
          name: pt.name || `Point ${idx + 1}`,
          distance_m: Number(pt.distanceM.toFixed(1)),
          elevation_m: Number(pt.elevationM.toFixed(2)),
        },
      })),
      {
        id: `prof-end-${Date.now()}`,
        geometry: { type: 'Point', coordinates: [last.lon, last.lat] },
        properties: {
          station: 'B (End)',
          name: 'Profile End',
          distance_m: Number(last.distanceM.toFixed(1)),
          elevation_m: Number(last.elevationM.toFixed(2)),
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
  }, [profileSamples, profilePoints, settings.defaultCrs, commitLayers, notify]);

  const handleClearProfile = useCallback(() => {
    profileAbortRef.current?.abort();
    profileAbortRef.current = null;
    setProfileLoading(false);
    setProfileLine(null);
    setProfileSamples([]);
    setProfilePoints([]);
    setHoveredProfilePoint(null);
    setShowProfileWindow(false);
  }, []);

  // Global keyboard shortcuts honoring user Settings
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if (e.key === 'Escape') {
        setShowIdentifyPopup(false);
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
  }, [settings.shortcuts, handleUndo, handleRedo]);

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
            setProjectName('Untitled Project');
            setLayers([]);
            setBookmarks([]);
            setUndoStack([]);
            setRedoStack([]);
            setActiveLayerId(null);
            setAttributeLayerId(null);
            setActiveBookmark(null);
            setProfileLine(null);
            setProfileSamples([]);
            setContourDrawnBBox(null);
            setCenter(DEFAULT_MAP_CENTER);
            setZoom(DEFAULT_MAP_ZOOM);
            setSelectedFeatureIds(new Set());
            notify('Started new empty project');
          },
        },
        { id: 'open-proj', label: 'Open Project (.json)...', onClick: () => projectInputRef.current?.click() },
        { id: 'save-proj', label: 'Save Project (.json)', shortcut: 'Ctrl+S', onClick: handleSaveProjectFile },
        { id: 'div-f1', label: '', divider: true },
        { id: 'import-file', label: 'Import Vector / Raster File...', onClick: () => fileInputRef.current?.click() },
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
        { id: 'edit-vertex', label: 'Vertex Editor', checked: activeTool === 'edit-vertex', onClick: () => setActiveTool('edit-vertex') },
        { id: 'split-line', label: 'Split LineString', checked: activeTool === 'split-line', onClick: () => setActiveTool('split-line') },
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
        { id: 'add-local', label: 'Add Vector Layer from File...', onClick: () => fileInputRef.current?.click() },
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
        { id: 'div-vec1', label: '', divider: true },
        { id: 'v-buf', label: 'Buffer Active Layer (+150m)', onClick: () => handleVectorOp('buffer') },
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
          id: 'r-hillshade',
          label: 'Apply Hillshade Shader',
          onClick: () => {
            const dem =
              (activeLayer?.kind === 'raster' ? activeLayer : null) ??
              layers.find((l) => l.kind === 'raster');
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
              (activeLayer?.kind === 'raster' ? activeLayer : null) ??
              layers.find((l) => l.kind === 'raster');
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
              (activeLayer?.kind === 'raster' ? activeLayer : null) ??
              layers.find((l) => l.kind === 'raster');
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
              (activeLayer?.kind === 'raster' ? activeLayer : null) ??
              layers.find((l) => l.kind === 'raster');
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
          id: 'r-compare-dems',
          label: 'Terrain Comparison (Multi-DEM Min / Max / Diff)...',
          onClick: () => setShowTerrainCompareModal(true),
        },
      ],
    },
    {
      id: 'terrain',
      label: 'Terrain',
      items: [
        {
          id: 't-compare-dems',
          label: 'Terrain Comparison (Multi-DEM Min / Max Grid)...',
          onClick: () => setShowTerrainCompareModal(true),
        },
        {
          id: 't-contours',
          label: 'USGS 1m 3DEP Contour Generator...',
          shortcut: 'Ctrl+Shift+C',
          onClick: () => setShowContourModal(true),
        },
        {
          id: 't-profile',
          label: 'Terrain Elevation Profile Tool',
          shortcut: 'L',
          onClick: () => setActiveTool('elevation-profile'),
        },
        { id: 'div-t1', label: '', divider: true },
        { id: 't-3d', label: 'Open 3D Terrain View', shortcut: '3', onClick: () => setViewportMode('3d') },
        { id: 't-split', label: 'Open 2D + 3D Split View', onClick: () => setViewportMode('split') },
      ],
    },
    {
      id: 'export',
      label: 'Export',
      items: [
        { id: 'ex-print', label: 'Quick Map Layout / Print to PDF...', shortcut: 'Ctrl+P', onClick: () => setShowPrintModal(true) },
        { id: 'ex-formats', label: 'Export KMZ / MBTiles / GeoTIFF / JGW / GeoJSON...', onClick: () => setExportModalTab('formats') },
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
        { id: 'hp-about', label: 'About TopoPress GIS & Windows Portable Builds', onClick: () => setShowAboutModal(true) },
      ],
    },
  ];

  const currentScale = zoomToScaleDenominator(center[1], zoom);
  const elevDisplay =
    settings.units === 'imperial'
      ? `${Math.round(cursorElevM * 3.28084).toLocaleString()} ft`
      : `${cursorElevM.toFixed(1)} m`;

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-100 dark:bg-[#0c1015] text-slate-900 dark:text-slate-100">
      {/* Hidden native file inputs for local vector, DEM & project imports */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".geojson,.json,.kml,.kmz,.gpx,.csv,.tsv,.tif,.tiff,.geotiff,.asc,.grd,.dem,.xyz,.txt"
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
        onSelectTool={setActiveTool}
        onViewportModeChange={setViewportMode}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onImportFile={() => fileInputRef.current?.click()}
        onOpenOnlineCatalog={() => setShowOnlineModal(true)}
        onOpenContourModal={() => setShowContourModal(true)}
        onOpenTerrainCompare={() => setShowTerrainCompareModal(true)}
        onOpenPrintComposer={() => setShowPrintModal(true)}
        onOpenExportDialog={() => setExportModalTab('formats')}
        onOpenWebViewer={() =>
          setWebViewerManifest(
            buildWebProjectManifest(projectName, settings.defaultCrs, center, zoom, currentViewBBox, layers)
          )
        }
        onOpenSettings={() => setShowSettingsModal(true)}
        onToggleSnap={() => setSettings((s) => ({ ...s, snapEnabled: !s.snapEnabled }))}
        onToggleOffline={() => setSettings((s) => ({ ...s, offlineMode: !s.offlineMode }))}
        onZoomFullExtent={handleZoomFullExtent}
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
              onSelectLayer={setActiveLayerId}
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

        {/* Center Viewport + Bottom Attribute Dock */}
        <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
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
                  onUpdateFeatureVertex={handleUpdateFeatureVertex}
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
              selectedFeatureIds={selectedFeatureIds}
              onSelectFeature={(id) => setSelectedFeatureIds(new Set([id]))}
              onUpdateFeatureProperty={handleUpdateFeatureProperty}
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
          <span aria-hidden="true" className="text-slate-400">
            ·
          </span>
          <span className="whitespace-nowrap">3DEP Elev: {elevDisplay}</span>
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
      {showContourModal && (
        <ContourModal
          layers={layers}
          selectedFeatureIds={selectedFeatureIds}
          currentViewBBox={currentViewBBox}
          drawnBBox={contourDrawnBBox}
          offlineMode={settings.offlineMode}
          defaultUnit={settings.units === 'imperial' ? 'ft' : 'm'}
          initialCropMaskId={pendingCropMaskId}
          onRequestDrawBBox={() => {
            setShowContourModal(false);
            setActiveTool('contour-bbox');
            notify('Drag a rectangle on the 2D map to set the 3DEP contour area');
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
            notify(summary);
          }}
          onClose={() => {
            setShowContourModal(false);
            setPendingCropMaskId(null);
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

      {showOnlineModal && (
        <OnlineLayersModal
          onAddLayer={(layer) => {
            commitLayers((prev) => [...prev.slice(0, Math.max(0, prev.length - 1)), layer, ...prev.slice(-1)]);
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
