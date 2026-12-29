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
  ProfileSample,
  ViewportMode,
  WebProjectManifest,
} from './gis/types';
import {
  BUCHANAN_CENTER,
  BUCHANAN_DEFAULT_ZOOM,
  createInitialBuchananLayers,
  DEFAULT_SETTINGS,
  SAMPLE_BOOKMARKS,
} from './gis/sampleProject';
import { formatCoordinate, zoomToScaleDenominator } from './gis/crs';
import { computeElevationProfile, sampleSyntheticElevationM } from './gis/elevation';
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
  parseImportedVectorFile,
  triggerBrowserDownload,
} from './gis/formats';
import { MenuBar, type MenuGroupSpec } from './components/MenuBar';
import { Toolbar } from './components/Toolbar';
import { LayerPanel } from './components/LayerPanel';
import { InspectorPanel } from './components/InspectorPanel';
import { AttributeTableDock } from './components/AttributeTableDock';
import { MapCanvas2D } from './components/MapCanvas2D';
import { TerrainViewport3D } from './components/TerrainViewport3D';
import { ContourModal } from './components/ContourModal';
import { OnlineLayersModal } from './components/OnlineLayersModal';
import { PrintComposerModal } from './components/PrintComposerModal';
import { ExportDialogModal } from './components/ExportDialogModal';
import { SettingsModal } from './components/SettingsModal';
import { WebViewerModal } from './components/WebViewerModal';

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
  const [projectName, setProjectName] = useState('Buchanan County, VA — 3DEP Topo');
  const [settings, setSettings] = useState<AppSettings>(loadSavedSettings);
  const [customCrsList, setCustomCrsList] = useState<CRSDefinition[]>([]);

  // Layer stack + Undo/Redo history
  const [layers, setLayers] = useState<GISLayer[]>(() => createInitialBuchananLayers());
  const [undoStack, setUndoStack] = useState<GISLayer[][]>([]);
  const [redoStack, setRedoStack] = useState<GISLayer[][]>([]);

  const [activeLayerId, setActiveLayerId] = useState<string | null>('layer-parcels');
  const [attributeLayerId, setAttributeLayerId] = useState<string | null>(null);
  const [selectedFeatureIds, setSelectedFeatureIds] = useState<Set<string>>(new Set());

  // Viewport & 3D state
  const [center, setCenter] = useState<LonLat>(BUCHANAN_CENTER);
  const [zoom, setZoom] = useState<number>(BUCHANAN_DEFAULT_ZOOM);
  const [viewportMode, setViewportMode] = useState<ViewportMode>('2d');
  const [verticalExaggeration, setVerticalExaggeration] = useState<number>(1.8);
  const [activeTool, setActiveTool] = useState<MapTool>('pan');
  const [activeBookmark, setActiveBookmark] = useState<Bookmark | null>(null);

  // Cursor & Terrain Analysis state
  const [cursorCoord, setCursorCoord] = useState<LonLat>(BUCHANAN_CENTER);
  const [cursorElevM, setCursorElevM] = useState<number>(() =>
    sampleSyntheticElevationM(BUCHANAN_CENTER[0], BUCHANAN_CENTER[1])
  );
  const [profileLine, setProfileLine] = useState<[LonLat, LonLat] | null>(null);
  const [profileSamples, setProfileSamples] = useState<ProfileSample[]>([]);
  const [contourDrawnBBox, setContourDrawnBBox] = useState<BBox | null>(null);
  const [failedTilesCount, setFailedTilesCount] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  // Modals
  const [showContourModal, setShowContourModal] = useState(false);
  const [showOnlineModal, setShowOnlineModal] = useState(false);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [exportModalTab, setExportModalTab] = useState<'formats' | 'web' | null>(null);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [webViewerManifest, setWebViewerManifest] = useState<WebProjectManifest | null>(null);
  const [showAboutModal, setShowAboutModal] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const canvasExportRef = useRef<HTMLCanvasElement | null>(null);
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

  const handleZoomToLayer = (id: string) => {
    const l = layers.find((x) => x.id === id);
    if (!l) return;
    if (l.kind === 'vector' && l.features && l.features.length > 0) {
      const bb = computeFeaturesBBox(l.features);
      if (bb) {
        setCenter([(bb.minLon + bb.maxLon) / 2, (bb.minLat + bb.maxLat) / 2]);
        const span = Math.max(bb.maxLon - bb.minLon, bb.maxLat - bb.minLat, 0.01);
        setZoom(Math.max(10, Math.min(16, Number((13.4 - Math.log2(span / 0.06)).toFixed(2)))));
        return;
      }
    }
    setCenter(BUCHANAN_CENTER);
    setZoom(BUCHANAN_DEFAULT_ZOOM);
  };

  const handleAddFeature = (layerId: string, feature: GeoFeature) => {
    commitLayers((prev) =>
      prev.map((l) =>
        l.id === layerId ? { ...l, features: [...(l.features ?? []), feature] } : l
      )
    );
    setSelectedFeatureIds(new Set([feature.id]));
    notify(`Added ${feature.geometry.type} to layer`);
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

  // File Import handler (GeoJSON, KML, GPX, CSV/WKT)
  const handleLocalFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const layer = parseImportedVectorFile(file.name, String(reader.result));
        commitLayers((prev) => [layer, ...prev]);
        setActiveLayerId(layer.id);
        notify(`Imported "${file.name}" (${layer.features?.length ?? 0} features, ${layer.format})`);
      } catch (err) {
        notify(`Import error: ${err instanceof Error ? err.message : 'Unsupported syntax'}`);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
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
          if (data.projectName) setProjectName(data.projectName);
          if (Array.isArray(data.center)) setCenter(data.center);
          if (typeof data.zoom === 'number') setZoom(data.zoom);
          notify(`Opened project "${data.projectName ?? file.name}"`);
        }
      } catch {
        notify('Invalid TopoPress project JSON');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Global keyboard shortcuts honoring user Settings
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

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
          id: 'new-demo',
          label: 'Reset Buchanan County Demo',
          onClick: () => {
            setLayers(createInitialBuchananLayers());
            setCenter(BUCHANAN_CENTER);
            setZoom(BUCHANAN_DEFAULT_ZOOM);
            setSelectedFeatureIds(new Set());
            notify('Restored Buchanan County 3DEP sample project');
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
        { id: 'mode-3d', label: '3D Terrain & Globe', shortcut: '3', checked: viewportMode === '3d', onClick: () => setViewportMode('3d') },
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
            const dem = layers.find((l) => l.kind === 'raster');
            if (dem?.rasterShader) {
              handleUpdateLayer(dem.id, { rasterShader: { ...dem.rasterShader, mode: 'hillshade' } });
              setActiveLayerId(dem.id);
              notify('3DEP shader set to Multidirectional Hillshade');
            }
          },
        },
        {
          id: 'r-hypso',
          label: 'Apply Hypsometric Relief Tint',
          onClick: () => {
            const dem = layers.find((l) => l.kind === 'raster');
            if (dem?.rasterShader) {
              handleUpdateLayer(dem.id, { rasterShader: { ...dem.rasterShader, mode: 'hypsometric' } });
              setActiveLayerId(dem.id);
              notify('3DEP shader set to Hypsometric Relief');
            }
          },
        },
        {
          id: 'r-slope',
          label: 'Compute Slope Gradient (Degrees)',
          onClick: () => {
            const dem = layers.find((l) => l.kind === 'raster');
            if (dem?.rasterShader) {
              handleUpdateLayer(dem.id, { rasterShader: { ...dem.rasterShader, mode: 'slope' } });
              setActiveLayerId(dem.id);
              notify('3DEP shader set to Slope Analysis');
            }
          },
        },
        {
          id: 'r-aspect',
          label: 'Compute Aspect Compass Orientation',
          onClick: () => {
            const dem = layers.find((l) => l.kind === 'raster');
            if (dem?.rasterShader) {
              handleUpdateLayer(dem.id, { rasterShader: { ...dem.rasterShader, mode: 'aspect' } });
              setActiveLayerId(dem.id);
              notify('3DEP shader set to Aspect Orientation');
            }
          },
        },
      ],
    },
    {
      id: 'terrain',
      label: 'Terrain',
      items: [
        {
          id: 't-contours',
          label: 'USGS 1m 3DEP Contour Generator...',
          shortcut: 'Ctrl+Shift+C',
          onClick: () => setShowContourModal(true),
        },
        {
          id: 't-profile',
          label: 'Elevation Profile / Line-of-Sight Tool',
          shortcut: 'L',
          onClick: () => setActiveTool('elevation-profile'),
        },
        { id: 'div-t1', label: '', divider: true },
        { id: 't-3d', label: 'Open 3D Terrain / Globe View', shortcut: '3', onClick: () => setViewportMode('3d') },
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
      {/* Hidden native file inputs for local vector & project imports */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".geojson,.json,.kml,.gpx,.csv,.tsv"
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
        onZoomFullExtent={() => {
          setCenter(BUCHANAN_CENTER);
          setZoom(BUCHANAN_DEFAULT_ZOOM);
        }}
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
                  }}
                  onAddFeature={handleAddFeature}
                  onUpdateFeatureVertex={handleUpdateFeatureVertex}
                  onSplitLineAt={handleSplitLineAt}
                  onProfileLineComplete={(start, end) => {
                    setProfileLine([start, end]);
                    setProfileSamples(computeElevationProfile(start, end, 48));
                    setActiveTool('pan');
                    setSettings((s) => ({ ...s, docks: { ...s.docks, rightInspector: true } }));
                    notify('Sampled 3DEP terrain profile & line-of-sight');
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
                  verticalExaggeration={verticalExaggeration}
                  onVerticalExaggerationChange={setVerticalExaggeration}
                  bookmarks={SAMPLE_BOOKMARKS}
                  activeBookmark={activeBookmark}
                  profileLine={profileLine}
                  onSelectBookmark={(bm) => {
                    setActiveBookmark(bm);
                    setCenter(bm.center);
                    setZoom(bm.zoom);
                  }}
                />
              </div>
            )}

            {/* Subtle Action Toast */}
            {toast && (
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 px-3.5 py-1.5 rounded bg-slate-900/95 text-slate-100 border border-emerald-500/60 text-xs font-medium shadow-lg">
                {toast}
              </div>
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
              bookmarks={SAMPLE_BOOKMARKS}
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
              onStartProfileTool={() => setActiveTool('elevation-profile')}
              onClearProfile={() => {
                setProfileLine(null);
                setProfileSamples([]);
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

      {/* Modals */}
      {showContourModal && (
        <ContourModal
          currentViewBBox={currentViewBBox}
          drawnBBox={contourDrawnBBox}
          offlineMode={settings.offlineMode}
          onRequestDrawBBox={() => {
            setShowContourModal(false);
            setActiveTool('contour-bbox');
            notify('Drag a rectangle on the 2D map to set the 3DEP contour area');
          }}
          onAddContourLayer={(layer, summary) => {
            commitLayers((prev) => [layer, ...prev]);
            setActiveLayerId(layer.id);
            setContourDrawnBBox(null);
            notify(summary);
          }}
          onClose={() => setShowContourModal(false)}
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
          center={center}
          zoom={zoom}
          bbox={currentViewBBox}
          crs={settings.defaultCrs}
          canvasExportRef={canvasExportRef}
          initialTab={exportModalTab}
          onPreviewInWebViewer={(manifest) => {
            setExportModalTab(null);
            setWebViewerManifest(manifest);
          }}
          onClose={() => setExportModalTab(null)}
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
