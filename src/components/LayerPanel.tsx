import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  Globe,
  Grid3x3,
  GripVertical,
  Image as ImageIcon,
  Layers,
  Map as MapIcon,
  Maximize2,
  Mountain,
  PanelLeftClose,
  Pencil,
  Plus,
  RotateCcw,
  Scissors,
  Search,
  Sliders,
  Table2,
  Trash2,
  Upload,
} from 'lucide-react';
import type { BlendMode, GISLayer } from '../gis/types';

export type LayerExportFormat =
  | 'geojson'
  | 'gpkg'
  | 'dxf'
  | 'kml'
  | 'kmz'
  | 'csv-wkt'
  | 'geotiff-dem'
  | 'ascii-dem'
  | 'layer-json'
  | 'dialog';

interface LayerPanelProps {
  width: number;
  layers: GISLayer[];
  activeLayerId: string | null;
  selectedLayerIds: Set<string>;
  onSelectLayer: (id: string, modifiers?: { ctrlOrMeta?: boolean; shift?: boolean }) => void;
  onClearLayerSelection: () => void;
  onToggleVisibility: (id: string) => void;
  onUpdateLayer: (id: string, patch: Partial<GISLayer>) => void;
  onReorderLayers: (fromIndex: number, toIndex: number) => void;
  onDeleteLayer: (id: string) => void;
  onZoomToLayer: (id: string) => void;
  onEditLayerProperties: (id: string) => void;
  onExportLayer: (id: string, format: LayerExportFormat) => void;
  onExportMultipleLayers: (ids: string[], format: 'kmz' | 'gpkg' | 'dxf' | 'kml' | 'geojson' | 'csv-wkt' | 'dialog') => void;
  onGenerateContoursFromDEM?: (id: string) => void;
  onCreateElevationGridFromLayers?: (ids: string[]) => void;
  onCropRasterLayer?: (id: string) => void;
  onClearLayerCropMask?: (id: string) => void;
  onOpenAttributeTable: (id: string) => void;
  onOpenOnlineCatalog: () => void;
  onImportFile: () => void;
  onCollapse: () => void;
}

const BLEND_MODES: Array<{ value: BlendMode; label: string }> = [
  { value: 'source-over', label: 'Normal' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'screen', label: 'Screen' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'darken', label: 'Darken' },
  { value: 'lighten', label: 'Lighten' },
];

