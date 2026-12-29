import React, { useState } from 'react';
import {
  Eye,
  EyeOff,
  Globe,
  GripVertical,
  Layers,
  Mountain,
  PanelLeftClose,
  Plus,
  Search,
  Table2,
  Trash2,
  Upload,
} from 'lucide-react';
import type { BlendMode, GISLayer } from '../gis/types';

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
  onOpenAttributeTable,
  onOpenOnlineCatalog,
  onImportFile,
  onCollapse,
}) => {
  const [filter, setFilter] = useState('');
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);

  const activeLayer = layers.find((l) => l.id === activeLayerId) ?? null;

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

      {/* Layer Tree List (Drag-and-Drop Reorderable) */}
      <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
        {filtered.map(({ layer, index }) => {
          const isActive = layer.id === activeLayerId;
          const isOver = dragOverIdx === index && dragIdx !== index;
          return (
            <div
              key={layer.id}
              draggable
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
              onDoubleClick={() => onZoomToLayer(layer.id)}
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
                {layer.kind === 'vector' && (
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
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteLayer(layer.id);
                  }}
                  title="Remove Layer"
                  className="opacity-0 group-hover:opacity-100 p-0.5 text-slate-400 hover:text-rose-500 transition-opacity"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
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
              </div>
            </div>
          );
        })}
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
    </aside>
  );
};
