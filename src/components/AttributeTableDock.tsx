import React, { useMemo, useState } from 'react';
import { ArrowUpDown, Download, Search, X } from 'lucide-react';
import type { GISLayer } from '../gis/types';
import { layerToCSVWKT, triggerBrowserDownload } from '../gis/formats';

interface AttributeTableDockProps {
  layer: GISLayer | null;
  selectedFeatureIds: Set<string>;
  onSelectFeature: (id: string) => void;
  onUpdateFeatureProperty: (layerId: string, featureId: string, key: string, value: string | number) => void;
  onClose: () => void;
}

export const AttributeTableDock: React.FC<AttributeTableDockProps> = ({
  layer,
  selectedFeatureIds,
  onSelectFeature,
  onUpdateFeatureProperty,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortAsc, setSortAsc] = useState(true);

  const features = layer?.features ?? [];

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

  return (
    <section className="h-[225px] shrink-0 flex flex-col bg-white dark:bg-[#131922] border-t border-slate-300 dark:border-slate-800 select-none">
      {/* Toolbar */}
      <div className="px-3 py-1.5 flex items-center justify-between gap-3 bg-slate-50 dark:bg-[#161d28] border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-slate-800 dark:text-slate-100">
            Attribute Table — {layer.name}
          </span>
          <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {rows.length} / {features.length} records · {layer.crs}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search attributes..."
              className="pl-7 pr-2 py-1 text-xs rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 w-48 focus:outline-none focus:border-emerald-500"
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

      {/* Data Grid */}
      <div className="flex-1 overflow-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead className="sticky top-0 bg-slate-100 dark:bg-slate-900 z-10 border-b border-slate-300 dark:border-slate-700">
            <tr>
              <th className="px-2.5 py-1.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 w-24">
                feature_id
              </th>
              {columns.map((col) => (
                <th
                  key={col}
                  onClick={() => {
                    if (sortKey === col) setSortAsc(!sortAsc);
                    else {
                      setSortKey(col);
                      setSortAsc(true);
                    }
                  }}
                  className="px-2.5 py-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer hover:text-emerald-500 whitespace-nowrap"
                >
                  <span className="inline-flex items-center gap-1">
                    {col}
                    <ArrowUpDown className="w-3 h-3 opacity-50" />
                  </span>
                </th>
              ))}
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
                    return (
                      <td
                        key={col}
                        className={`px-2.5 py-1 whitespace-nowrap ${
                          isNum ? 'font-mono tabular-nums text-right' : 'text-slate-800 dark:text-slate-200'
                        }`}
                      >
                        <input
                          type={isNum ? 'number' : 'text'}
                          value={typeof val === 'boolean' ? String(val) : (val ?? '')}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            onUpdateFeatureProperty(
                              layer.id,
                              f.id,
                              col,
                              isNum ? Number(e.target.value) : e.target.value
                            )
                          }
                          className={`w-full bg-transparent focus:bg-white dark:focus:bg-slate-950 px-1 py-0.5 rounded border border-transparent focus:border-emerald-500 focus:outline-none ${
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
