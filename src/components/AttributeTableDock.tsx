import React, { useMemo, useRef, useState } from 'react';
import { ArrowUpDown, Download, Plus, Search, Trash2, X } from 'lucide-react';
import type { GISLayer, UnitsSystem } from '../gis/types';
import { layerToCSVWKT, triggerBrowserDownload } from '../gis/formats';
import { parseAttributeInputValue } from './FeatureIdentifyPopup';

interface AttributeTableDockProps {
  layer: GISLayer | null;
  units: UnitsSystem;
  selectedFeatureIds: Set<string>;
  onSelectFeature: (id: string) => void;
  onUpdateFeatureProperty: (layerId: string, featureId: string, key: string, value: string | number) => void;
  onAddFeatureProperty: (
    layerId: string,
    key: string,
    value: string | number,
    targetFeatureIds?: string[]
  ) => void;
  onDeleteFeatureProperty: (layerId: string, key: string, targetFeatureIds?: string[]) => void;
  onClose: () => void;
}

export const AttributeTableDock: React.FC<AttributeTableDockProps> = ({
  layer,
  units,
  selectedFeatureIds,
  onSelectFeature,
  onUpdateFeatureProperty,
  onAddFeatureProperty,
  onDeleteFeatureProperty,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortAsc, setSortAsc] = useState(true);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newAttrKey, setNewAttrKey] = useState('');
  const [newAttrVal, setNewAttrVal] = useState('');
  const [addScope, setAddScope] = useState<'all' | 'selected'>('all');
  const [confirmDeleteCol, setConfirmDeleteCol] = useState<string | null>(null);
  const [cellDrafts, setCellDrafts] = useState<Record<string, string>>({});
  const keyInputRef = useRef<HTMLInputElement>(null);

  const features = layer?.features ?? [];

  const selectedInLayer = useMemo(
    () => features.filter((f) => selectedFeatureIds.has(f.id)).map((f) => f.id),
    [features, selectedFeatureIds]
  );

  const columns = useMemo(() => {
    const keys = new Set<string>();
    features.forEach((f) => Object.keys(f.properties).forEach((k) => keys.add(k)));
    return Array.from(keys);
  }, [features]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = features.filter((f) => {
      if (!q) return true;
      return (
        f.id.toLowerCase().includes(q) ||
        Object.values(f.properties).some((v) => String(v ?? '').toLowerCase().includes(q))
      );
    });
    if (sortKey) {
      list = [...list].sort((a, b) => {
        const av = a.properties[sortKey] ?? '';
        const bv = b.properties[sortKey] ?? '';
        if (typeof av === 'number' && typeof bv === 'number') {
          return sortAsc ? av - bv : bv - av;
        }
        return sortAsc
          ? String(av).localeCompare(String(bv))
          : String(bv).localeCompare(String(av));
      });
    }
    return list;
  }, [features, query, sortKey, sortAsc]);

  if (!layer) return null;

  const handleAddSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedKey = newAttrKey.trim();
    if (!cleanedKey) return;
    const targetIds =
      addScope === 'selected' && selectedInLayer.length > 0 ? selectedInLayer : undefined;
    onAddFeatureProperty(layer.id, cleanedKey, parseAttributeInputValue(newAttrVal), targetIds);
    setNewAttrKey('');
    setNewAttrVal('');
    keyInputRef.current?.focus();
  };

  return (
    <section className="h-[245px] shrink-0 flex flex-col bg-white dark:bg-[#131922] border-t border-slate-300 dark:border-slate-800 select-none">
      {/* Toolbar */}
      <div className="px-3 py-1.5 flex items-center justify-between gap-3 bg-slate-50 dark:bg-[#161d28] border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2 text-xs min-w-0">
          <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">
            Attribute Table — {layer.name}
          </span>
          <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums whitespace-nowrap">
            {rows.length} / {features.length} records · {columns.length} fields ·{' '}
            {units === 'imperial' ? 'Imperial (ft / ac)' : 'Metric (m / ha)'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setShowAddForm((v) => !v);
              setTimeout(() => keyInputRef.current?.focus(), 20);
            }}
            className={`px-2 py-1 text-xs font-medium rounded border flex items-center gap-1 transition-colors ${
              showAddForm
                ? 'bg-emerald-600 text-white border-emerald-500'
                : 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Attribute</span>
          </button>

          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search attributes..."
              className="pl-7 pr-2 py-1 text-xs rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 w-44 focus:outline-none focus:border-emerald-500"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              const csv = layerToCSVWKT(layer);
              triggerBrowserDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${layer.id}.csv`);
            }}
            className="px-2 py-1 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV/WKT</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close Attribute Table"
            className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Inline Add Key-Value Pair Bar */}
      {showAddForm && (
        <form
          onSubmit={handleAddSubmit}
          className="px-3 py-1.5 flex flex-wrap items-center gap-2 bg-emerald-50/70 dark:bg-emerald-950/25 border-b border-emerald-200 dark:border-emerald-900/60 text-xs"
        >
          <span className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
            New Key-Value:
          </span>
          <input
            ref={keyInputRef}
            type="text"
            value={newAttrKey}
            onChange={(e) => setNewAttrKey(e.target.value)}
            placeholder={
              units === 'imperial'
                ? 'Attribute key (e.g. owner, elevation_ft)'
                : 'Attribute key (e.g. owner, elevation_m)'
            }
            className="px-2 py-1 text-xs font-mono rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 w-52 focus:outline-none focus:border-emerald-500"
          />
          <input
            type="text"
            value={newAttrVal}
            onChange={(e) => setNewAttrVal(e.target.value)}
            placeholder="Value (optional)"
            className="px-2 py-1 text-xs rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 w-44 focus:outline-none focus:border-emerald-500"
          />
          <select
            value={selectedInLayer.length > 0 ? addScope : 'all'}
            onChange={(e) => setAddScope(e.target.value as 'all' | 'selected')}
            disabled={selectedInLayer.length === 0}
            title="Apply new key-value pair to all features or only selected features"
            className="px-2 py-1 text-xs rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 focus:outline-none focus:border-emerald-500 disabled:opacity-60"
          >
            <option value="all">All features ({features.length})</option>
            <option value="selected">
              Selected only ({selectedInLayer.length})
            </option>
          </select>
          <button
            type="submit"
            disabled={!newAttrKey.trim()}
            className="px-2.5 py-1 text-xs font-medium rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white transition-colors"
          >
            Add Pair
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm(false)}
            className="px-2 py-1 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
          >
            Done
          </button>
        </form>
      )}

      {/* Data Grid */}
      <div className="flex-1 overflow-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead className="sticky top-0 bg-slate-100 dark:bg-slate-900 z-10 border-b border-slate-300 dark:border-slate-700">
            <tr>
              <th className="px-2.5 py-1.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 w-24">
                feature_id
              </th>
              {columns.map((col) => {
                const confirming = confirmDeleteCol === col;
                return (
                  <th
                    key={col}
                    className="px-2.5 py-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap group"
                  >
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          if (sortKey === col) setSortAsc(!sortAsc);
                          else {
                            setSortKey(col);
                            setSortAsc(true);
                          }
                        }}
                        className="inline-flex items-center gap-1 hover:text-emerald-500"
                      >
                        <span>{col}</span>
                        <ArrowUpDown className="w-3 h-3 opacity-50" />
                      </button>
                      {confirming ? (
                        <span className="inline-flex items-center gap-1 ml-1">
                          <button
                            type="button"
                            onClick={() => {
                              onDeleteFeatureProperty(layer.id, col);
                              setConfirmDeleteCol(null);
                              if (sortKey === col) setSortKey(null);
                            }}
                            className="px-1 py-0.5 text-[10px] rounded bg-rose-600 text-white hover:bg-rose-500"
                          >
                            Remove
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteCol(null)}
                            className="text-slate-400 hover:text-slate-200"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteCol(col)}
                          title={`Delete column "${col}" from layer`}
                          className="p-0.5 rounded text-slate-400 opacity-0 group-hover:opacity-100 hover:text-rose-500 hover:bg-rose-500/10 transition-all"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800/80">
            {rows.map((f) => {
              const selected = selectedFeatureIds.has(f.id);
              return (
                <tr
                  key={f.id}
                  onClick={() => onSelectFeature(f.id)}
                  className={`cursor-pointer transition-colors ${
                    selected
                      ? 'bg-emerald-50 dark:bg-emerald-950/40'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <td className="px-2.5 py-1 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {f.id}
                  </td>
                  {columns.map((col) => {
                    const val = f.properties[col];
                    const isNum = typeof val === 'number';
                    const cellKey = `${f.id}::${col}`;
                    const displayVal =
                      cellDrafts[cellKey] !== undefined
                        ? cellDrafts[cellKey]
                        : val === null || val === undefined
                          ? ''
                          : String(val);

                    return (
                      <td
                        key={col}
                        className={`px-2 py-1 whitespace-nowrap ${
                          isNum ? 'font-mono tabular-nums text-right' : 'text-slate-800 dark:text-slate-200'
                        }`}
                      >
                        <input
                          type="text"
                          value={displayVal}
                          placeholder="—"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const nextRaw = e.target.value;
                            setCellDrafts((prev) => ({ ...prev, [cellKey]: nextRaw }));
                            if (nextRaw === '-' || /^-?\d+\.$/.test(nextRaw.trim())) {
                              onUpdateFeatureProperty(layer.id, f.id, col, nextRaw);
                            } else {
                              onUpdateFeatureProperty(
                                layer.id,
                                f.id,
                                col,
                                parseAttributeInputValue(nextRaw)
                              );
                            }
                          }}
                          onBlur={() => {
                            if (cellDrafts[cellKey] !== undefined) {
                              onUpdateFeatureProperty(
                                layer.id,
                                f.id,
                                col,
                                parseAttributeInputValue(cellDrafts[cellKey])
                              );
                              setCellDrafts((prev) => {
                                const copy = { ...prev };
                                delete copy[cellKey];
                                return copy;
                              });
                            }
                          }}
                          className={`w-full min-w-[90px] bg-transparent hover:bg-slate-100/70 dark:hover:bg-slate-800/70 focus:bg-white dark:focus:bg-slate-950 px-1.5 py-0.5 rounded border border-transparent focus:border-emerald-500 focus:outline-none placeholder:text-slate-400 ${
                            isNum ? 'text-right font-mono tabular-nums' : ''
                          }`}
                        />
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
};

