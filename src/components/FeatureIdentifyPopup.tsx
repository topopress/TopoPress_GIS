import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, GripHorizontal, Info, Plus, Search, Table2, Trash2, X } from 'lucide-react';
import type { GeoFeature, GISLayer, LonLat, UnitsSystem } from '../gis/types';
import { formatCoordinate } from '../gis/crs';
import { polygonAreaSqM, polylineLengthM } from '../gis/geoprocessing';

/** Parse user-entered attribute string into number if strictly numeric, otherwise keep string */
export function parseAttributeInputValue(raw: string): string | number {
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  return raw;
}

export interface AttributeKeyValueTableProps {
  properties: Record<string, string | number | boolean | null>;
  maxHeightClass?: string;
  compact?: boolean;
  onUpdateProperty?: (key: string, value: string | number) => void;
  onAddProperty?: (key: string, value: string | number) => void;
  onDeleteProperty?: (key: string) => void;
}

/**
 * Clean 2-column Key / Value attribute table used in both the Inspector tab
 * and the floating Identify popup window. Supports inline editing, adding new
 * Key-Value pairs, and removing keys when callbacks are provided.
 */
export const AttributeKeyValueTable: React.FC<AttributeKeyValueTableProps> = ({
  properties,
  maxHeightClass = 'max-h-[380px]',
  compact = false,
  onUpdateProperty,
  onAddProperty,
  onDeleteProperty,
}) => {
  const [filterText, setFilterText] = useState('');
  const [newKey, setNewKey] = useState('');
  const [newVal, setNewVal] = useState('');
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const keyInputRef = useRef<HTMLInputElement>(null);

  const isEditable = Boolean(onUpdateProperty || onAddProperty || onDeleteProperty);

  // Reset local draft text when properties object identity changes externally
  useEffect(() => {
    setDraftValues({});
  }, [properties]);

  const rows = useMemo(() => {
    const entries = Object.entries(properties);
    const q = filterText.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      ([k, v]) => k.toLowerCase().includes(q) || String(v ?? '').toLowerCase().includes(q)
    );
  }, [properties, filterText]);

  const totalCount = Object.keys(properties).length;

  const handleSubmitNewPair = (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleanedKey = newKey.trim();
    if (!cleanedKey || !onAddProperty) return;
    onAddProperty(cleanedKey, parseAttributeInputValue(newVal));
    setNewKey('');
    setNewVal('');
    keyInputRef.current?.focus();
  };

  return (
    <div className="space-y-1.5">
      {totalCount > 6 && (
        <div className="relative">
          <Search className="w-3 h-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={`Filter ${totalCount} attributes...`}
            className="w-full pl-6 pr-6 py-1 text-[11px] rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500"
          />
          {filterText && (
            <button
              type="button"
              onClick={() => setFilterText('')}
              title="Clear filter"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      )}

      <div
        className={`border border-slate-300 dark:border-slate-700 rounded overflow-auto ${maxHeightClass} bg-white dark:bg-[#11161f]`}
      >
        <table className="w-full border-collapse text-left table-fixed">
          <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-800/95 text-[10.5px] uppercase tracking-wider text-slate-600 dark:text-slate-300 border-b border-slate-300 dark:border-slate-700">
            <tr>
              <th
                className={`${compact ? 'w-[40%] px-2 py-1.5' : 'w-[36%] px-2.5 py-1.5'} font-semibold border-r border-slate-200 dark:border-slate-700`}
              >
                Attribute
              </th>
              <th className={`${compact ? 'px-2 py-1.5' : 'px-2.5 py-1.5'} font-semibold`}>
                Value
              </th>
              {onDeleteProperty && <th className="w-7 px-1 py-1.5" aria-label="Actions" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-[11.5px]">
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={onDeleteProperty ? 3 : 2}
                  className="px-3 py-4 text-center text-slate-400 dark:text-slate-500 text-[11px]"
                >
                  {totalCount === 0
                    ? isEditable
                      ? 'No attributes yet — add a Key / Value pair below.'
                      : 'No attributes on this feature.'
                    : 'No matching attributes.'}
                </td>
              </tr>
            ) : (
              rows.map(([k, v]) => {
                const isEmpty = v === null || v === undefined || v === '';
                const isNumber = typeof v === 'number';
                const displayVal =
                  draftValues[k] !== undefined
                    ? draftValues[k]
                    : v === null || v === undefined
                      ? ''
                      : String(v);

                return (
                  <tr
                    key={k}
                    className="group odd:bg-white even:bg-slate-50/75 dark:odd:bg-[#11161f] dark:even:bg-[#161d29] hover:bg-emerald-50/60 dark:hover:bg-emerald-950/30 transition-colors"
                  >
                    <td
                      className={`${compact ? 'px-2 py-1' : 'px-2.5 py-1.5'} align-middle font-mono text-[11px] font-medium text-slate-600 dark:text-slate-300 border-r border-slate-200 dark:border-slate-800 break-words select-text`}
                    >
                      {k}
                    </td>
                    <td
                      className={`${compact ? 'px-1.5 py-0.5' : 'px-2 py-1'} align-middle text-slate-900 dark:text-slate-100 break-words`}
                    >
                      {onUpdateProperty ? (
                        <input
                          type="text"
                          value={displayVal}
                          placeholder="—"
                          onChange={(e) => {
                            const nextRaw = e.target.value;
                            setDraftValues((prev) => ({ ...prev, [k]: nextRaw }));
                            // Avoid prematurely converting intermediate numeric states like "-" or "12."
                            if (nextRaw === '-' || /^-?\d+\.$/.test(nextRaw.trim())) {
                              onUpdateProperty(k, nextRaw);
                            } else {
                              onUpdateProperty(k, parseAttributeInputValue(nextRaw));
                            }
                          }}
                          onBlur={() => {
                            if (draftValues[k] !== undefined) {
                              onUpdateProperty(k, parseAttributeInputValue(draftValues[k]));
                              setDraftValues((prev) => {
                                const copy = { ...prev };
                                delete copy[k];
                                return copy;
                              });
                            }
                          }}
                          className={`w-full px-1.5 py-0.5 rounded bg-transparent hover:bg-white/80 dark:hover:bg-slate-900/70 focus:bg-white dark:focus:bg-slate-950 border border-transparent focus:border-emerald-500 focus:outline-none text-[11.5px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 ${
                            isNumber ? 'font-mono tabular-nums' : ''
                          }`}
                        />
                      ) : isEmpty ? (
                        <span className="text-slate-400 dark:text-slate-600">—</span>
                      ) : (
                        <span
                          className={`whitespace-pre-wrap select-text ${
                            isNumber ? 'font-mono tabular-nums' : ''
                          }`}
                        >
                          {String(v)}
                        </span>
                      )}
                    </td>
                    {onDeleteProperty && (
                      <td className="px-1 py-0.5 align-middle text-center">
                        <button
                          type="button"
                          onClick={() => onDeleteProperty(k)}
                          title={`Delete "${k}" attribute`}
                          className="p-1 rounded text-slate-400 opacity-50 group-hover:opacity-100 hover:text-rose-500 hover:bg-rose-500/10 transition-all"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Inline Add Key-Value Pair Bar */}
      {onAddProperty && (
        <form
          onSubmit={handleSubmitNewPair}
          className="flex items-center gap-1 pt-0.5"
        >
          <input
            ref={keyInputRef}
            type="text"
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
            placeholder="New key..."
            className="w-[38%] px-2 py-1 text-[11px] font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500"
          />
          <input
            type="text"
            value={newVal}
            onChange={(e) => setNewVal(e.target.value)}
            placeholder="Value..."
            className="flex-1 min-w-0 px-2 py-1 text-[11px] rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500"
          />
          <button
            type="submit"
            disabled={!newKey.trim()}
            title="Add Key-Value pair to feature"
            className="px-2 py-1 rounded text-[11px] font-medium bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white flex items-center gap-1 shrink-0 transition-colors"
          >
            <Plus className="w-3 h-3" />
            <span>Add</span>
          </button>
        </form>
      )}
    </div>
  );
};

interface FeatureIdentifyPopupProps {
  layer: GISLayer;
  feature: GeoFeature;
  units: UnitsSystem;
  crs: string;
  onUpdateFeatureProperty?: (layerId: string, featureId: string, key: string, value: string | number) => void;
  onAddFeatureProperty?: (layerId: string, key: string, value: string | number, targetFeatureIds?: string[]) => void;
  onDeleteFeatureProperty?: (layerId: string, key: string, targetFeatureIds?: string[]) => void;
  onOpenAttributeTable: () => void;
  onClose: () => void;
}

function summarizeGeometry(feature: GeoFeature, units: UnitsSystem, crs: string): string {
  if (feature.geometry.type === 'Point') {
    return formatCoordinate(feature.geometry.coordinates as LonLat, crs);
  }
  if (feature.geometry.type === 'LineString') {
    const pts = feature.geometry.coordinates as LonLat[];
    const lenM = polylineLengthM(pts);
    const lenStr =
      units === 'imperial'
        ? lenM * 3.28084 >= 5280
          ? `${((lenM * 3.28084) / 5280).toFixed(2)} mi`
          : `${Math.round(lenM * 3.28084).toLocaleString()} ft`
        : lenM >= 1000
          ? `${(lenM / 1000).toFixed(2)} km`
          : `${Math.round(lenM).toLocaleString()} m`;
    return `${lenStr} · ${pts.length} vertices`;
  }
  const rings = feature.geometry.coordinates as LonLat[][];
  const outer = rings[0] ?? [];
  let areaSqM = polygonAreaSqM(outer);
  for (let i = 1; i < rings.length; i++) {
    areaSqM = Math.max(0, areaSqM - polygonAreaSqM(rings[i]));
  }
  const areaStr =
    units === 'imperial'
      ? `${(areaSqM / 4046.8564224).toFixed(2)} ac`
      : areaSqM >= 10000
        ? `${(areaSqM / 10000).toFixed(2)} ha`
        : `${Math.round(areaSqM).toLocaleString()} m²`;
  const perimM = polylineLengthM(outer);
  const perimStr =
    units === 'imperial'
      ? perimM * 3.28084 >= 5280
        ? `${((perimM * 3.28084) / 5280).toFixed(2)} mi`
        : `${Math.round(perimM * 3.28084).toLocaleString()} ft`
      : perimM >= 1000
        ? `${(perimM / 1000).toFixed(2)} km`
        : `${Math.round(perimM).toLocaleString()} m`;
  return `Area: ${areaStr} · Perim: ${perimStr}`;
}

export const FeatureIdentifyPopup: React.FC<FeatureIdentifyPopupProps> = ({
  layer,
  feature,
  units,
  crs,
  onUpdateFeatureProperty,
  onAddFeatureProperty,
  onDeleteFeatureProperty,
  onOpenAttributeTable,
  onClose,
}) => {
  const popupRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);

  // Initial floating position near top-right of map area, preserved as user clicks across features
  const [pos, setPos] = useState<{ x: number; y: number }>(() => {
    const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    return { x: Math.max(24, winW - 460), y: 92 };
  });

  // Clamp into viewport on window resize
  useEffect(() => {
    const clamp = () => {
      const el = popupRef.current;
      const w = el?.offsetWidth ?? 420;
      const h = el?.offsetHeight ?? 360;
      setPos((p) => ({
        x: Math.max(8, Math.min(window.innerWidth - w - 8, p.x)),
        y: Math.max(44, Math.min(window.innerHeight - Math.min(h, 160) - 8, p.y)),
      }));
    };
    window.addEventListener('resize', clamp);
    return () => window.removeEventListener('resize', clamp);
  }, []);

  const handleDragStart = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = pos.x;
    const origY = pos.y;

    const onMove = (ev: MouseEvent) => {
      const el = popupRef.current;
      const w = el?.offsetWidth ?? 420;
      const nx = Math.max(8, Math.min(window.innerWidth - w - 8, origX + (ev.clientX - startX)));
      const ny = Math.max(44, Math.min(window.innerHeight - 80, origY + (ev.clientY - startY)));
      setPos({ x: nx, y: ny });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const titleText = useMemo(() => {
    const p = feature.properties;
    const nameKey = Object.keys(p).find((k) => k.toLowerCase() === 'name');
    if (nameKey && p[nameKey]) return String(p[nameKey]);
    const firstNonEmpty = Object.values(p).find((v) => v !== null && v !== undefined && String(v).trim() !== '');
    if (firstNonEmpty !== undefined) return String(firstNonEmpty);
    return `${feature.geometry.type} Feature`;
  }, [feature]);

  const fieldCount = Object.keys(feature.properties).length;
  const geomSummary = useMemo(() => summarizeGeometry(feature, units, crs), [feature, units, crs]);

  const handleCopyTable = () => {
    const tsv = [
      'Attribute\tValue',
      ...Object.entries(feature.properties).map(
        ([k, v]) => `${k}\t${v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ')}`
      ),
    ].join('\n');
    navigator.clipboard?.writeText(tsv).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div
      ref={popupRef}
      style={{ left: pos.x, top: pos.y }}
      className="fixed z-40 w-[420px] max-w-[calc(100vw-24px)] rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 shadow-2xl flex flex-col overflow-hidden"
    >
      {/* Draggable Header Bar */}
      <div
        onMouseDown={handleDragStart}
        className="px-3 py-2 bg-slate-100 dark:bg-[#101620] border-b border-slate-300 dark:border-slate-700 flex items-center justify-between gap-2 cursor-move select-none"
      >
        <div className="flex items-center gap-2 min-w-0">
          <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <Info className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
              {titleText}
            </div>
            <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400 truncate">
              {layer.name} · {feature.geometry.type} · {fieldCount} {fieldCount === 1 ? 'field' : 'fields'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleCopyTable}
            title="Copy attributes as tab-separated table"
            className="p-1 rounded text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-200 dark:hover:bg-slate-800"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close Identify Popup (Esc)"
            className="p-1 rounded text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200 dark:hover:bg-slate-800"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Organized Key/Value Attribute Table */}
      <div className="p-2.5 bg-slate-50/50 dark:bg-[#131922]">
        <AttributeKeyValueTable
          properties={feature.properties}
          maxHeightClass="max-h-[360px]"
          onUpdateProperty={
            onUpdateFeatureProperty
              ? (k, v) => onUpdateFeatureProperty(layer.id, feature.id, k, v)
              : undefined
          }
          onAddProperty={
            onAddFeatureProperty
              ? (k, v) => onAddFeatureProperty(layer.id, k, v, [feature.id])
              : undefined
          }
          onDeleteProperty={
            onDeleteFeatureProperty
              ? (k) => onDeleteFeatureProperty(layer.id, k, [feature.id])
              : undefined
          }
        />
      </div>

      {/* Geometry Summary & Attribute Table Footer */}
      <div className="px-3 py-1.5 bg-slate-100 dark:bg-[#101620] border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-[10.5px]">
        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
          {geomSummary}
        </span>
        <button
          type="button"
          onClick={onOpenAttributeTable}
          className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium flex items-center gap-1 shrink-0"
        >
          <Table2 className="w-3 h-3" />
          <span>Full Table</span>
        </button>
      </div>
    </div>
  );
};
