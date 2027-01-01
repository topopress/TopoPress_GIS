import React from 'react';
import {
  Activity,
  ArrowUpDown,
  BookOpen,
  Box,
  CircleDot,
  Compass,
  Download,
  FolderOpen,
  Globe,
  Hand,
  Info,
  Layers,
  Magnet,
  Map,
  Maximize2,
  MinusCircle,
  MousePointer2,
  Mountain,
  Move,
  Pentagon,
  Pickaxe,
  PlusCircle,
  Printer,
  Redo2,
  Ruler,
  Scissors,
  Settings,
  Spline,
  Square,
  SquareDashed,
  Trash2,
  Undo2,
  WifiOff,
  X,
} from 'lucide-react';
import type { AppSettings, MapTool, ViewportMode } from '../gis/types';

interface ToolbarProps {
  activeTool: MapTool;
  viewportMode: ViewportMode;
  settings: AppSettings;
  canUndo: boolean;
  canRedo: boolean;
  selectedCount: number;
  hasProfile: boolean;
  onSelectTool: (tool: MapTool) => void;
  onClearProfile: () => void;
  onViewportModeChange: (mode: ViewportMode) => void;
  onUndo: () => void;
  onRedo: () => void;
  onImportFile: () => void;
  onOpenOnlineCatalog: () => void;
  onOpenContourModal: () => void;
  onOpenTerrainCompare: () => void;
  onOpenMiningWorkbench: () => void;
  onOpenPrintComposer: () => void;
  onOpenExportDialog: () => void;
  onOpenWebViewer: () => void;
  onOpenSettings: () => void;
  onOpenHelpManual: () => void;
  onToggleSnap: () => void;
  onToggleOffline: () => void;
  onZoomFullExtent: () => void;
  onDeleteSelected: () => void;
  onVectorOp: (op: 'buffer' | 'simplify' | 'merge' | 'dissolve' | 'clip') => void;
}

const ToolBtn: React.FC<{
  active?: boolean;
  disabled?: boolean;
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ active, disabled, title, onClick, children }) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onClick}
    title={title}
    className={`h-7 px-2 flex items-center gap-1.5 rounded text-xs font-medium whitespace-nowrap transition-colors ${
      disabled
        ? 'opacity-35 cursor-not-allowed text-slate-500'
        : active
          ? 'bg-emerald-600 text-white shadow-xs'
          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-800'
    }`}
  >
    {children}
  </button>
);

const Sep = () => <div className="h-5 w-px bg-slate-300 dark:bg-slate-700 mx-1 shrink-0" />;

