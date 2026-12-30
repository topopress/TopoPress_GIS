import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  Globe,
  GripVertical,
  Layers,
  Maximize2,
  Mountain,
  PanelLeftClose,
  Pencil,
  Plus,
  Search,
  Sliders,
  Table2,
  Trash2,
  Upload,
} from 'lucide-react';
import type { BlendMode, GISLayer } from '../gis/types';

export type LayerExportFormat =
  | 'geojson'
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
  onSelectLayer: (id: string) => void;
  onToggleVisibility: (id: string) => void;
  onUpdateLayer: (id: string, patch: Partial<GISLayer>) => void;
  onReorderLayers: (fromIndex: number, toIndex: number) => void;
  onDeleteLayer: (id: string) => void;
  onZoomToLayer: (id: string) => void;
  onEditLayerProperties: (id: string) => void;
  onExportLayer: (id: string, format: LayerExportFormat) => void;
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
  onSelectLayer,
  onToggleVisibility,
  onUpdateLayer,
  onReorderLayers,
  onDeleteLayer,
  onZoomToLayer,
  onEditLayerProperties,
  onExportLayer,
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
    onSelectLayer(layer.id);

    const menuWidth = 220;
    const menuMaxHeight = 320;
    const x = Math.min(e.clientX, Math.max(8, window.innerWidth - menuWidth - 8));
    const y = Math.min(e.clientY, Math.max(8, window.innerHeight - menuMaxHeight - 8));
    setContextMenu({ layerId: layer.id, x, y, exportExpanded: false });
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
                onClick={() => onSelectLayer(layer.id)}
                onDoubleClick={() => {
                  if (!isRenaming) onZoomToLayer(layer.id);
                }}
                onContextMenu={(e) => handleOpenContextMenu(e, layer)}
                title="Right-click for Rename, Zoom To, Properties, Export, or Delete"
                className={`group px-2 py-2 cursor-pointer transition-colors ${
                  isOver ? 'border-t-2 border-t-emerald-500' : ''
                } ${
                  isActive
                    ? 'bg-emerald-50 dark:bg-emerald-950/35'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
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
                </div>
              </div>
            );
          })
        )}
      </div>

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
          className="fixed z-50 w-56 rounded-md bg-white dark:bg-[#161e2b] border border-slate-300 dark:border-slate-700 shadow-2xl py-1 text-xs text-slate-800 dark:text-slate-100"
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="px-3 py-1.5 border-b border-slate-200 dark:border-slate-800">
            <div className="font-semibold truncate text-[11.5px]">{contextLayer.name}</div>
            <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
              {contextLayer.format} · {contextLayer.crs}
            </div>
          </div>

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
          )}

          {/* Export Layer (expandable format choices) */}
          <div className="border-t border-slate-200 dark:border-slate-800 mt-1 pt-1">
            <button
              type="button"
              onClick={() =>
                setContextMenu((m) => (m ? { ...m, exportExpanded: !m.exportExpanded } : null))
              }
              className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <span className="flex items-center gap-2">
                <Download className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>Export Layer</span>
              </span>
              <ChevronRight
                className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                  contextMenu.exportExpanded ? 'rotate-90' : ''
                }`}
              />
            </button>

            {contextMenu.exportExpanded && (
              <div className="pl-5 pr-1 py-0.5 space-y-0.5 bg-slate-50 dark:bg-slate-900/60">
                {contextLayer.kind === 'vector' ? (
                  <>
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
