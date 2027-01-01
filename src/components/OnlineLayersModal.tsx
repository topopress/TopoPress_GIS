import React, { useState } from 'react';
import { Globe, Plus, X } from 'lucide-react';
import type { GISLayer, LayerKind } from '../gis/types';
import { ONLINE_LAYER_CATALOG, templateToLayer } from '../gis/onlineCatalog';

interface OnlineLayersModalProps {
  onAddLayer: (layer: GISLayer) => void;
  onClose: () => void;
}

export const OnlineLayersModal: React.FC<OnlineLayersModalProps> = ({ onAddLayer, onClose }) => {
  const [tab, setTab] = useState<'catalog' | 'custom'>('catalog');
  const [category, setCategory] = useState<string>('All');
  const [customName, setCustomName] = useState('Custom USGS / XYZ Service');
  const [customKind, setCustomKind] = useState<LayerKind>('xyz');
  const [customUrl, setCustomUrl] = useState(
    'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}'
  );
  const [customWmsLayers, setCustomWmsLayers] = useState('0');
  const [customCrs, setCustomCrs] = useState('EPSG:3857');
  const [customMaxZoom, setCustomMaxZoom] = useState('16');

  const categories = ['All', 'USGS Topographic', 'USGS 3DEP Elevation', 'Aerial / Satellite', 'Street & Basemap'];
  const items = ONLINE_LAYER_CATALOG.filter((t) => category === 'All' || t.category === category);

  const handleAddCustom = () => {
    if (!customUrl.trim()) return;
    onAddLayer({
      id: `custom-online-${Date.now()}`,
      name: customName.trim() || 'Custom Online Layer',
      kind: customKind,
      group: 'Online Basemaps',
      visible: true,
      opacity: 1,
      blendMode: 'source-over',
      crs: customCrs,
      format: customKind.toUpperCase(),
      sourceUrl: customUrl.trim(),
      wmsLayers: customKind === 'wms' ? customWmsLayers : undefined,
      attribution: 'Custom Service',
      metadata: {
        fallbackStyle: 'topo',
        maxNativeZoom: String(Math.max(1, Math.min(22, Number(customMaxZoom) || 18))),
      },
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-2xl rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 shadow-2xl overflow-hidden">
        <div className="px-4 py-3 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230]">
          <div className="flex items-center gap-2">
            <Globe className="w-4 h-4 text-sky-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Add Online Layer (USGS / Google / 3DEP / NAIP / XYZ / WMS / WMTS)
            </h2>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-slate-500 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode tabs */}
        <div className="px-4 pt-3 flex items-center gap-2 border-b border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setTab('catalog')}
            className={`pb-2 px-2 text-xs font-semibold border-b-2 ${
              tab === 'catalog'
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500'
            }`}
          >
            Preconfigured Catalog
          </button>
          <button
            type="button"
            onClick={() => setTab('custom')}
            className={`pb-2 px-2 text-xs font-semibold border-b-2 ${
              tab === 'custom'
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500'
            }`}
          >
            Custom XYZ / WMS / WMTS Endpoint
          </button>
        </div>

        {tab === 'catalog' ? (
          <div className="p-4 space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className={`px-2.5 py-1 text-xs rounded border ${
                    category === cat
                      ? 'bg-emerald-600 text-white border-emerald-500'
                      : 'bg-slate-50 dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="max-h-[340px] overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded">
              {items.map((tpl) => (
                <div
                  key={tpl.id}
                  className="p-3 flex items-center justify-between gap-4 hover:bg-slate-50 dark:hover:bg-slate-800/40"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {tpl.name}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {tpl.description}
                    </div>
                    <div className="text-[10.5px] font-mono text-slate-400 mt-1 truncate">
                      {tpl.kind.toUpperCase()} · {tpl.crs} · Max native z{tpl.maxNativeZoom} · {tpl.provider}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onAddLayer(templateToLayer(tpl));
                      onClose();
                    }}
                    className="px-3 py-1.5 text-xs font-medium rounded bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1 shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="p-4 space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Layer Name</span>
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Protocol</span>
                <select
                  value={customKind}
                  onChange={(e) => setCustomKind(e.target.value as LayerKind)}
                  className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                >
                  <option value="xyz">XYZ Slippy Tiles</option>
                  <option value="wms">OGC WMS</option>
                  <option value="wmts">OGC WMTS</option>
                </select>
              </label>
            </div>
            <label className="block space-y-1">
              <span className="text-slate-500 dark:text-slate-400">
                Endpoint URL (use {'{z}/{x}/{y}'} for XYZ)
              </span>
              <input
                type="text"
                value={customUrl}
                onChange={(e) => setCustomUrl(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono text-[11px]"
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">CRS</span>
                <input
                  type="text"
                  value={customCrs}
                  onChange={(e) => setCustomCrs(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono"
                />
              </label>
              {customKind === 'wms' ? (
                <label className="space-y-1">
                  <span className="text-slate-500 dark:text-slate-400">WMS LAYERS Parameter</span>
                  <input
                    type="text"
                    value={customWmsLayers}
                    onChange={(e) => setCustomWmsLayers(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono"
                  />
                </label>
              ) : (
                <label className="space-y-1">
                  <span className="text-slate-500 dark:text-slate-400">Max Native Tile Zoom (Overzooms Beyond)</span>
                  <input
                    type="number"
                    min={1}
                    max={22}
                    value={customMaxZoom}
                    onChange={(e) => setCustomMaxZoom(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono"
                  />
                </label>
              )}
            </div>
            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleAddCustom}
                className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
              >
                Connect Service
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