export const Toolbar: React.FC<ToolbarProps> = ({
  activeTool,
  viewportMode,
  settings,
  canUndo,
  canRedo,
  selectedCount,
  hasProfile,
  onSelectTool,
  onClearProfile,
  onViewportModeChange,
  onUndo,
  onRedo,
  onImportFile,
  onOpenOnlineCatalog,
  onOpenContourModal,
  onOpenTerrainCompare,
  onOpenMiningWorkbench,
  onOpenPrintComposer,
  onOpenExportDialog,
  onOpenWebViewer,
  onOpenSettings,
  onOpenHelpManual,
  onToggleSnap,
  onToggleOffline,
  onZoomFullExtent,
  onDeleteSelected,
  onVectorOp,
}) => {
  const { toolbars } = settings;
  const anyVisible = toolbars.project || toolbars.navigation || toolbars.editing || toolbars.analysis;
  if (!anyVisible) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-y-1 px-2.5 py-1.5 bg-slate-50 dark:bg-[#141a24] border-b border-slate-300 dark:border-slate-800 shrink-0 select-none">
      <div className="flex flex-wrap items-center gap-0.5">
        {/* Project & I/O Toolbar */}
        {toolbars.project && (
          <>
            <ToolBtn title="Import Vector or DEM File (GeoJSON, KML, KMZ, GPX, GeoTIFF, ASC, XYZ)" onClick={onImportFile}>
              <FolderOpen className="w-3.5 h-3.5" />
              <span className="hidden 2xl:inline">Import</span>
            </ToolBtn>
            <ToolBtn title="Add Online Layer (USGS Topo, 3DEP, NAIP, XYZ/WMS)" onClick={onOpenOnlineCatalog}>
              <Globe className="w-3.5 h-3.5 text-sky-500" />
              <span className="hidden xl:inline">Online</span>
            </ToolBtn>
            <ToolBtn title="Quick Map Layout / Print Composer (Ctrl+P)" onClick={onOpenPrintComposer}>
              <Printer className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Print</span>
            </ToolBtn>
            <ToolBtn title="High-Resolution Export & Save for Web" onClick={onOpenExportDialog}>
              <Download className="w-3.5 h-3.5" />
              <span className="hidden 2xl:inline">Export</span>
            </ToolBtn>
            <ToolBtn title="Preview Standalone GitHub Pages Dropbox Viewer" onClick={onOpenWebViewer}>
              <Compass className="w-3.5 h-3.5 text-emerald-500" />
              <span className="hidden xl:inline">Web Viewer</span>
            </ToolBtn>
            <Sep />
          </>
        )}

        {/* Navigation & Inspection Toolbar */}
        {toolbars.navigation && (
          <>
            <ToolBtn active={activeTool === 'pan'} title="Pan Map (H)" onClick={() => onSelectTool('pan')}>
              <Hand className="w-3.5 h-3.5" />
            </ToolBtn>
            <ToolBtn active={activeTool === 'select'} title="Select Feature (V)" onClick={() => onSelectTool('select')}>
              <MousePointer2 className="w-3.5 h-3.5" />
            </ToolBtn>
            <ToolBtn active={activeTool === 'identify'} title="Identify Attributes (I)" onClick={() => onSelectTool('identify')}>
              <Info className="w-3.5 h-3.5" />
            </ToolBtn>
            <ToolBtn title="Zoom to Full Project Extent" onClick={onZoomFullExtent}>
              <Maximize2 className="w-3.5 h-3.5" />
            </ToolBtn>
            <Sep />
          </>
        )}

        {/* Vector Digitizing & Editing Toolbar */}
        {toolbars.editing && (
          <>
            <ToolBtn active={activeTool === 'draw-point'} title="Digitize Point (P)" onClick={() => onSelectTool('draw-point')}>
              <CircleDot className="w-3.5 h-3.5" />
            </ToolBtn>
            <ToolBtn active={activeTool === 'draw-line'} title="Digitize LineString (E)" onClick={() => onSelectTool('draw-line')}>
              <Spline className="w-3.5 h-3.5" />
            </ToolBtn>
            <ToolBtn active={activeTool === 'draw-polygon'} title="Digitize Polygon (G)" onClick={() => onSelectTool('draw-polygon')}>
              <Pentagon className="w-3.5 h-3.5" />
            </ToolBtn>
            <ToolBtn
              active={activeTool === 'draw-rectangle'}
              title="Digitize Rectangle — Hold Shift for Perfect Square (R)"
              onClick={() => onSelectTool('draw-rectangle')}
            >
              <Square className="w-3.5 h-3.5" />
            </ToolBtn>
            <ToolBtn active={activeTool === 'edit-vertex'} title="Move Vertices — Drag handles on selected feature" onClick={() => onSelectTool('edit-vertex')}>
              <Move className="w-3.5 h-3.5" />
            </ToolBtn>
            <ToolBtn active={activeTool === 'add-vertex'} title="Add Vertex — Click an edge or midpoint on selected Line/Polygon" onClick={() => onSelectTool('add-vertex')}>
              <PlusCircle className="w-3.5 h-3.5 text-emerald-500" />
            </ToolBtn>
            <ToolBtn active={activeTool === 'delete-vertex'} title="Delete Vertex — Click a vertex handle on selected Line/Polygon to remove it" onClick={() => onSelectTool('delete-vertex')}>
              <MinusCircle className="w-3.5 h-3.5 text-rose-500" />
            </ToolBtn>
            <ToolBtn active={activeTool === 'split-line'} title="Split Line Feature" onClick={() => onSelectTool('split-line')}>
              <Scissors className="w-3.5 h-3.5" />
            </ToolBtn>
            <button
              type="button"
              disabled={selectedCount === 0}
              onClick={onDeleteSelected}
              title={
                selectedCount > 0
                  ? `Delete ${selectedCount} selected ${selectedCount === 1 ? 'feature' : 'features'} (Delete)`
                  : 'Delete Selected Feature (select a vector feature first)'
              }
              className={`h-7 px-2 flex items-center gap-1 rounded text-xs font-medium whitespace-nowrap transition-colors ${
                selectedCount === 0
                  ? 'opacity-35 cursor-not-allowed text-slate-500'
                  : 'text-rose-600 dark:text-rose-400 hover:bg-rose-500/15'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5" />
              {selectedCount > 0 && <span className="hidden xl:inline">Delete ({selectedCount})</span>}
            </button>
            <ToolBtn active={settings.snapEnabled} title="Toggle Snap-to-Vertex" onClick={onToggleSnap}>
              <Magnet className="w-3.5 h-3.5" />
            </ToolBtn>
            <ToolBtn disabled={!canUndo} title="Undo (Ctrl+Z)" onClick={onUndo}>
              <Undo2 className="w-3.5 h-3.5" />
            </ToolBtn>
            <ToolBtn disabled={!canRedo} title="Redo (Ctrl+Y)" onClick={onRedo}>
              <Redo2 className="w-3.5 h-3.5" />
            </ToolBtn>
            <Sep />
          </>
        )}

        {/* Geoprocessing & Terrain Analysis Toolbar */}
        {toolbars.analysis && (
          <>
            <ToolBtn active={activeTool === 'measure-distance'} title="Measure Distance (M)" onClick={() => onSelectTool('measure-distance')}>
              <Ruler className="w-3.5 h-3.5" />
            </ToolBtn>
            <ToolBtn active={activeTool === 'measure-area'} title="Measure Area (Shift+M)" onClick={() => onSelectTool('measure-area')}>
              <SquareDashed className="w-3.5 h-3.5" />
            </ToolBtn>
            {activeTool === 'elevation-profile' || hasProfile ? (
              <button
                type="button"
                onClick={onClearProfile}
                title="Clear the terrain profile line and close the profile window"
                className="h-7 px-2 flex items-center gap-1.5 rounded text-xs font-medium whitespace-nowrap transition-colors bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/50 hover:bg-rose-500/15 hover:text-rose-600 dark:hover:text-rose-300 hover:border-rose-500/50"
              >
                <X className="w-3.5 h-3.5" />
                <span>Clear Profile</span>
              </button>
            ) : (
              <ToolBtn
                active={false}
                title="Terrain Elevation Profile (L)"
                onClick={() => onSelectTool('elevation-profile')}
              >
                <Activity className="w-3.5 h-3.5 text-amber-500" />
                <span>Terrain Profile</span>
              </ToolBtn>
            )}
            <ToolBtn title="USGS 1m 3DEP Contour Generator (Ctrl+Shift+C)" onClick={onOpenContourModal}>
              <Mountain className="w-3.5 h-3.5 text-emerald-500" />
              <span>3DEP Contours</span>
            </ToolBtn>
            <ToolBtn title="Terrain Comparison — Combine Multiple DEM Elevation Grids (Min / Max / Diff)" onClick={onOpenTerrainCompare}>
              <ArrowUpDown className="w-3.5 h-3.5 text-sky-500" />
              <span>DEM Compare</span>
            </ToolBtn>
            <ToolBtn title="Mining & Geology Workbench — Drillholes, Multi-Seam Strata Grids, Quality Attributes, Reserves & Pit Planning" onClick={onOpenMiningWorkbench}>
              <Pickaxe className="w-3.5 h-3.5 text-amber-500" />
              <span>Mining</span>
            </ToolBtn>
            <ToolBtn
              title="Buffer / Exact Polygon Offset (Inside or Outside)..."
              onClick={() => onVectorOp('buffer')}
            >
              <Layers className="w-3.5 h-3.5 text-cyan-500" />
              <span className="hidden 2xl:inline">Buffer</span>
            </ToolBtn>
            {selectedCount >= 2 && (
              <ToolBtn title="Merge selected features" onClick={() => onVectorOp('merge')}>
                <span>Merge ({selectedCount})</span>
              </ToolBtn>
            )}
          </>
        )}
      </div>

      {/* Right side: 2D / Split / 3D Viewport Switcher + Offline Toggle + Settings */}
      <div className="flex items-center gap-2 shrink-0">
        <div className="flex items-center p-0.5 rounded bg-slate-200/80 dark:bg-slate-900 border border-slate-300 dark:border-slate-700">
          {(
            [
              { id: '2d', label: '2D Map', icon: Map },
              { id: 'split', label: 'Split', icon: Layers },
              { id: '3d', label: '3D Terrain', icon: Box },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => onViewportModeChange(id)}
              className={`px-2 py-1 rounded text-[11.5px] font-medium flex items-center gap-1 whitespace-nowrap transition-colors ${
                viewportMode === id
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
              }`}
            >
              <Icon className="w-3 h-3" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <ToolBtn
          active={settings.offlineMode}
          title={settings.offlineMode ? 'Offline Mode Active (Using Local Fallback & Cache)' : 'Toggle Offline Tile Fallback Mode'}
          onClick={onToggleOffline}
        >
          <WifiOff className="w-3.5 h-3.5" />
        </ToolBtn>

        <ToolBtn title="Application Settings & CRS Picker (Ctrl+,)" onClick={onOpenSettings}>
          <Settings className="w-3.5 h-3.5" />
        </ToolBtn>

        <ToolBtn title="TopoPress GIS User Manual & Calculations Guide (F1)" onClick={onOpenHelpManual}>
          <BookOpen className="w-3.5 h-3.5 text-emerald-500" />
        </ToolBtn>
      </div>
    </div>
  );
};