export const LayerPanel: React.FC<LayerPanelProps> = ({
  width,
  layers,
  activeLayerId,
  selectedLayerIds,
  onSelectLayer,
  onClearLayerSelection,
  onToggleVisibility,
  onUpdateLayer,
  onReorderLayers,
  onDeleteLayer,
  onZoomToLayer,
  onEditLayerProperties,
  onExportLayer,
  onExportMultipleLayers,
  onGenerateContoursFromDEM,
  onCreateElevationGridFromLayers,
  onCropRasterLayer,
  onClearLayerCropMask,
  onOpenAttributeTable,
  onOpenOnlineCatalog,
  onImportFile,
  onCollapse,
}) => {
  const [filter, setFilter] = useState('');
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);

  // Context menu & inline rename state
  const [contextMenu, setContextMenu] = useState<{
    layerId: string;
    x: number;
    y: number;
    exportExpanded: boolean;
  } | null>(null);
  const [renamingLayerId, setRenamingLayerId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const activeLayer = layers.find((l) => l.id === activeLayerId) ?? null;
  const contextLayer = contextMenu ? layers.find((l) => l.id === contextMenu.layerId) ?? null : null;
  const selectedLayers = layers.filter((l) => selectedLayerIds.has(l.id));
  const selectedVectorLayers = selectedLayers.filter(
    (l) => l.kind === 'vector' && (l.features?.length ?? 0) > 0
  );
  const selectedVectorFeatureCount = selectedVectorLayers.reduce(
    (sum, l) => sum + (l.features?.length ?? 0),
    0
  );
  const isContextInMultiSelection = Boolean(
    contextLayer && selectedLayerIds.size > 1 && selectedLayerIds.has(contextLayer.id)
  );

  // Focus & select inline rename input
  useEffect(() => {
    if (renamingLayerId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingLayerId]);

  // Close context menu on outside click, Escape, scroll, or blur
  useEffect(() => {
    if (!contextMenu) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return;
      setContextMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    const handleClose = () => setContextMenu(null);

    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleClose);
    window.addEventListener('resize', handleClose);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleClose);
      window.removeEventListener('resize', handleClose);
    };
  }, [contextMenu]);

  const startRename = (layer: GISLayer) => {
    setContextMenu(null);
    setRenamingLayerId(layer.id);
    setRenameDraft(layer.name);
  };

  const commitRename = () => {
    if (!renamingLayerId) return;
    const trimmed = renameDraft.trim();
    if (trimmed) {
      onUpdateLayer(renamingLayerId, { name: trimmed });
    }
    setRenamingLayerId(null);
  };

  const handleOpenContextMenu = (e: React.MouseEvent, layer: GISLayer) => {
    e.preventDefault();
    e.stopPropagation();
    // Preserve multi-layer selection when right-clicking one of the highlighted layers
    if (!selectedLayerIds.has(layer.id)) {
      onSelectLayer(layer.id);
    }

    const menuWidth = 248;
    const menuMaxHeight = 380;
    const x = Math.min(e.clientX, Math.max(8, window.innerWidth - menuWidth - 8));
    const y = Math.min(e.clientY, Math.max(8, window.innerHeight - menuMaxHeight - 8));
    const inMulti = selectedLayerIds.size > 1 && selectedLayerIds.has(layer.id);
    setContextMenu({ layerId: layer.id, x, y, exportExpanded: inMulti });
  };

  const filtered = layers
    .map((layer, index) => ({ layer, index }))
    .filter(
      ({ layer }) =>
        filter.trim() === '' ||
        layer.name.toLowerCase().includes(filter.toLowerCase()) ||
        layer.group.toLowerCase().includes(filter.toLowerCase()) ||
        layer.crs.toLowerCase().includes(filter.toLowerCase())
    );

  const renderLayerIcon = (layer: GISLayer) => {
    if (layer.kind === 'xyz' || layer.kind === 'wms' || layer.kind === 'wmts') {
      return <Globe className="w-3.5 h-3.5 text-sky-500 shrink-0" />;
    }
    if (layer.mbtiles) {
      return <MapIcon className="w-3.5 h-3.5 text-emerald-500 shrink-0" />;
    }
    if (layer.georeferencedImage) {
      return <ImageIcon className="w-3.5 h-3.5 text-cyan-500 shrink-0" />;
    }
    if (layer.kind === 'raster') {
      return <Mountain className="w-3.5 h-3.5 text-amber-500 shrink-0" />;
    }
    const color = layer.symbology?.strokeColor ?? '#10b981';
    if (layer.geometryType === 'Point') {
      return (
        <span
          className="w-2.5 h-2.5 rounded-full border shrink-0"
          style={{ backgroundColor: layer.symbology?.fillColor ?? color, borderColor: color }}
        />
      );
    }
    if (layer.geometryType === 'LineString') {
      return <span className="w-3.5 h-0.5 shrink-0" style={{ backgroundColor: color }} />;
    }
    return (
      <span
        className="w-3 h-2.5 border shrink-0"
        style={{
          borderColor: color,
          backgroundColor: `${layer.symbology?.fillColor ?? color}44`,
        }}
      />
    );
  };

  return (
    <aside
      style={{ width }}
      className="shrink-0 flex flex-col bg-white dark:bg-[#131922] select-none overflow-hidden"
    >
      {/* Header */}
      <div className="px-3 py-2 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#161d28]">
        <div className="flex items-center gap-1.5 min-w-0">
          <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <h2 className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
            Layers ({layers.length})
          </h2>
          {selectedLayerIds.size > 1 && (
            <span className="px-1.5 py-0.5 rounded bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/40 text-[10px] font-mono tabular-nums shrink-0">
              {selectedLayerIds.size} sel
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onImportFile}
            title="Import Local Vector/Raster Layer"
            className="p-1 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-800"
          >
            <Upload className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onOpenOnlineCatalog}
            title="Add Online Layer (USGS / 3DEP / XYZ / WMS)"
            className="p-1 rounded text-emerald-600 dark:text-emerald-400 hover:bg-slate-200 dark:hover:bg-slate-800"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onCollapse}
            title="Collapse Layers Panel"
            className="p-1 rounded text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800"
          >
            <PanelLeftClose className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Filter Input */}
      <div className="p-2 border-b border-slate-200 dark:border-slate-800">
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter layers, group, CRS..."
            className="w-full pl-7 pr-2 py-1 text-xs rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500"
          />
        </div>
      </div>

      {/* Layer Tree List (Drag-and-Drop Reorderable + Right-Click Context Menu) */}
      <div
        className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70"
        onScroll={() => {
          if (contextMenu) setContextMenu(null);
        }}
      >
        {layers.length === 0 ? (
          <div className="p-4 text-center space-y-3">
            <div className="space-y-1">
              <p className="text-xs font-medium text-slate-700 dark:text-slate-200">
                No layers in project
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Import a local file, add an online basemap, or draw directly on the map.
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                onClick={onOpenOnlineCatalog}
                className="w-full px-2.5 py-1.5 text-xs font-medium rounded bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Online Layer</span>
              </button>
              <button
                type="button"
                onClick={onImportFile}
                className="w-full px-2.5 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Import Local File</span>
              </button>
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-4 text-center text-xs text-slate-500 dark:text-slate-400">
            No layers match &ldquo;{filter}&rdquo;.
          </div>
        ) : (
          filtered.map(({ layer, index }) => {
            const isActive = layer.id === activeLayerId;
            const isSelected = selectedLayerIds.has(layer.id);
            const isOver = dragOverIdx === index && dragIdx !== index;
            const isRenaming = renamingLayerId === layer.id;

            return (
              <div
                key={layer.id}
                draggable={!isRenaming}
                onDragStart={() => setDragIdx(index)}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverIdx(index);
                }}
                onDragLeave={() => setDragOverIdx(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragIdx !== null && dragIdx !== index) {
                    onReorderLayers(dragIdx, index);
                  }
                  setDragIdx(null);
                  setDragOverIdx(null);
                }}
                onDragEnd={() => {
                  setDragIdx(null);
                  setDragOverIdx(null);
                }}
                onClick={(e) =>
                  onSelectLayer(layer.id, {
                    ctrlOrMeta: e.ctrlKey || e.metaKey,
                    shift: e.shiftKey,
                  })
                }
                onDoubleClick={() => {
                  if (!isRenaming) onZoomToLayer(layer.id);
                }}
                onContextMenu={(e) => handleOpenContextMenu(e, layer)}
                title="Click to select · Ctrl+Click to multi-select layers · Right-click for Export, Rename, or Properties"
                className={`group px-2 py-2 cursor-pointer transition-colors border-l-2 ${
                  isOver ? 'border-t-2 border-t-emerald-500' : ''
                } ${
                  isSelected
                    ? isActive
                      ? 'border-l-emerald-500 bg-emerald-100/85 dark:bg-emerald-950/55'
                      : 'border-l-emerald-400 bg-emerald-50/90 dark:bg-emerald-950/35'
                    : isActive
                      ? 'border-l-emerald-500 bg-emerald-50 dark:bg-emerald-950/35'
                      : 'border-l-transparent hover:bg-slate-50 dark:hover:bg-slate-800/40'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <GripVertical className="w-3 h-3 text-slate-400 opacity-50 group-hover:opacity-100 shrink-0 cursor-grab" />
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleVisibility(layer.id);
                    }}
                    title={layer.visible ? 'Hide Layer' : 'Show Layer'}
                    className="p-0.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white shrink-0"
                  >
                    {layer.visible ? (
                      <Eye className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5 opacity-45" />
                    )}
                  </button>
                  {renderLayerIcon(layer)}
                  {isRenaming ? (
                    <input
                      ref={renameInputRef}
                      type="text"
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitRename();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setRenamingLayerId(null);
                        }
                      }}
                      className="flex-1 min-w-0 px-1.5 py-0.5 text-xs rounded bg-white dark:bg-slate-950 border border-emerald-500 text-slate-900 dark:text-slate-100 focus:outline-none"
                    />
                  ) : (
                    <span
                      className={`flex-1 text-xs font-medium truncate ${
                        layer.visible
                          ? 'text-slate-800 dark:text-slate-100'
                          : 'text-slate-400 dark:text-slate-500 line-through'
                      }`}
                      title={layer.name}
                    >
                      {layer.name}
                    </span>
                  )}
                  {layer.kind === 'vector' && !isRenaming && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenAttributeTable(layer.id);
                      }}
                      title="Open Attribute Table"
                      className="opacity-0 group-hover:opacity-100 p-0.5 text-slate-500 hover:text-emerald-500 transition-opacity"
                    >
                      <Table2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* Clean unboxed metadata row */}
                <div className="mt-1 pl-6 flex items-center gap-1.5 text-[10.5px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                  <span>{layer.crs}</span>
                  <span aria-hidden="true">·</span>
                  <span>{layer.format}</span>
                  {layer.kind === 'vector' && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{layer.features?.length ?? 0} feat</span>
                    </>
                  )}
                  {layer.elevationGrid && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        {layer.elevationGrid.cols}×{layer.elevationGrid.rows}
                      </span>
                    </>
                  )}
                  {layer.mbtiles && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        z{layer.mbtiles.minZoom}–{layer.mbtiles.maxZoom} ({layer.mbtiles.tileCount.toLocaleString()} tiles)
                      </span>
                    </>
                  )}
                  {layer.georeferencedImage && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        {layer.georeferencedImage.width}×{layer.georeferencedImage.height}px
                      </span>
                    </>
                  )}
                  {layer.cropMask && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                        {layer.cropInvert ? 'Cutout' : 'Cropped'}
                      </span>
                    </>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Multi-Layer Combined Export Bar (shown when 2+ layers are Ctrl/Shift-selected) */}
      {selectedLayerIds.size > 1 && (
        <div className="p-2.5 border-t border-emerald-500/40 bg-emerald-50/90 dark:bg-emerald-950/35 space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-semibold text-emerald-900 dark:text-emerald-200 truncate">
              {selectedLayerIds.size} layers selected
            </span>
            <button
              type="button"
              onClick={onClearLayerSelection}
              className="text-[10.5px] text-slate-600 dark:text-slate-300 hover:underline shrink-0"
            >
              Clear
            </button>
          </div>
          {selectedVectorLayers.length > 0 ? (
            <>
              <div className="text-[10.5px] font-mono text-emerald-800 dark:text-emerald-300/90">
                {selectedVectorLayers.length} vector{' '}
                {selectedVectorLayers.length === 1 ? 'layer' : 'layers'} ·{' '}
                {selectedVectorFeatureCount.toLocaleString()} feat (merged attributes)
              </div>
              <div className="grid grid-cols-3 gap-1">
                <button
                  type="button"
                  onClick={() =>
                    onExportMultipleLayers(
                      selectedVectorLayers.map((l) => l.id),
                      'kmz'
                    )
                  }
                  className="px-1.5 py-1 text-[11px] font-semibold rounded bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center gap-1 transition-colors"
                >
                  <Download className="w-3 h-3 shrink-0" />
                  <span>KMZ</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onExportMultipleLayers(
                      selectedVectorLayers.map((l) => l.id),
                      'gpkg'
                    )
                  }
                  className="px-1.5 py-1 text-[11px] font-semibold rounded bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center gap-1 transition-colors"
                >
                  <Download className="w-3 h-3 shrink-0" />
                  <span>GPKG</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onExportMultipleLayers(
                      selectedVectorLayers.map((l) => l.id),
                      'dxf'
                    )
                  }
                  className="px-1.5 py-1 text-[11px] font-semibold rounded bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center gap-1 transition-colors"
                >
                  <Download className="w-3 h-3 shrink-0" />
                  <span>DXF</span>
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() =>
                    onExportMultipleLayers(
                      selectedVectorLayers.map((l) => l.id),
                      'geojson'
                    )
                  }
                  className="px-2 py-1 text-[11px] font-medium rounded border border-emerald-500/40 bg-white dark:bg-slate-900 hover:bg-emerald-500/10 text-slate-800 dark:text-slate-100 transition-colors"
                >
                  GeoJSON
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onExportMultipleLayers(
                      selectedVectorLayers.map((l) => l.id),
                      'csv-wkt'
                    )
                  }
                  className="px-2 py-1 text-[11px] font-medium rounded border border-emerald-500/40 bg-white dark:bg-slate-900 hover:bg-emerald-500/10 text-slate-800 dark:text-slate-100 transition-colors"
                >
                  CSV / WKT
                </button>
              </div>
              {onCreateElevationGridFromLayers && (
                <button
                  type="button"
                  onClick={() =>
                    onCreateElevationGridFromLayers(selectedVectorLayers.map((l) => l.id))
                  }
                  className="w-full px-2 py-1 text-[11px] font-semibold rounded border border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 dark:text-amber-300 flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Grid3x3 className="w-3.5 h-3.5 shrink-0" />
                  <span>Create Elevation Grid ({selectedVectorLayers.length} Layers)...</span>
                </button>
              )}
            </>
          ) : (
            <div className="text-[10.5px] text-slate-600 dark:text-slate-400">
              Select vector layers (Points, Lines, Polygons, Contours) to export them combined into one KMZ, GeoPackage, or DXF.
            </div>
          )}
        </div>
      )}

      {/* Active Layer Quick Opacity & Blend Controls */}
      {activeLayer && (
        <div className="p-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#161d28] space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-slate-700 dark:text-slate-200 truncate max-w-[165px]">
              {activeLayer.name}
            </span>
            <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {Math.round(activeLayer.opacity * 100)}%
            </span>
          </div>

          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={activeLayer.opacity}
            onChange={(e) => onUpdateLayer(activeLayer.id, { opacity: Number(e.target.value) })}
            className="w-full accent-emerald-600 h-1.5"
          />

          <div className="flex items-center justify-between gap-2">
            <label className="text-[11px] text-slate-500 dark:text-slate-400">Blend</label>
            <select
              value={activeLayer.blendMode}
              onChange={(e) =>
                onUpdateLayer(activeLayer.id, { blendMode: e.target.value as BlendMode })
              }
              className="flex-1 text-xs px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100"
            >
              {BLEND_MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
            {activeLayer.kind === 'vector' && (
              <button
                type="button"
                onClick={() => onOpenAttributeTable(activeLayer.id)}
                className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                Table
              </button>
            )}
          </div>
        </div>
      )}

      {/* Right-Click Layer Context Menu */}
      {contextMenu && contextLayer && (
        <div
          ref={menuRef}
          style={{ left: contextMenu.x, top: contextMenu.y }}
          className="fixed z-50 w-60 rounded-md bg-white dark:bg-[#161e2b] border border-slate-300 dark:border-slate-700 shadow-2xl py-1 text-xs text-slate-800 dark:text-slate-100"
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="px-3 py-1.5 border-b border-slate-200 dark:border-slate-800">
            <div className="font-semibold truncate text-[11.5px]">
              {isContextInMultiSelection
                ? `${selectedLayerIds.size} Selected Layers`
                : contextLayer.name}
            </div>
            <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
              {isContextInMultiSelection
                ? `${selectedVectorLayers.length} vector (${selectedVectorFeatureCount} feat)`
                : `${contextLayer.format} · ${contextLayer.crs}`}
            </div>
          </div>

          {!isContextInMultiSelection && (
            <>
              <button
                type="button"
                onClick={() => {
                  onZoomToLayer(contextLayer.id);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-emerald-600 hover:text-white transition-colors"
              >
                <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                <span>Zoom to Layer</span>
              </button>

              <button
                type="button"
                onClick={() => startRename(contextLayer)}
                className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-emerald-600 hover:text-white transition-colors"
              >
                <Pencil className="w-3.5 h-3.5 shrink-0" />
                <span>Rename Layer</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onEditLayerProperties(contextLayer.id);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-emerald-600 hover:text-white transition-colors"
              >
                <Sliders className="w-3.5 h-3.5 shrink-0" />
                <span>Edit Properties...</span>
              </button>

              {contextLayer.kind === 'vector' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      onOpenAttributeTable(contextLayer.id);
                      setContextMenu(null);
                    }}
                    className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-emerald-600 hover:text-white transition-colors"
                  >
                    <Table2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Open Attribute Table</span>
                  </button>
                  {onCreateElevationGridFromLayers && (
                    <button
                      type="button"
                      onClick={() => {
                        onCreateElevationGridFromLayers([contextLayer.id]);
                        setContextMenu(null);
                      }}
                      className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-emerald-600 hover:text-white transition-colors"
                    >
                      <Grid3x3 className="w-3.5 h-3.5 shrink-0 text-amber-500" />
                      <span>Create Elevation Grid...</span>
                    </button>
                  )}
                </>
              )}

              {contextLayer.elevationGrid && onGenerateContoursFromDEM && (
                <button
                  type="button"
                  onClick={() => {
                    onGenerateContoursFromDEM(contextLayer.id);
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-emerald-600 hover:text-white transition-colors"
                >
                  <Mountain className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span>Generate Contours from DEM...</span>
                </button>
              )}

              {contextLayer.kind !== 'vector' && onCropRasterLayer && (
                <button
                  type="button"
                  onClick={() => {
                    onCropRasterLayer(contextLayer.id);
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-emerald-600 hover:text-white transition-colors"
                >
                  <Scissors className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span>Crop Raster by Polygon...</span>
                </button>
              )}

              {contextLayer.cropMask && onClearLayerCropMask && (
                <button
                  type="button"
                  onClick={() => {
                    onClearLayerCropMask(contextLayer.id);
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-amber-600 hover:text-white transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5 shrink-0 text-amber-500" />
                  <span>Clear Crop Mask</span>
                </button>
              )}
            </>
          )}

          {isContextInMultiSelection &&
            selectedVectorLayers.length > 0 &&
            onCreateElevationGridFromLayers && (
              <div className="border-b border-slate-200 dark:border-slate-800 pb-1 mb-1">
                <button
                  type="button"
                  onClick={() => {
                    onCreateElevationGridFromLayers(selectedVectorLayers.map((l) => l.id));
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-emerald-600 hover:text-white transition-colors"
                >
                  <Grid3x3 className="w-3.5 h-3.5 shrink-0 text-amber-500" />
                  <span>Create Elevation Grid ({selectedVectorLayers.length} Layers)...</span>
                </button>
              </div>
            )}

          {/* Export Layer / Combined Selected Layers */}
          <div className={`${isContextInMultiSelection ? '' : 'border-t border-slate-200 dark:border-slate-800 mt-1 pt-1'}`}>
            <button
              type="button"
              onClick={() =>
                setContextMenu((m) => (m ? { ...m, exportExpanded: !m.exportExpanded } : null))
              }
              className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <span className="flex items-center gap-2">
                <Download className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>
                  {isContextInMultiSelection
                    ? `Export ${selectedVectorLayers.length} Combined`
                    : 'Export Layer'}
                </span>
              </span>
              <ChevronRight
                className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                  contextMenu.exportExpanded ? 'rotate-90' : ''
                }`}
              />
            </button>

            {contextMenu.exportExpanded && (
              <div className="pl-5 pr-1 py-0.5 space-y-0.5 bg-slate-50 dark:bg-slate-900/60">
                {isContextInMultiSelection ? (
                  selectedVectorLayers.length > 0 ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          onExportMultipleLayers(
                            selectedVectorLayers.map((l) => l.id),
                            'kmz'
                          );
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                      >
                        Combined KMZ (.kmz)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onExportMultipleLayers(
                            selectedVectorLayers.map((l) => l.id),
                            'gpkg'
                          );
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                      >
                        Combined GeoPackage (.gpkg)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onExportMultipleLayers(
                            selectedVectorLayers.map((l) => l.id),
                            'dxf'
                          );
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                      >
                        Combined AutoCAD DXF (.dxf)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onExportMultipleLayers(
                            selectedVectorLayers.map((l) => l.id),
                            'kml'
                          );
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                      >
                        Combined KML (.kml)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onExportMultipleLayers(
                            selectedVectorLayers.map((l) => l.id),
                            'geojson'
                          );
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                      >
                        Combined GeoJSON (.geojson)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onExportMultipleLayers(
                            selectedVectorLayers.map((l) => l.id),
                            'csv-wkt'
                          );
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                      >
                        Combined CSV with WKT (.csv)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onExportMultipleLayers(
                            selectedVectorLayers.map((l) => l.id),
                            'dialog'
                          );
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                      >
                        Export Options Dialog...
                      </button>
                    </>
                  ) : (
                    <div className="px-2.5 py-1.5 text-[10.5px] text-slate-400">
                      No vector layers in current selection
                    </div>
                  )
                ) : contextLayer.kind === 'vector' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        onExportLayer(contextLayer.id, 'kmz');
                        setContextMenu(null);
                      }}
                      className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                    >
                      Compressed KMZ (.kmz)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onExportLayer(contextLayer.id, 'gpkg');
                        setContextMenu(null);
                      }}
                      className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                    >
                      OGC GeoPackage (.gpkg)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onExportLayer(contextLayer.id, 'dxf');
                        setContextMenu(null);
                      }}
                      className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                    >
                      AutoCAD DXF (.dxf)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onExportLayer(contextLayer.id, 'geojson');
                        setContextMenu(null);
                      }}
                      className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                    >
                      GeoJSON (.geojson)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onExportLayer(contextLayer.id, 'kml');
                        setContextMenu(null);
                      }}
                      className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                    >
                      Google Earth KML (.kml)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onExportLayer(contextLayer.id, 'csv-wkt');
                        setContextMenu(null);
                      }}
                      className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                    >
                      CSV with WKT (.csv)
                    </button>
                  </>
                ) : (
                  <>
                    {contextLayer.elevationGrid && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            onExportLayer(contextLayer.id, 'geotiff-dem');
                            setContextMenu(null);
                          }}
                          className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                        >
                          32-bit Float GeoTIFF DEM (.tif)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onExportLayer(contextLayer.id, 'ascii-dem');
                            setContextMenu(null);
                          }}
                          className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                        >
                          ESRI ASCII Grid DEM (.asc)
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onExportLayer(contextLayer.id, 'dialog');
                        setContextMenu(null);
                      }}
                      className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                    >
                      Export Raster / Map Sheet...
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onExportLayer(contextLayer.id, 'layer-json');
                        setContextMenu(null);
                      }}
                      className="w-full px-2.5 py-1 text-left rounded text-[11px] hover:bg-emerald-600 hover:text-white"
                    >
                      Layer Definition (.json)
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Delete Layer */}
          <div className="border-t border-slate-200 dark:border-slate-800 mt-1 pt-1">
            <button
              type="button"
              onClick={() => {
                onDeleteLayer(contextLayer.id);
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2 text-left text-rose-600 dark:text-rose-400 hover:bg-rose-600 hover:text-white transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>Delete Layer</span>
            </button>
          </div>
        </div>
      )}
    </aside>
  );
};
