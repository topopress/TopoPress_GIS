import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Download, Keyboard, Search, Settings, Upload, X } from 'lucide-react';
import type { AppSettings, CRSDefinition, KeyboardShortcut, UnitsSystem } from '../gis/types';
import { BUILTIN_CRS_LIST } from '../gis/crs';
import { triggerBrowserDownload } from '../gis/formats';

interface SettingsModalProps {
  settings: AppSettings;
  customCrsList: CRSDefinition[];
  onSaveSettings: (next: AppSettings) => void;
  onAddCustomCrs: (crs: CRSDefinition) => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  customCrsList,
  onSaveSettings,
  onAddCustomCrs,
  onClose,
}) => {
  const [tab, setTab] = useState<'defaults' | 'crs' | 'shortcuts'>('defaults');
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [crsQuery, setCrsQuery] = useState('');
  const [customCode, setCustomCode] = useState('USER:100001');
  const [customName, setCustomName] = useState('Custom Appalachian LCC');
  const [customProj, setCustomProj] = useState(
    '+proj=lcc +lat_1=36.7 +lat_2=38.0 +lat_0=37.2 +lon_0=-82.1 +x_0=0 +y_0=0 +datum=NAD83 +units=m +no_defs'
  );
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const allCrs = useMemo(() => [...BUILTIN_CRS_LIST, ...customCrsList], [customCrsList]);

  const filteredCrs = allCrs.filter((c) => {
    const q = crsQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      c.code.toLowerCase().includes(q) ||
      c.name.toLowerCase().includes(q) ||
      c.category.toLowerCase().includes(q) ||
      c.areaOfUse.toLowerCase().includes(q)
    );
  });

  // Live keyboard shortcut conflict detector
  const shortcutConflicts = useMemo(() => {
    const counts = new Map<string, number>();
    draft.shortcuts.forEach((s) => {
      const k = s.keys.trim().toUpperCase();
      if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
    });
    const dupes = new Set<string>();
    counts.forEach((n, k) => {
      if (n > 1) dupes.add(k);
    });
    return dupes;
  }, [draft.shortcuts]);

  const handleShortcutKeyDown = (e: React.KeyboardEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    const parts: string[] = [];
    if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
    if (e.shiftKey) parts.push('Shift');
    if (e.altKey) parts.push('Alt');
    const keyName = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    parts.push(keyName);
    const combo = parts.join('+');

    setDraft((prev) => ({
      ...prev,
      shortcuts: prev.shortcuts.map((s) => (s.id === id ? { ...s, keys: combo } : s)),
    }));
    setRecordingId(null);
  };

  const handleExportShortcuts = () => {
    triggerBrowserDownload(
      new Blob([JSON.stringify(draft.shortcuts, null, 2)], { type: 'application/json' }),
      'topopress-shortcuts.json'
    );
  };

  const handleImportShortcuts = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as KeyboardShortcut[];
        if (Array.isArray(parsed) && parsed.every((x) => x.id && x.keys)) {
          setDraft((prev) => ({ ...prev, shortcuts: parsed }));
          setImportMsg(`Imported ${parsed.length} shortcuts from ${file.name}`);
        } else {
          setImportMsg('Invalid shortcut JSON format.');
        }
      } catch {
        setImportMsg('Failed to parse shortcut JSON.');
      }
    };
    reader.readAsText(file);
  };

  const handleSaveCustomCrs = () => {
    if (!customCode.trim() || !customProj.trim()) return;
    const newCrs: CRSDefinition = {
      code: customCode.trim(),
      name: customName.trim() || customCode.trim(),
      category: 'Custom',
      units: customProj.includes('us-ft') || customProj.includes('ft') ? 'feet' : 'meters',
      proj4: customProj.trim(),
      wkt: `PROJCS["${customName.trim()}",PROJ4["${customProj.trim()}"]]`,
      areaOfUse: 'User Defined Custom CRS',
    };
    onAddCustomCrs(newCrs);
    setDraft((prev) => ({ ...prev, defaultCrs: newCrs.code }));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
      <div className="w-full max-w-3xl h-[80vh] flex flex-col rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 shadow-2xl overflow-hidden">
        <div className="px-4 py-3 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230]">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-emerald-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              TopoPress GIS Settings
            </h2>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-slate-500 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-4 pt-2.5 flex items-center gap-3 border-b border-slate-200 dark:border-slate-800 text-xs shrink-0">
          {(
            [
              { id: 'defaults', label: 'Project Defaults & Toolbars' },
              { id: 'crs', label: `CRS / Projection Picker (${draft.defaultCrs})` },
              { id: 'shortcuts', label: 'Keyboard Shortcuts' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`pb-2 px-2 font-semibold border-b-2 ${
                tab === t.id
                  ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                  : 'border-transparent text-slate-500'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 text-xs">
          {tab === 'defaults' && (
            <div className="space-y-4 max-w-xl">
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-slate-500 dark:text-slate-400">Theme Mode</span>
                  <select
                    value={draft.theme}
                    onChange={(e) => setDraft({ ...draft, theme: e.target.value as 'dark' | 'light' })}
                    className="w-full px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                  >
                    <option value="dark">Dark Mode (GIS Studio)</option>
                    <option value="light">Light Mode (Drafting Paper)</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-slate-500 dark:text-slate-400">Measurement Units</span>
                  <select
                    value={draft.units}
                    onChange={(e) => setDraft({ ...draft, units: e.target.value as UnitsSystem })}
                    className="w-full px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                  >
                    <option value="imperial">Imperial (ft, mi, acres)</option>
                    <option value="metric">Metric (m, km, ha)</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-slate-500 dark:text-slate-400">Autosave Interval (minutes)</span>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={draft.autosaveMinutes}
                    onChange={(e) => setDraft({ ...draft, autosaveMinutes: Number(e.target.value) })}
                    className="w-full px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-500 dark:text-slate-400">Vertex Snap Tolerance (px)</span>
                  <input
                    type="number"
                    min={4}
                    max={30}
                    value={draft.snapTolerancePx}
                    onChange={(e) => setDraft({ ...draft, snapTolerancePx: Number(e.target.value) })}
                    className="w-full px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-slate-500 dark:text-slate-400">
                  Local Tile Cache Directory (Portable / User-Space Path)
                </span>
                <input
                  type="text"
                  value={draft.cacheDirectory}
                  onChange={(e) => setDraft({ ...draft, cacheDirectory: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono text-[11px]"
                />
              </label>

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <div className="font-semibold text-slate-800 dark:text-slate-100">
                  Visible Toolbars & Cartographic Overlays
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ['project', 'Project & Export Toolbar'],
                      ['navigation', 'Navigation & Select Toolbar'],
                      ['editing', 'Vector Digitizing Toolbar'],
                      ['analysis', 'Terrain & Analysis Toolbar'],
                    ] as const
                  ).map(([k, lbl]) => (
                    <label key={k} className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.toolbars[k]}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            toolbars: { ...draft.toolbars, [k]: e.target.checked },
                          })
                        }
                        className="accent-emerald-600"
                      />
                      <span>{lbl}</span>
                    </label>
                  ))}
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.showGraticule}
                      onChange={(e) => setDraft({ ...draft, showGraticule: e.target.checked })}
                      className="accent-emerald-600"
                    />
                    <span>Show Map Graticule</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.showScaleBar}
                      onChange={(e) => setDraft({ ...draft, showScaleBar: e.target.checked })}
                      className="accent-emerald-600"
                    />
                    <span>Show Scale Bar</span>
                  </label>
                </div>
              </div>
            </div>
          )}

          {tab === 'crs' && (
            <div className="space-y-4">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={crsQuery}
                  onChange={(e) => setCrsQuery(e.target.value)}
                  placeholder="Search EPSG code, WGS84, NAD83, UTM, Virginia State Plane..."
                  className="w-full pl-8 pr-3 py-1.5 rounded bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                />
              </div>

              <div className="max-h-56 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded divide-y divide-slate-200 dark:divide-slate-800">
                {filteredCrs.map((c) => {
                  const active = draft.defaultCrs === c.code;
                  return (
                    <button
                      key={c.code}
                      type="button"
                      onClick={() => setDraft({ ...draft, defaultCrs: c.code })}
                      className={`w-full p-2.5 text-left flex items-start justify-between gap-3 ${
                        active
                          ? 'bg-emerald-50 dark:bg-emerald-950/40'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                            {c.code}
                          </span>
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {c.name}
                          </span>
                        </div>
                        <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                          {c.category} · Units: {c.units} · {c.areaOfUse}
                        </div>
                        <div className="text-[10px] font-mono text-slate-400 mt-0.5 truncate">
                          {c.proj4}
                        </div>
                      </div>
                      {active && <Check className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />}
                    </button>
                  );
                })}
              </div>

              {/* Register Custom PROJ / WKT String */}
              <div className="p-3 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-2">
                <div className="font-semibold text-slate-800 dark:text-slate-100">
                  Register Custom PROJ / WKT Projection
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="text"
                    value={customCode}
                    onChange={(e) => setCustomCode(e.target.value)}
                    placeholder="USER:100001"
                    className="px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono"
                  />
                  <input
                    type="text"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    placeholder="Projection Name"
                    className="col-span-2 px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                  />
                </div>
                <textarea
                  rows={2}
                  value={customProj}
                  onChange={(e) => setCustomProj(e.target.value)}
                  className="w-full px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono text-[10.5px]"
                />
                <button
                  type="button"
                  onClick={handleSaveCustomCrs}
                  className="px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
                >
                  Add & Activate Custom CRS
                </button>
              </div>
            </div>
          )}

          {tab === 'shortcuts' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                  <Keyboard className="w-4 h-4 text-emerald-500" />
                  <span>Click any key binding and press a new key combination.</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json"
                    onChange={handleImportShortcuts}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 flex items-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Upload className="w-3 h-3" />
                    <span>Import JSON</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportShortcuts}
                    className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 flex items-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Download className="w-3 h-3" />
                    <span>Export JSON</span>
                  </button>
                </div>
              </div>

              {shortcutConflicts.size > 0 && (
                <div className="p-2 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>
                    Shortcut conflict detected on: {Array.from(shortcutConflicts).join(', ')}. Rebind to resolve.
                  </span>
                </div>
              )}

              {importMsg && (
                <div className="p-2 rounded bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300">
                  {importMsg}
                </div>
              )}

              <div className="border border-slate-200 dark:border-slate-800 rounded divide-y divide-slate-200 dark:divide-slate-800">
                {draft.shortcuts.map((sc) => {
                  const isConflict = shortcutConflicts.has(sc.keys.trim().toUpperCase());
                  const isRec = recordingId === sc.id;
                  return (
                    <div
                      key={sc.id}
                      className="px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/40"
                    >
                      <div>
                        <span className="font-medium text-slate-800 dark:text-slate-100">
                          {sc.action}
                        </span>
                        <span className="ml-2 text-[10.5px] text-slate-500">{sc.category}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setRecordingId(sc.id)}
                        onKeyDown={(e) => isRec && handleShortcutKeyDown(e, sc.id)}
                        className={`px-2.5 py-1 rounded font-mono text-[11px] border min-w-[110px] text-center ${
                          isRec
                            ? 'border-emerald-500 bg-emerald-600 text-white'
                            : isConflict
                              ? 'border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-300'
                              : 'border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900'
                        }`}
                      >
                        {isRec ? 'Press keys...' : sc.keys}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 flex items-center justify-end gap-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230]">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={shortcutConflicts.size > 0}
            onClick={() => {
              onSaveSettings(draft);
              onClose();
            }}
            className="px-4 py-1.5 text-xs font-semibold rounded bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
          >
            Save & Apply Settings
          </button>
        </div>
      </div>
    </div>
  );
};
