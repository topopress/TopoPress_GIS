/**
 * Default workspace configuration, neutral initial viewport, and keyboard shortcut bindings.
 * Projects start with a clean slate (zero preloaded datasets or bookmarks).
 */
import type { AppSettings, KeyboardShortcut, LonLat } from './types';

export const DEFAULT_MAP_CENTER: LonLat = [-98.5795, 39.8283];
export const DEFAULT_MAP_ZOOM = 4.5;

export const DEFAULT_SHORTCUTS: KeyboardShortcut[] = [
  { id: 'tool-pan', action: 'Pan Map Tool', category: 'Navigation', keys: 'H' },
  { id: 'tool-select', action: 'Select Feature Tool', category: 'Selection', keys: 'V' },
  { id: 'tool-identify', action: 'Identify / Inspect Feature', category: 'Selection', keys: 'I' },
  { id: 'tool-measure-dist', action: 'Measure Distance', category: 'Analysis', keys: 'M' },
  { id: 'tool-measure-area', action: 'Measure Area', category: 'Analysis', keys: 'Shift+M' },
  { id: 'tool-profile', action: 'Terrain Elevation Profile', category: 'Terrain', keys: 'L' },
  { id: 'tool-draw-point', action: 'Digitize Point', category: 'Editing', keys: 'P' },
  { id: 'tool-draw-line', action: 'Digitize LineString', category: 'Editing', keys: 'E' },
  { id: 'tool-draw-poly', action: 'Digitize Polygon', category: 'Editing', keys: 'G' },
  { id: 'tool-draw-rect', action: 'Digitize Rectangle / Square', category: 'Editing', keys: 'R' },
  { id: 'edit-undo', action: 'Undo Edit', category: 'Editing', keys: 'Ctrl+Z' },
  { id: 'edit-redo', action: 'Redo Edit', category: 'Editing', keys: 'Ctrl+Y' },
  { id: 'view-3d', action: 'Toggle 2D / Split / 3D View', category: 'View', keys: '3' },
  { id: 'open-contours', action: 'USGS 1m 3DEP Contour Generator', category: 'Terrain', keys: 'Ctrl+Shift+C' },
  { id: 'open-print', action: 'Quick Map Layout / Print Composer', category: 'Export', keys: 'Ctrl+P' },
  { id: 'open-settings', action: 'Application Settings', category: 'Settings', keys: 'Ctrl+,' },
];

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  defaultCrs: 'EPSG:4326',
  units: 'imperial',
  autosaveMinutes: 5,
  cacheDirectory: '%LOCALAPPDATA%\\TopoPressGIS\\TileCache',
  offlineMode: false,
  snapEnabled: true,
  snapTolerancePx: 12,
  showGraticule: true,
  showScaleBar: true,
  showNorthArrow: true,
  toolbars: {
    project: true,
    navigation: true,
    editing: true,
    analysis: true,
  },
  docks: {
    leftLayers: true,
    rightInspector: true,
    bottomAttributes: false,
    leftLayersWidth: 272,
    rightInspectorWidth: 288,
  },
  shortcuts: DEFAULT_SHORTCUTS,
};
